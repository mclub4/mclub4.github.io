---
title: "같은 파드에서 앱에만 비밀번호를 주려면"
description: "가짜 비밀번호로 Secret을 만들고 같은 파드의 두 컨테이너에서 누가 비밀번호 파일을 읽을 수 있는지 확인합니다."
category: kubernetes
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "비밀번호는 Secret에 따로 넣고 파드 설정에는 Secret 이름과 항목 이름을 적습니다."
  - "비밀번호가 필요한 컨테이너에만 환경 변수(`secretKeyRef`)나 파일(Secret 볼륨)로 값을 전달합니다."
  - "base64로 바꾼 값은 누구나 되돌릴 수 있으므로 저장 시 암호화를 켜고 Secret 조회와 파드 생성 권한을 제한합니다."
tags: [쿠버네티스, Secret, base64, secretKeyRef, 볼륨, 파일 권한]
needs: [configmap-reload]
next: [eso-flow, sa-token, envfrom-same-key, secret-encryption]
sources:
  - { t: "쿠버네티스 v1.38, Secret을 만들고 파드에서 쓰는 법", u: "https://kubernetes.io/docs/concepts/configuration/secret/" }
  - { t: "쿠버네티스 v1.38, Secret의 저장 시 암호화와 접근 권한", u: "https://kubernetes.io/docs/concepts/security/secrets-good-practices/" }
  - { t: "쿠버네티스 v1.38, Secret을 파일과 환경 변수로 전달하는 법", u: "https://kubernetes.io/docs/tasks/inject-data-application/distribute-credentials-secure/" }
  - { t: "RFC 4648 제10절, base64 변환 예시", u: "https://www.rfc-editor.org/rfc/rfc4648.html#section-10" }
  - { t: "리눅스 매뉴얼, chmod로 파일 권한 지정하기", u: "https://man7.org/linux/man-pages/man1/chmod.1.html" }
---

주문 앱과 로그를 모으는 프로그램을 함께 배포하려고 합니다. 데이터베이스(DB)에 접속할 비밀번호는 주문 앱만 씁니다. 그런데 배포 설정에 비밀번호를 적으면 그 파일을 열어 보는 사람도 비밀번호를 알게 됩니다.

## base64로 바꾸면 비밀번호를 숨길 수 있을까

쿠버네티스에서 비밀번호 같은 정보를 따로 보관하는 객체를 Secret이라고 합니다. Secret을 YAML 형식으로 조회하면 비밀번호 자리에 `Zm9vYmFy` 같은 문자열이 보입니다. 데이터를 문자로 바꿔 쓰는 규칙인 base64를 적용한 결과입니다.

