---
title: "ExternalSecret은 Ready인데 왜 Secret이 없을까"
description: "외부 저장소에서 비밀번호를 읽고도 주문 앱이 기다리는 Secret을 만들지 않은 이유를 ESO의 상태 기록에서 찾습니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "ESO의 Core Controller가 ExternalSecret에 지정한 외부 값을 읽고 생성 정책에 따라 Secret에 씁니다."
  - "ESO v3.0.0에서 생성 정책이 `Merge`이고 대상 Secret이 없으면 외부 조회에 성공해도 `Ready=True`와 `SecretMissing`이 함께 찍힙니다."
  - "ESO가 새 Secret을 만들고 관리해야 한다면 기본 생성 정책인 `Owner`를 씁니다."
tags: [쿠버네티스, External Secrets Operator, ExternalSecret, SecretStore, SecretMissing]
needs: [secret-mount, reconcile-loop]
next: [eso-refresh, vault-dynamic-secrets]
sources:
  - { t: "ESO v3.0.0, 구성 요소와 Core Controller", u: "https://external-secrets.io/v3.0.0/api/components/" }
  - { t: "ESO v3.0.0, ExternalSecret의 설정과 상태", u: "https://external-secrets.io/v3.0.0/api/externalsecret/" }
  - { t: "ESO 3.0 업그레이드 안내, v1 도입과 v1beta1 제거", u: "https://external-secrets.io/v3.0.0/guides/migration-3.0/" }
  - { t: "ESO v3.0.0 소스, 외부 값 조회와 Secret 생성 정책", u: "https://github.com/external-secrets/external-secrets/blob/v3.0.0/pkg/controllers/externalsecret/externalsecret_controller.go" }
  - { t: "ESO v3.0.0 시험 코드, Merge일 때 대상 Secret이 없는 경우", u: "https://github.com/external-secrets/external-secrets/blob/v3.0.0/pkg/controllers/externalsecret/externalsecret_controller_test.go#L603-L635" }
---

주문 앱은 시작할 때 파일에서 데이터베이스 비밀번호를 읽습니다. 쿠버네티스 설정에는 Secret에 든 비밀번호를 앱에 파일로 건네라고 적었습니다. 그런데 외부 저장소에는 비밀번호가 있고, 앱이 기다리는 Secret은 없습니다.

## Ready 옆에 적힌 이유를 봅니다

외부 저장소에서 비밀번호를 가져오는 프로그램이 External Secrets Operator(ESO)입니다. 어디서 무엇을 가져와 어느 Secret에 넣을지 적어 둔 설정이 `ExternalSecret`입니다.

`shop` 네임스페이스에 `db-sync`라는 ExternalSecret이 있습니다. 주문 앱이 같은 곳에서 [파일로 읽을 Secret](/posts/secret-mount/)의 이름은 `db-login`입니다.

ESO v3.0.0이 설치된 클러스터에서 `db-sync`의 상태를 봅니다. `kubectl`에는 이 설정을 조회할 수 있는 계정을 연결해 둡니다.

