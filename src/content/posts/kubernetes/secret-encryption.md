---
title: "Secret은 etcd에 어떻게 저장될까"
description: "기본 설정에서 etcd에 Secret 값이 평문으로 저장되는지 확인하고, EncryptionConfiguration으로 암호화를 설정한 뒤 키를 교체합니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "암호화를 설정하지 않으면 API 서버는 Secret을 protobuf 형식으로 etcd에 저장합니다. 이때 Secret 값은 base64로 변환하지 않고 원래 바이트 그대로 저장합니다."
  - "API 서버는 EncryptionConfiguration의 첫 번째 공급자로 새 값을 암호화합니다. 암호문 앞에는 `k8s:enc:<공급자>:v1:<키 이름>:`을 붙입니다. KMS v2에서는 `k8s:enc:kms:v2:<이름>:`을 붙입니다."
  - "기존 Secret은 다시 저장해야 암호화됩니다. 키를 교체할 때는 먼저 각 API 서버에 새 키를 추가해 복호화할 수 있게 합니다. 그런 다음 새 키를 목록 맨 위로 옮기고 Secret 전체를 다시 저장합니다."
tags: [Secret, etcd, EncryptionConfiguration, KMS v2, secretbox, 쿠버네티스]
needs: [etcd-mvcc, secret-mount]
next: [eso-flow]
sources:
  - { t: "쿠버네티스 v1.38, Encrypting Confidential Data at Rest", u: "https://kubernetes.io/docs/tasks/administer-cluster/encrypt-data/" }
  - { t: "쿠버네티스 v1.38, Using a KMS provider for data encryption", u: "https://kubernetes.io/docs/tasks/administer-cluster/kms-provider/" }
  - { t: "쿠버네티스 v1.38.0 소스, 공급자별 저장 접두어", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/apiserver/pkg/server/options/encryptionconfig/config.go#L61-L65" }
  - { t: "쿠버네티스 v1.38.0 소스, protobuf 저장 형식의 앞 4바이트", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/apimachinery/pkg/runtime/serializer/protobuf/protobuf.go#L38-L44" }
---

장애 분석을 위해 다른 팀에 etcd 스냅샷을 넘기기로 했습니다. 한 동료는 Secret 값이 base64로 바뀌어 있으니 괜찮다고 합니다. 하지만 [앞 글](/posts/secret-mount/)에서 봤듯이 base64는 키 없이도 원래 값으로 되돌릴 수 있습니다. 게다가 etcd 안의 값은 base64조차 아닙니다.

## etcd에서 Secret 값을 직접 확인합니다

API 서버는 etcd에 Secret을 저장할 때 `/registry/secrets/<네임스페이스>/<이름>`을 키로 씁니다. 이때 값의 기본 형식은 [protobuf](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controlplane/apiserver/options/options.go#L138)입니다. 저장된 값은 `k8s`로 시작하고 바로 뒤에 값이 0인 바이트가 하나 붙습니다.

`kubectl`이 보여 주는 base64는 JSON과 YAML로 내보낼 때만 붙고, protobuf에서 Secret의 `data`는 [원래 바이트](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/api/core/v1/generated.proto#L6280-L6284)입니다.

내 PC에서 시험용 Secret을 만듭니다.

```console
$ kubectl create secret generic secret1 -n default --from-literal=mykey=mydata
secret/secret1 created
```

kubeadm으로 구성한 컨트롤 플레인 노드에서 etcd를 조회합니다. 노드에 `etcdctl` 3.7이 있다고 가정합니다. 인증서 경로는 [공식 문서](https://kubernetes.io/docs/tasks/administer-cluster/encrypt-data/#verifying-that-data-is-encrypted)의 예시입니다. 인증서를 읽으려면 root 권한이 필요합니다. 노드의 Bash에서 함수를 정의합니다.

```bash
ectl() {
  sudo etcdctl --cacert=/etc/kubernetes/pki/etcd/ca.crt \
    --cert=/etc/kubernetes/pki/etcd/server.crt \
    --key=/etc/kubernetes/pki/etcd/server.key "$@"
}
```

같은 셸에서 앞 4바이트를 확인하고 `mydata`가 있는 줄을 셉니다. 아래는 소스 코드에 나온 접두어와 `od`, `grep`의 출력 형식으로 만든 예시입니다.

```console
$ ectl get /registry/secrets/default/secret1 --print-value-only | head -c 4 | od -c
0000000   k   8   s  \0
0000004
$ ectl get /registry/secrets/default/secret1 --print-value-only | grep -a -c mydata
1
```

`\0`은 값이 0인 바이트이고, `1`은 `mydata`가 한 줄에 그대로 있다는 뜻입니다. etcd나 스냅샷이 있으면 키 없이 모든 Secret을 읽을 수 있고, 디스크 암호화는 따로 복사한 스냅샷까지 보호하지 못합니다.

## 새 값을 저장할 때는 첫 번째 공급자를 씁니다

API 서버에 `--encryption-provider-config`로 EncryptionConfiguration 파일을 주면 저장 시 암호화가 켜집니다. 이 파일에는 자원별로 암호화 방식인 공급자(provider) 목록을 적고, 기본 공급자 `identity`는 암호화하지 않습니다.

API 서버는 저장할 때 첫 번째 공급자만 쓰고 암호문 앞에 그 공급자의 접두어를 붙입니다. 읽을 때는 접두어가 맞는 공급자를 목록 순서대로 시도합니다.

| 공급자 | 방식 | 공식 문서의 평가 |
| --- | --- | --- |
| `aescbc` | AES-CBC, PKCS#7 패딩 | 약함. 패딩 오라클 공격 때문에 권하지 않음 |
| `aesgcm` | AES-GCM, 무작위 nonce | 쓰기 작업 20만 번마다 키를 교체해야 함 |
| `secretbox` | XSalsa20과 Poly1305 | 강함. 32바이트 키. 심사가 엄격한 환경에서는 허용되지 않을 수 있음 |
| `kms` v2 | 봉투 암호화, 외부 키 관리 서비스(KMS)에 키 보관 | 가장 강함. v1.29부터 정식 지원 |

앞의 세 공급자는 키를 컨트롤 플레인 노드의 파일에 둡니다. etcd 데이터나 스냅샷만으로는 Secret을 읽을 수 없지만, 노드를 빼앗기면 키도 나갑니다.

KMS v2는 데이터 암호화 키(DEK)로 데이터를 암호화하고, 외부 KMS가 관리하는 키 암호화 키(KEK)로 DEK를 암호화합니다. 이를 봉투 암호화라고 합니다. 원래 값을 읽으려면 etcd와 KMS에 모두 접근할 수 있어야 합니다.

외부 KMS와는 API 서버 노드의 gRPC 플러그인이 통신합니다. KMS v1은 v1.28에서 사용 중단 예정(deprecated)이 됐고 v1.29부터 기본으로 꺼져 있습니다(`KMSv1` 기능 게이트로 켤 수 있음).

```compare
title: etcd에 저장된 secret1 값의 앞부분
panels:
  - t: identity
    tone: red
    sub: 암호화 설정이 없을 때
    list:
      - "`k8s` + 0 바이트"
      - protobuf로 쓴 Secret 전체
      - 값 mydata가 그대로 보임
  - t: secretbox
    tone: green
    sub: 키 이름이 key1일 때
    list:
      - "`k8s:enc:secretbox:v1:key1:`"
      - 그 뒤는 암호문
foot: KMS v2의 접두어는 `k8s:enc:kms:v2:<플러그인 이름>:`입니다.
```

## secretbox로 암호화하고 접두어를 확인합니다

KMS가 없다면 `secretbox`를 씁니다. 컨트롤 플레인 노드의 Bash에서 빈 작업 폴더에 32바이트 키와 설정 파일을 만듭니다. 설치 경로에 설정 파일이 있으면 덮어쓰지 않고 멈춥니다.

```bash
work=$(mktemp -d) && cd "$work" &&
umask 077 &&
key=$(head -c 32 /dev/urandom | base64) &&
cat > enc.yaml <<EOF &&
apiVersion: apiserver.config.k8s.io/v1
kind: EncryptionConfiguration
resources:
  - resources: [secrets]
    providers:
      - secretbox:
          keys:
            - {name: key1, secret: $key}
      - identity: {}
EOF
sudo test ! -e /etc/kubernetes/enc/enc.yaml &&
sudo install -d -m 700 /etc/kubernetes/enc &&
sudo install -m 600 enc.yaml /etc/kubernetes/enc/enc.yaml &&
rm -f enc.yaml &&
backup=$(sudo mktemp -d /root/apiserver-backup.XXXXXXXX) &&
sudo cp /etc/kubernetes/manifests/kube-apiserver.yaml "$backup/" &&
echo "$backup"
```

뒤에 둔 `identity`는 아직 암호화하지 않은 옛 Secret을 읽기 위한 것입니다. 작업 폴더의 키 사본은 지웠으니 키는 etcd 백업과 다른 안전한 곳에 따로 둡니다.

매니페스트는 재부팅해도 남는 `/root` 아래에 백업합니다. kubelet은 매니페스트 폴더의 [파일마다 파드를 띄우므로](https://kubernetes.io/docs/tasks/configure-pod-container/static-pod/#configuration-files) 백업은 이 폴더 밖에 둡니다.

컨트롤 플레인 노드가 여러 대라면 먼저 설치한 `enc.yaml`에서 `identity`를 맨 위로 옮깁니다. 아직 키가 없는 API 서버는 다른 서버가 암호화한 값을 읽지 못하기 때문입니다.

컨트롤 플레인 노드에서 `/etc/kubernetes/manifests/kube-apiserver.yaml`을 엽니다. [공식 문서](https://kubernetes.io/docs/tasks/administer-cluster/encrypt-data/#use-the-new-encryption-configuration-file)에 따라 아래 세 줄을 주석에 적은 항목에 하나씩 넣습니다. 파일을 저장하면 kubelet이 API 서버를 다시 시작합니다.

```yaml
- --encryption-provider-config=/etc/kubernetes/enc/enc.yaml  # command에
- {name: enc, mountPath: /etc/kubernetes/enc, readOnly: true}  # volumeMounts에
- {name: enc, hostPath: {path: /etc/kubernetes/enc, type: DirectoryOrCreate}}  # volumes에
```

1~2분 뒤 그 노드에서 [`curl -k 'https://localhost:6443/readyz?verbose'`](https://kubernetes.io/docs/reference/using-api/health-checks/)의 끝 줄이 `check passed`인지 봅니다. 뜨지 않으면 `sudo cp "$backup/kube-apiserver.yaml" /etc/kubernetes/manifests/`로 되돌립니다. `$backup`은 앞서 출력한 경로입니다.

노드가 여러 대라면 이 `enc.yaml`을 안전하게 다른 노드의 같은 경로로 복사해 한 대씩 적용하고 확인합니다. 모두 다시 시작한 뒤 `secretbox`를 목록 맨 위로 옮기고, 자동 다시 읽기를 켜지 않았다면 다시 한 대씩 재시작합니다.

API 서버가 다시 뜨면 내 PC에서 앞의 `kubectl create` 명령을 이름만 `secret2`로 바꿔 실행합니다.

컨트롤 플레인 노드의 같은 셸에서 두 Secret을 비교합니다. 출력은 소스의 접두어 형식에 실습용 키 이름을 넣은 예시입니다.

```console
$ ectl get /registry/secrets/default/secret2 --print-value-only | head -c 26; echo
k8s:enc:secretbox:v1:key1:
$ ectl get /registry/secrets/default/secret2 --print-value-only | grep -a -c mydata
0
$ ectl get /registry/secrets/default/secret1 --print-value-only | grep -a -c mydata
1
```

접두어는 `k8s:enc:secretbox:v1:` 21자와 `key1:` 5자를 합친 26자입니다. 새 `secret2`만 암호화됐고 `secret1`에는 여전히 `mydata`가 보입니다.

## 기존 Secret은 다시 저장해야 암호화됩니다

같은 내용으로 다시 저장하면 첫 번째 공급자로 암호화됩니다. 내 PC에서 모든 Secret을 읽고 쓸 수 있는 관리자 계정으로 [공식 문서의 명령](https://kubernetes.io/docs/tasks/administer-cluster/encrypt-data/#ensure-all-secrets-are-encrypted)을 실행합니다. 다른 쓰기 작업과 겹쳐 실패하면 다시 실행해도 됩니다.

```bash
kubectl get secrets --all-namespaces -o json | kubectl replace -f -
```

컨트롤 플레인 노드의 같은 셸에서 `k8s\x00`으로 시작하는 줄을 셉니다. `grep -P`에서 `\x00`은 값이 0인 바이트입니다.

```console
$ ectl get /registry/secrets --prefix --print-value-only \
    | LC_ALL=C grep -a -c -P '^k8s\x00'
0
```

v1.38 알파 기능인 [저장 압축](https://kubernetes.io/docs/tasks/administer-cluster/compress-data/)에서 `--storage-compression-config`에 `secrets`를 지정하면, 압축한 평문은 값이 0인 바이트가 `k8s`보다 먼저 나옵니다. 이때는 패턴을 `'^(k8s\x00|\x00k8s)'`로 바꿔 두 형식을 함께 셉니다.

결과가 `0`이면 설정 파일에서 `identity` 줄을 지우고 API 서버를 한 대씩 다시 시작합니다. 이제 평문 값은 읽지 않습니다.

## 키를 바꿀 때는 모든 API 서버에 새 키를 먼저 추가합니다

모든 API 서버가 새 키로 복호화할 수 있을 때부터 새 키로 저장합니다. 순서가 바뀌면 새 키가 없는 서버가 방금 저장한 Secret을 읽지 못합니다.

```flow
title: key1에서 key2로 바꾸는 순서
steps:
  - t: key2를 둘째 키로
    d: 모든 API 서버를 다시 띄웁니다
  - t: key2를 첫째 키로
    d: 다시 띄우면 새 값은 key2로 씁니다
    tone: blue
  - t: 모든 Secret 다시 쓰기
    d: "kubectl replace로 key2로 바꿉니다"
  - t: key1 개수 확인
    d: 0이면 다음으로 갑니다
  - t: key1 삭제
    d: 새 키 백업을 먼저 확인합니다
    tone: green
```

넷째 단계에서는 `grep` 패턴을 `'^k8s:enc:secretbox:v1:key1:'`로 바꿔 `key1`으로 암호화한 Secret 수를 셉니다.

API 서버에 `--encryption-provider-config-automatic-reload=true`를 설정하면 재시작 없이 1분마다 설정 파일을 다시 읽습니다.

> [!WARNING]
> 키를 모두 잃으면 해당 키로 암호화한 Secret을 API로 읽을 수 없습니다. 이때는 etcd에서 그 Secret을 직접 지우는 수밖에 없습니다. 첫 번째 키를 교체하기 전에 새 키를 백업했는지 확인합니다.

실습을 마치면 내 PC에서 `kubectl delete secret secret1 secret2 -n default`로 시험용 Secret을 지웁니다.