내 리눅스 PC의 새 Bash에서 가짜 비밀번호 `foobar`를 바꿨다가 되돌려 봅니다. [base64 매뉴얼](https://man7.org/linux/man-pages/man1/base64.1.html)의 명령 형식과 [RFC 4648의 변환 예시](https://www.rfc-editor.org/rfc/rfc4648.html#section-10)를 따른 출력입니다.

```console
$ printf %s foobar | base64
Zm9vYmFy
$ printf %s Zm9vYmFy | base64 --decode
foobar
```

두 번째 명령에 첫 번째 명령의 출력만 넣어도 `foobar`가 나옵니다. base64는 암호화와 달리 원래 값을 되찾는 데 키가 필요 없습니다.

```compare
title: 같은 비밀번호를 Secret 설정에 적는 두 가지 방법
panels:
  - t: data
    sub: base64로 바꿔서 입력
    code: |
      data:
        password: Zm9vYmFy
  - t: stringData
    sub: 원래 문자열로 입력
    code: |
      stringData:
        password: foobar
foot: 두 경우 모두 YAML로 조회하면 data 아래에 password가 나옵니다.
```

쿠버네티스는 `stringData`에 적은 값을 `data`에 합칩니다. 같은 항목을 양쪽에 다 적으면 `stringData`의 값이 남습니다. **어느 쪽으로 적어도 Secret 설정 파일을 공유하면 비밀번호까지 공유한 셈입니다.**

## 저장할 때 암호화해도 조회 권한은 따로 봅니다

쿠버네티스는 클러스터 설정을 etcd라는 저장소에 보관합니다. 기본 설정에서는 Secret도 암호화하지 않고 etcd에 씁니다. 관리자가 Secret에 [저장 시 암호화](https://kubernetes.io/docs/tasks/administer-cluster/encrypt-data/)를 켜면 그때부터 쓰는 값을 암호화합니다. 이미 있던 Secret은 다시 저장해야 암호화됩니다.

암호화한 값만 가져간 사람은 키 없이는 비밀번호를 알 수 없습니다. 반면 Secret 조회 권한이 있으면 쿠버네티스가 암호를 풀어 값을 돌려줍니다.

조회 권한이 없어도 파드를 만들 수 있다면 이야기가 달라집니다. 파드는 쿠버네티스에서 컨테이너를 묶어 실행하는 단위입니다.

> [!WARNING]
> 클러스터 안에서 자원 이름을 구분하는 공간을 네임스페이스라고 합니다. [파드를 만들 권한](https://kubernetes.io/docs/concepts/security/secrets-good-practices/)이 있으면 같은 네임스페이스의 Secret을 새 파드에 연결해 읽을 수도 있습니다. Secret 조회 권한과 파드 생성 권한을 함께 점검합니다.

## 비밀번호 파일의 읽기 권한을 줄여 봅니다

Secret을 만들 때 PC에 있는 파일에서 비밀번호를 읽어 올 수 있습니다. 내 리눅스 PC의 같은 Bash에서 빈 작업 폴더를 만듭니다. 그 안에 `printf`로 줄바꿈 없이 가짜 비밀번호만 씁니다.

```bash
work=$(mktemp -d) && cd "$work" &&
printf %s foobar > demo-password
```

`chmod`는 파일 권한을 바꾸고 `stat`은 파일 정보를 보여 줍니다. 같은 PC의 작업 폴더에서 파일 권한을 두 가지로 바꿔 봅니다. 아래는 [stat 매뉴얼](https://man7.org/linux/man-pages/man1/stat.1.html)의 `%A` 형식을 따른 예시입니다.

```console
$ chmod 0644 demo-password && stat -c '%A' demo-password
-rw-r--r--
$ chmod 0400 demo-password && stat -c '%A' demo-password
-r--------
```

맨 앞의 `-`는 일반 파일이라는 뜻입니다. 그 뒤를 세 칸씩 끊으면 소유자, 파일이 속한 그룹, 나머지 사용자 순입니다. `r`은 읽기, `w`는 쓰기 권한입니다.

`0644`에서는 세 곳에 다 `r`이 있습니다. 그래도 작업 폴더에 들어갈 권한이 없는 사용자는 이 경로로 파일을 읽지 못합니다. `0400`으로 바꾸니 소유자 자리에만 `r`이 남았습니다.

## 앱이 비밀번호를 어디서 읽는지 봅니다

여기부터는 리눅스 파드를 띄울 수 있는 [쿠버네티스 v1.38.0](https://kubernetes.io/releases/1.38/) 클러스터와 명령 도구 `kubectl`을 씁니다. 내 PC의 같은 Bash에서 `kubectl config current-context`로 접속 대상을 확인합니다. 실습용 클러스터가 맞을 때만 진행합니다.

내 PC의 작업 폴더에서 새 네임스페이스를 만들고 [파일 내용을 Secret에 넣습니다](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_create/kubectl_create_secret_generic/). `-n` 뒤가 네임스페이스 이름입니다. 이미 있거나 만들 권한이 없으면 멈춥니다.

```bash
kubectl create namespace secret-demo &&
kubectl -n secret-demo create secret generic db-login \
  --from-file=password=demo-password
```

`db-login`은 Secret 이름이고 `password`는 파일 내용을 담은 항목 이름입니다. 환경 변수는 프로그램을 실행할 때 이름을 붙여 넘기는 값입니다. 앱이 `DB_PASSWORD`를 읽는다면 앱 컨테이너의 `env`에 다음과 같이 적습니다.

```yaml
env:
  - name: DB_PASSWORD
    valueFrom:
      secretKeyRef:
        name: db-login
        key: password
```

주문 앱은 `/db/password` 파일을 읽으므로 위의 `env`는 쓰지 않습니다. [ConfigMap을 파일로 전달할 때](/posts/configmap-reload/)처럼 파드의 `volumes`에 볼륨을 정의합니다. 이 저장 공간을 컨테이너 안의 폴더에 연결하는 일을 마운트라고 합니다.

**PC에서 설정한 파일 권한 `0400`은 파드에 그대로 적용되지 않습니다.** [kubectl이 Secret에 넣는 값](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/kubectl/pkg/cmd/create/create_secret.go#L399-L421)은 파일 내용뿐입니다. 리눅스에서 Secret 볼륨의 기본 파일 권한은 `0644`입니다. `secret` 아래에 `defaultMode: 0400`을 적으려면 앱을 실행하는 계정이 파일 소유자인지 먼저 확인합니다.

## 같은 파드의 두 컨테이너에서 확인합니다

주문 앱과 로그 수집기 자리에 [BusyBox](https://hub.docker.com/_/busybox) 컨테이너를 하나씩 띄웁니다. 둘 다 `test -r`로 같은 경로의 파일을 읽을 수 있는지 검사합니다. **`volumeMounts`는 `app`에만 적습니다.**

내 PC의 같은 Bash에서 파드를 만들고 두 명령이 끝날 때까지 기다립니다.

```bash
kubectl -n secret-demo create -f - <<'YAML' &&
apiVersion: v1
kind: Pod
metadata:
  name: orders
spec:
  restartPolicy: Never
  automountServiceAccountToken: false
  containers:
    - name: app
      image: busybox:1.38.0
      command: ["sh", "-c", "test -r /db/password && echo yes || echo no"]
      volumeMounts:
        - name: db
          mountPath: /db
          readOnly: true
    - name: logger
      image: busybox:1.38.0
      command: ["sh", "-c", "test -r /db/password && echo yes || echo no"]
  volumes:
    - name: db
      secret:
        secretName: db-login
        items:
          - key: password
            path: password
YAML
kubectl -n secret-demo wait --for=jsonpath='{.status.phase}'=Succeeded \
  --timeout=2m pod/orders
```

`items`로 `password` 항목만 골랐습니다. 앱의 폴더(`mountPath`)와 파일 이름(`path`)을 이으면 `/db/password`가 됩니다.

내 PC에서 `-c`로 컨테이너를 하나씩 골라 로그를 봅니다. [kubectl logs의 출력 형식](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_logs/)과 [test의 읽기 권한 검사](https://man7.org/linux/man-pages/man1/test.1p.html)를 따른 예시입니다.

```console
$ kubectl -n secret-demo logs orders -c app
yes
$ kubectl -n secret-demo logs orders -c logger
no
```

`app`에는 파일이 보이고 `logger`에는 `db` 볼륨을 연결하지 않아서 그 경로에 비밀번호 파일이 없습니다. 두 컨테이너는 root로 실행되므로 이 시험은 권한 비트가 아니라 파일이 있는지를 봅니다.

실습을 마치면 내 PC에서 `kubectl delete namespace secret-demo`로 Secret과 파드를 함께 지웁니다.