내 PC의 Bash에서 `-n shop`으로 네임스페이스를 고릅니다. `fmt`에는 상태 항목마다 이름, 판정, 이유를 출력하는 형식을 담습니다. [ESO 시험 코드](https://github.com/external-secrets/external-secrets/blob/v3.0.0/pkg/controllers/externalsecret/externalsecret_controller_test.go#L603-L635)의 상태를 [kubectl 출력 형식](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_get/)에 맞춘 예시입니다.

```console
$ fmt='{{range .status.conditions}}{{println .type .status .reason}}{{end}}'
$ kubectl -n shop get externalsecret db-sync -o go-template="$fmt"
Ready True SecretMissing
```

`Ready`가 `True`인데도 맨 끝에 `SecretMissing`이 찍힙니다. 여기서 **없다고 한 대상은 쿠버네티스의 `db-login`**입니다. 외부 저장소에서 비밀번호를 찾지 못했다는 뜻으로 읽으면 엉뚱한 곳을 점검하게 됩니다.

## 비밀번호가 들어갈 자리를 찾습니다

이 예에서는 AWS Secrets Manager에 `shop/db-password`라는 이름으로 비밀번호 한 개를 저장했습니다. 외부 저장소에 접속할 때 쓸 설정을 `SecretStore`라고 합니다.

[AWS 역할](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles.html)은 프로그램에 권한을 부여하는 방법입니다. 여기서는 ESO 컨트롤러가 실행되는 파드에 이 비밀번호만 읽을 수 있는 역할을 줬습니다. [파드의 역할을 쓰는 예시](https://external-secrets.io/v3.0.0/provider/aws-access/)라서 접속 설정에는 서비스 이름과 비밀번호를 저장한 지역(`region`)만 적습니다.

```yaml
apiVersion: external-secrets.io/v1
kind: SecretStore
metadata:
  name: shop-store
  namespace: shop
spec:
  provider:
    aws:
      service: SecretsManager
      region: eu-central-1
```

`shop-store`만 보면 어느 비밀번호를 가져올지 알 수 없습니다. 그 이름은 [ExternalSecret의 설정 형식](https://external-secrets.io/v3.0.0/api/externalsecret/)에 맞춰 `db-sync`에 적습니다.

```yaml
apiVersion: external-secrets.io/v1
kind: ExternalSecret
metadata:
  name: db-sync
  namespace: shop
spec:
  secretStoreRef:
    kind: SecretStore
    name: shop-store
  data:
    - remoteRef:
        key: shop/db-password
      secretKey: password
  target:
    name: db-login
    creationPolicy: Merge
```

`secretStoreRef`로 앞의 `shop-store`를 고릅니다. 그 저장소에서 읽을 이름은 `remoteRef.key`입니다. 읽은 값을 넣을 Secret 이름은 `target.name`이고 그 안의 항목 이름은 `secretKey`입니다.

앱에서 참조하는 이름은 `db-login`과 `password`입니다. 외부 저장소에서 비밀번호 이름이 바뀌어도 이 두 이름을 유지하면 앱 설정은 그대로 쓸 수 있습니다.

> [!NOTE]
> 쿠버네티스에 새 자원의 형식을 등록할 때 쓰는 문서를 CRD라고 합니다. ESO는 v0.16.0에서 `external-secrets.io/v1`을 도입했습니다. [ESO 3.0](https://external-secrets.io/v3.0.0/guides/migration-3.0/)부터는 위 두 자원의 CRD에 `v1beta1`이 없습니다. `ClusterExternalSecret`과 `ClusterSecretStore`에서도 같은 버전을 뺐습니다.

## 누가 비밀번호를 읽을까

ESO에서 [원하는 상태와 현재 상태를 맞추는 일](/posts/reconcile-loop/)은 Core Controller가 맡습니다. 이 컨트롤러는 외부 값을 읽기 전에 쿠버네티스에 `db-login`이 있는지부터 확인합니다.

```seq
title: db-login이 없고 생성 정책이 Merge일 때
desc: shop-store로 외부 비밀번호를 읽는 데 성공한 경우입니다.
actors: [API 서버, 컨트롤러, AWS 저장소]
msgs:
  - { from: 컨트롤러, to: API 서버, t: db-login 조회 }
  - { from: API 서버, to: 컨트롤러, t: Secret 없음, dash: true }
  - { from: 컨트롤러, to: AWS 저장소, t: shop/db-password 조회 }
  - { from: AWS 저장소, to: 컨트롤러, t: 비밀번호, dash: true, tone: blue }
  - { note: Merge이므로 생성 생략, at: 컨트롤러, tone: orange }
  - { from: 컨트롤러, to: API 서버, t: db-sync 상태 기록, d: "Ready=True, SecretMissing", tone: orange }
```

[조회 함수 `GetSecret`](https://github.com/external-secrets/external-secrets/blob/v3.0.0/pkg/controllers/externalsecret/externalsecret_controller_secret.go#L125-L150)이 값을 돌려주면 컨트롤러는 그 값을 `password`라는 이름으로 메모리에 저장합니다. 그 뒤에 [생성 정책](https://github.com/external-secrets/external-secrets/blob/v3.0.0/pkg/controllers/externalsecret/externalsecret_controller.go#L545-L586)인 `target.creationPolicy`를 봅니다.

`Merge`는 기존 Secret에 항목을 합치라는 뜻입니다. 대상 Secret이 없으면 컨트롤러는 새로 만들지 않습니다. 이 경우에도 [처리를 마쳤다고 기록합니다](https://github.com/external-secrets/external-secrets/blob/v3.0.0/pkg/controllers/externalsecret/externalsecret_controller.go#L549-L558). 그래서 `Ready`만 봐서는 비밀번호를 저장했는지 알 수 없습니다.

## db-login을 누가 만들지 정합니다

다른 프로그램이 `db-login`을 만들고 ESO는 비밀번호만 채워야 한다면 `Merge`가 맞습니다. 이때는 그 프로그램이 `shop`에 Secret을 만들었는지부터 확인합니다. Secret이 나중에 생겨도 다른 변경이 없으면 컨트롤러는 `refreshInterval`(기본 1시간)이 지난 뒤에 다시 확인합니다.

다른 프로그램이 Secret을 만들 수도, 안 만들 수도 있다면 [`CreateOrMerge`](https://github.com/external-secrets/external-secrets/blob/v3.0.0/pkg/controllers/externalsecret/externalsecret_controller.go#L559-L569)를 씁니다. Secret이 없으면 만들고, 있으면 기존 키를 남긴 채 합칩니다. 소유자를 기록하지 않으므로 ExternalSecret을 지워도 Secret은 남습니다.

여기서는 `db-login`을 따로 만들어 줄 프로그램이 없습니다. Core Controller가 쿠버네티스에 요청을 보낼 때 쓰는 계정을 서비스 계정이라고 합니다. 이 계정에 `shop`의 Secret을 만들고 수정할 권한이 있는지 내 PC에서 확인합니다. 다른 계정으로 묻는 `--as`는 사용자 가장(impersonate) 권한이 있어야 쓸 수 있습니다. 두 명령 모두 `yes`가 나와야 합니다.

```bash
sa=system:serviceaccount:<ESO 네임스페이스>:<서비스 계정 이름>
kubectl auth can-i create secrets -n shop --as="$sa"
kubectl auth can-i update secrets -n shop --as="$sa"
```

`db-sync`의 `creationPolicy`를 `Merge`에서 [기본값인 `Owner`](https://github.com/external-secrets/external-secrets/blob/v3.0.0/config/crds/bases/external-secrets.io_externalsecrets.yaml#L563-L574)로 바꿉니다. 내 PC에서 지금 설정을 작업 폴더에 저장해 두고 바꿉니다. 되돌릴 때는 같은 명령에서 `Owner`를 `Merge`로 바꿔 실행합니다. 그러면 컨트롤러가 `db-login`의 소유자 기록을 지우지만 [Secret은 남습니다](https://github.com/external-secrets/external-secrets/blob/v3.0.0/pkg/controllers/externalsecret/externalsecret_controller.go#L884-L890).

```bash
work=$(mktemp -d) && cd "$work" &&
  kubectl -n shop get externalsecret db-sync -o yaml > db-sync-before.yaml
kubectl -n shop patch externalsecret db-sync --type merge \
  -p '{"spec":{"target":{"creationPolicy":"Owner"}}}'
```

Argo CD 같은 GitOps 도구로 `db-sync`를 관리한다면 Git의 설정을 고칩니다. 클러스터에서만 바꾸면 다음 동기화 때 되돌아갑니다.

이제 컨트롤러는 `password`를 담은 `db-login`을 [API 서버에 만들어 달라고 요청합니다](https://github.com/external-secrets/external-secrets/blob/v3.0.0/pkg/controllers/externalsecret/externalsecret_controller.go#L1027-L1053). 새 Secret의 소유자는 `db-sync`입니다. 나중에 `db-sync`를 삭제하면 `db-login`도 함께 삭제됩니다.

컨트롤러가 변경을 반영한 뒤 내 PC의 같은 Bash에서 다시 조회합니다. 아래는 [컨트롤러가 Secret을 만든 뒤 기록한 상태](https://github.com/external-secrets/external-secrets/blob/v3.0.0/pkg/controllers/externalsecret/externalsecret_controller.go#L627-L628)를 앞과 같은 형식으로 보여 주는 예시입니다.

```console
$ kubectl -n shop get externalsecret db-sync -o go-template="$fmt"
Ready True SecretSynced
```

`True`는 그대로이고 이유가 `SecretMissing`에서 `SecretSynced`로 바뀌었습니다.

`db-login`을 조회할 권한이 있다면 내 PC의 같은 Bash에서 항목 이름만 출력해 봅니다. [Go 템플릿](https://pkg.go.dev/text/template#hdr-Variables)에서 `$k`는 이름이고 `$v`는 값입니다. 아래는 [Secret에 값을 넣는 코드](https://github.com/external-secrets/external-secrets/blob/v3.0.0/pkg/controllers/externalsecret/externalsecret_controller_template.go#L74-L85)와 위 설정을 따른 출력 예시입니다.

```console
$ keys='{{range $k, $v := .data}}{{println $k}}{{end}}'
$ kubectl -n shop get secret db-login -o go-template="$keys"
password
```

주문 앱이 찾던 `db-login`에 `password` 항목이 생겼습니다.
