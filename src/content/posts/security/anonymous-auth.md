---
title: "쿠버네티스 API 서버는 익명 요청을 어디까지 허용할까"
description: "kube-apiserver가 클라이언트 인증서나 토큰 없이 보낸 요청을 어떻게 처리하는지 확인하고, 상태 확인 경로에서만 익명 요청을 받도록 설정합니다."
category: security
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "기본 설정(--anonymous-auth=true)에서 kube-apiserver는 자격 증명이 없는 요청을 익명으로 처리합니다. 사용자 이름은 system:anonymous이고 소속 그룹은 system:unauthenticated입니다. 할 수 있는 일은 RBAC가 정합니다."
  - "기본 RBAC는 익명 요청에 /healthz, /livez, /readyz, /version의 GET만 허용합니다. /api로 요청하면 403을 받습니다. kubeadm으로 만든 클러스터에서는 kube-public의 cluster-info ConfigMap도 읽을 수 있습니다."
  - "익명 인증을 끄면 인증 없이 상태를 확인하던 probe와 부하 분산기가 401을 받습니다. AuthenticationConfiguration의 anonymous 조건으로 익명 요청을 상태 확인 경로에만 허용할 수 있습니다. 이 기능은 v1.34부터 정식으로 지원합니다."
tags: [쿠버네티스, kube-apiserver, 익명 인증, system:anonymous, RBAC, AuthenticationConfiguration]
needs: [rbac-scope]
next: [sa-token]
sources:
  - { t: "쿠버네티스 공식 문서, 익명 요청과 익명 인증기 설정", u: "https://kubernetes.io/docs/reference/access-authn-authz/authentication/#anonymous-requests" }
  - { t: "쿠버네티스 v1.38.0 소스, 기본 ClusterRole과 ClusterRoleBinding", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/plugin/pkg/auth/authorizer/rbac/bootstrappolicy/policy.go#L712-L714" }
  - { t: "쿠버네티스 v1.38.0 소스, 익명 인증기의 경로 조건", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/apiserver/pkg/authentication/request/anonymous/anonymous.go#L36-L61" }
  - { t: "쿠버네티스 공식 문서, kube-apiserver 명령행 옵션", u: "https://kubernetes.io/docs/reference/command-line-tools-reference/kube-apiserver/" }
  - { t: "쿠버네티스 공식 문서, kubeadm join과 cluster-info 공개 끄기", u: "https://kubernetes.io/docs/reference/setup-tools/kubeadm/kubeadm-join/" }
---

보안 점검 보고서에 이런 문장이 있습니다. "API 서버가 인증서 없는 요청에도 응답합니다." 회사 밖에서도 6443 포트로 접속해 API 서버 버전을 확인할 수 있었다고 합니다. 로그인하지 않은 요청이 어디까지 통과하는지부터 확인해야 합니다.

## 클라이언트 인증서 없이 두 경로에 요청을 보냅니다

내 PC에 빈 작업 폴더를 만듭니다. 접속 설정 파일인 kubeconfig에서 CA 인증서만 꺼내 이 폴더에 저장합니다. CA 인증서는 API 서버가 보낸 인증서를 검증할 때만 씁니다. 클라이언트 인증서와 토큰은 보내지 않습니다. kubeconfig에 `certificate-authority-data` 대신 파일 경로가 있으면 해당 파일을 씁니다.

```bash
work=$(mktemp -d) && cd "$work" &&
kubectl config view --raw --minify \
  -o jsonpath='{.clusters[0].cluster.certificate-authority-data}' | base64 -d > ca.crt &&
server=$(kubectl config view --minify -o jsonpath='{.clusters[0].cluster.server}')
```

같은 셸에서 `/version`과 `/api`에 차례로 요청을 보냅니다. 아래 출력은 v1.38.0 소스의 [응답 형식](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/apimachinery/pkg/version/types.go)과 [거부 메시지](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/apiserver/pkg/endpoints/handlers/responsewriters/errors.go#L60-L67)를 따른 예시입니다. User-Agent가 `curl`이면 API 서버가 JSON을 들여 써서 보냅니다.

```console
$ curl -sS --cacert ca.crt "$server/version"
{
  "major": "1",
  "minor": "38",
  ...
  "gitVersion": "v1.38.0",
  ...
}
$ curl -sS --cacert ca.crt "$server/api"
{
  "kind": "Status",
  "apiVersion": "v1",
  "metadata": {},
  "status": "Failure",
  "message": "forbidden: User \"system:anonymous\" cannot get path \"/api\"",
  "reason": "Forbidden",
  "details": {},
  "code": 403
}
```

API 서버는 사용자를 `system:anonymous`로 식별했지만 `/api` 접근은 거부했습니다. 그래서 응답 코드는 401 Unauthorized가 아니라 403 Forbidden입니다.

## `/api` 요청은 인증을 통과해도 인가 단계에서 막힙니다

[공식 문서](https://kubernetes.io/docs/reference/access-authn-authz/authentication/#anonymous-requests)에 따르면 API 서버는 기본적으로 익명 인증을 허용합니다(`--anonymous-auth=true`). 다른 인증 방식이 거절하지 않은 요청은 익명 요청이 됩니다. 이때 사용자 이름은 `system:anonymous`이고 소속 그룹은 `system:unauthenticated`입니다. 잘못된 토큰을 보내면 API 서버는 익명으로 처리하지 않고 401을 반환합니다.

인증은 사용자를 확인하는 절차이고, 인가는 요청을 허용할지 결정하는 절차입니다. 역할 기반 접근 제어([RBAC](/posts/rbac-scope/))에서는 역할에 따라 권한이 달라집니다.

그다음 RBAC가 이 사용자에게 허용된 일이 있는지 봅니다. 기본 역할인 [`system:public-info-viewer`](https://github.com/kubernetes/kubernetes/blob/v1.38.0/plugin/pkg/auth/authorizer/rbac/bootstrappolicy/policy.go#L377-L385)는 `/livez`, `/readyz`, `/healthz`, `/version`, `/version/`의 GET만 허용합니다. `system:authenticated`와 `system:unauthenticated` 두 그룹 모두 이 역할을 갖습니다. 반면 `/api` 같은 경로에서 API 목록을 조회할 수 있는 `system:discovery` 역할은 `system:authenticated` 그룹만 갖습니다.

```compare
title: 같은 익명 요청이 경로에 따라 갈립니다
desc: 기본 RBAC 바인딩을 바꾸지 않은 v1.38 클러스터입니다.
panels:
  - t: GET /version
    tone: green
    steps:
      - 인증 | system:anonymous로 받아들임
      - 인가 | public-info-viewer가 허용
      - 200 | 버전 JSON
  - t: GET /api
    tone: red
    steps:
      - 인증 | system:anonymous로 받아들임
      - 인가 | 허용하는 규칙 없음
      - 403 | Forbidden
```

## 익명 사용자에게 권한을 주는 바인딩을 찾습니다

사용자나 그룹에 역할을 연결하는 설정을 바인딩이라고 합니다. 누군가 바인딩을 더 만들었다면 익명 요청이 더 멀리 들어옵니다.

내 PC에서 클러스터 전체의 ClusterRoleBinding과 RoleBinding을 조회합니다. 주체(`subjects`)에 `system:anonymous`나 `system:unauthenticated`가 있는 항목만 골라냅니다. 아래는 kubeadm으로 만든 클러스터의 기본 바인딩을 탭으로 구분해 표시한 예시입니다.

```console
$ kubectl get clusterrolebindings,rolebindings -A -o json | jq -r '
    .items[]
    | select(any(.subjects[]?;
        .name == "system:anonymous" or .name == "system:unauthenticated"))
    | [.kind, (.metadata.namespace // "-"), .metadata.name]
    | @tsv'
ClusterRoleBinding	-	system:public-info-viewer
RoleBinding	kube-public	kubeadm:bootstrap-signer-clusterinfo
```

두 번째 줄은 kubeadm이 [노드 가입용으로 만든](https://github.com/kubernetes/kubernetes/blob/v1.38.0/cmd/kubeadm/app/phases/bootstraptoken/clusterinfo/clusterinfo.go#L82-L120) 바인딩입니다. 같은 이름의 Role은 `kube-public`의 `cluster-info` ConfigMap 하나만 읽도록 허용합니다.

다른 바인딩도 보이면 연결된 역할의 규칙을 확인합니다. 쓰기나 Secret 읽기를 허용한다면 익명 사용자도 그 권한을 갖습니다.

## 익명 인증을 끄면 상태 확인도 실패할 수 있습니다

`--anonymous-auth=false`로 설정하면 API 서버는 자격 증명이 없는 요청에 경로와 관계없이 401로 응답합니다. 인증 없이 상태를 확인하던 쪽이 먼저 영향을 받습니다.

kubeadm은 API 서버의 static 파드에 상태 확인용 [probe](/posts/probes/)를 설정합니다. static 파드는 노드의 kubelet이 직접 관리하는 파드입니다. kubelet은 HTTP probe로 `/livez`와 `/readyz`에 요청을 보낼 때 자격 증명을 보내지 않습니다. 응답 코드가 200 이상 400 미만이어야 성공으로 봅니다.

401이 이어지면 kubelet이 API 서버 컨테이너를 다시 시작합니다. 같은 경로로 상태를 확인하는 부하 분산기도 모든 API 서버를 비정상으로 판단할 수 있습니다.

## 상태 확인 경로에서만 익명 요청을 받습니다

AuthenticationConfiguration 파일의 `anonymous` 항목에서 익명 요청을 받을 경로를 고를 수 있습니다. 이 기능은 v1.31에 처음 나왔고 [v1.34부터 정식으로 지원합니다](https://kubernetes.io/docs/reference/access-authn-authz/authentication/#anonymous-authenticator-configuration). 요청 경로가 설정한 경로와 [정확히 일치할 때만](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/apiserver/pkg/authentication/request/anonymous/anonymous.go#L36-L39) 익명 요청을 받습니다. `/readyz`를 지정해도 `/readyz/etcd`에는 익명으로 접근할 수 없습니다.

> [!WARNING]
> 파일에 `anonymous`를 설정하면 `--anonymous-auth` 옵션은 함께 쓸 수 없습니다. 이미 `--authentication-config`로 OIDC 같은 인증 방식을 설정했다면 기존 파일에 `anonymous`를 추가합니다. API 서버는 실행 중에 파일을 다시 읽어도 [`anonymous` 변경 사항은 반영하지 않습니다](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubeapiserver/options/authentication.go#L752-L791). 적용하려면 API 서버를 다시 시작해야 합니다.
>
> 상태 확인 경로에서만 익명 요청을 받으면 `cluster-info`를 익명으로 읽을 수 없습니다. 이 때문에 `kubeadm join --discovery-token`이 동작하지 않습니다. 노드를 추가할 때는 부트스트랩 토큰이 담긴 kubeconfig를 `--discovery-file`로 지정합니다. 이 파일은 비밀로 관리합니다.
>
> 파일에 인증 정보가 없으면 v1.38.0의 kubeadm은 `cluster-info`를 [익명으로 다시 읽으려 합니다](https://github.com/kubernetes/kubernetes/blob/v1.38.0/cmd/kubeadm/app/discovery/file/file.go#L94-L113). 이때 API 서버가 401로 응답하고 제한 시간이 지나면 노드 가입에 실패합니다.

컨트롤 플레인 노드 한 대에서 시작합니다. 노드의 작업 폴더에 공식 문서의 예제를 저장한 뒤 API 서버 설정 폴더로 옮깁니다. 현재 파드 설정 파일(매니페스트)은 `manifests` 폴더 밖에 백업합니다. kubelet이 폴더 안의 파일마다 static 파드를 만들기 때문입니다.

```bash
work=$(mktemp -d) && cd "$work" &&
cat > anonymous.yaml <<'EOF' &&
apiVersion: apiserver.config.k8s.io/v1
kind: AuthenticationConfiguration
anonymous:
  enabled: true
  conditions:
    - path: /livez
    - path: /readyz
    - path: /healthz
EOF
sudo install -D -m 0600 anonymous.yaml /etc/kubernetes/authn/anonymous.yaml &&
sudo cp /etc/kubernetes/manifests/kube-apiserver.yaml "$work/kube-apiserver.yaml.bak"
```

`/etc/kubernetes/manifests/kube-apiserver.yaml`에 `--authentication-config` 옵션을 추가합니다. 컨테이너에서 설정 파일을 읽을 수 있도록 볼륨도 추가합니다. 파일을 저장하면 kubelet이 API 서버 파드를 다시 만듭니다.

kubeadm은 업그레이드할 때 매니페스트를 다시 만듭니다. 따라서 kubeadm 설정의 `extraArgs`와 `extraVolumes`에도 같은 값을 적습니다.

```yaml
spec:
  containers:
    - command:
        - kube-apiserver
        - --authentication-config=/etc/kubernetes/authn/anonymous.yaml
        # 기존 옵션은 그대로 둡니다
      volumeMounts:
        - { name: authn, mountPath: /etc/kubernetes/authn, readOnly: true }
  volumes:
    - name: authn
      hostPath: { path: /etc/kubernetes/authn, type: Directory }
```

새 API 서버 컨테이너가 뜨지 않으면 같은 노드에서 백업한 매니페스트를 되돌립니다. kubelet이 이전 설정으로 파드를 다시 만듭니다. `crictl ps`에 `kube-apiserver`가 `Running`으로 다시 나오는지 봅니다.

```bash
sudo cp "$work/kube-apiserver.yaml.bak" /etc/kubernetes/manifests/kube-apiserver.yaml
sudo crictl ps --name kube-apiserver
```

API 서버가 다시 시작되면 내 PC에서 처음 만든 작업 폴더로 돌아갑니다. 부하 분산기 뒤에 여러 대가 있다면 `server`를 방금 설정한 노드 주소로 잠시 바꿉니다. `curl`로 `/version`과 `/readyz`를 확인합니다.

401 응답은 v1.38.0 소스의 [인증 실패 응답](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/apiserver/pkg/endpoints/filters/authentication.go#L128-L149)을 따른 예시입니다. 상태 확인 경로에 `verbose`를 붙이지 않으면 API 서버는 [`ok`만 반환합니다](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/apiserver/pkg/server/healthz/healthz.go#L322-L326).

```console
$ curl -sS --cacert ca.crt "$server/version"
{
  "kind": "Status",
  "apiVersion": "v1",
  "metadata": {},
  "status": "Failure",
  "message": "Unauthorized",
  "reason": "Unauthorized",
  "code": 401
}
$ curl -sS --cacert ca.crt "$server/readyz"
ok
```

`/version`의 응답 코드가 401로 바뀌었습니다. RBAC가 `/version`을 허용해도 익명 요청은 인증 단계에서 막힙니다. 반면 `/readyz`는 여전히 `ok`를 반환하므로 probe와 부하 분산기는 계속 상태를 확인할 수 있습니다. 첫 노드가 정상인지 확인한 뒤 나머지 컨트롤 플레인 노드에 한 대씩 적용합니다.
