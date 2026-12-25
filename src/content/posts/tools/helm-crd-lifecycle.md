---
title: "helm uninstall은 CRD도 지울까"
description: "Helm이 설치, 업그레이드, 삭제 때 CRD를 어떻게 처리하는지 crds 폴더와 templates 폴더로 나눠 살펴봅니다."
category: tools
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "Helm은 차트를 설치할 때만 crds/ 폴더의 CRD를 보냅니다. Helm 4 기본 설정에서는 새로 설치할 때 이미 있는 CRD도 차트 내용으로 고칩니다. helm upgrade로는 이 CRD를 바꿀 수 없고 helm uninstall을 실행해도 그대로 남습니다."
  - "Helm은 templates/에 넣은 CRD를 다른 자원처럼 업그레이드하고 삭제합니다. CRD를 지우면 그 종류의 커스텀 리소스도 네임스페이스에 관계없이 함께 사라집니다."
  - "templates/의 CRD에 helm.sh/resource-policy: keep 주석을 달면 helm uninstall을 실행해도 CRD가 남습니다. CRD를 지우기 전에 kubectl get crd와 kubectl get <종류> -A로 남은 자원을 확인합니다."
tags: [Helm, CRD, helm uninstall, 커스텀 리소스, resource-policy]
needs: [helm-render, crd-operator]
next: [finalizer-stuck]
sources:
  - { t: "Helm 4.3.3 문서, crds 폴더와 CRD의 제약", u: "https://helm.sh/docs/topics/charts/#custom-resource-definitions-crds" }
  - { t: "Helm 4.3.3 문서, CRD 모범 사례와 CRD만 담은 차트", u: "https://helm.sh/docs/chart_best_practices/custom_resource_definitions/" }
  - { t: "Helm 4.3.3 문서, helm.sh/resource-policy: keep", u: "https://helm.sh/docs/howto/charts_tips_and_tricks/#tell-helm-not-to-uninstall-a-resource" }
  - { t: "Helm 4.3.3 소스, 설치할 때 crds 폴더를 보내는 코드", u: "https://github.com/helm/helm/blob/v4.3.3/pkg/action/install.go#L185-L218" }
  - { t: "쿠버네티스 공식 문서, CRD를 지우면 커스텀 리소스도 지워짐", u: "https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/#delete-a-customresourcedefinition" }
---

오퍼레이터 차트를 시험한 뒤 `helm uninstall`을 실행했습니다. 그런데 `kubectl get crd`로 확인해 보니 차트가 설치한 CRD가 그대로 남아 있습니다. 반면 다른 차트를 지웠을 때는 다른 팀의 네임스페이스에 있던 커스텀 리소스까지 사라졌습니다.

## Helm은 어느 폴더에 있는 CRD를 지울까

CRD(CustomResourceDefinition)는 쿠버네티스에 새 리소스 종류를 등록하는 객체입니다. 이렇게 등록한 종류에 속하는 객체를 커스텀 리소스(CR)라고 합니다. [CRD와 Operator 글](/posts/crd-operator/)에서 둘의 관계를 더 자세히 설명합니다.

Helm은 차트의 `templates/` 폴더에 있는 CRD를 다른 자원과 마찬가지로 관리합니다. 그래서 `helm uninstall`을 실행하면 CRD도 지웁니다. 이때 모든 네임스페이스에서 그 종류의 CR이 함께 사라집니다.

이런 삭제를 막기 위해 Helm은 `crds/` 폴더에 있는 CRD를 지우지 않습니다. [Helm 문서](https://helm.sh/docs/topics/charts/#limitations-on-crds)에 따르면 업그레이드나 롤백 때도 이 폴더의 CRD를 설치하지 않습니다. 같은 문서에서는 차트를 설치할 때 기존 CRD를 건너뛴다고 설명합니다. 다만 Helm 4의 기본 설정에서는 이미 있는 CRD도 바뀔 수 있습니다. 이 차이는 마지막 절에서 설명합니다.

```compare
title: 차트 안 CRD의 자리에 따라
panels:
  - t: crds/ 폴더
    tone: green
    steps:
      - install | 없으면 만듦, Helm 4는 있으면 고침
      - upgrade, rollback | 건드리지 않음
      - uninstall | 지우지 않음
    note: 템플릿 문법을 쓸 수 없습니다.
  - t: templates/ 폴더
    tone: red
    steps:
      - install | 다른 자원과 함께 만듦
      - upgrade | 차트 내용대로 바꿈
      - uninstall | 지움, CR도 모두 사라짐
    note: keep 주석이 있으면 지우지 않습니다.
```

## crds/에 넣은 CRD는 남습니다

내 PC에서 Helm 4.3.3과 kubectl로 실습용 클러스터에 접속합니다. 아래 출력은 Helm 4.3.3 소스와 쿠버네티스 공식 문서의 형식에 맞춘 예시입니다.

먼저 내 PC에서 현재 연결 설정의 이름을 확인합니다. `practice`는 예시로 쓴 이름입니다. 실습용 클러스터에 연결한 게 아니라면 여기서 멈춥니다.

```console
$ kubectl config current-context
practice
```

같은 터미널에서 빈 작업 폴더를 만들고 그 안에 차트를 만듭니다. `crds/`에 넣을 CRD로는 [쿠버네티스 문서의 CronTab 예제](https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/#create-a-customresourcedefinition)를 조금 줄여서 씁니다. `#`으로 시작하는 설명과 필드 몇 개를 뺐습니다. `templates/`에는 CronTab 종류의 CR을 하나 넣습니다.

```bash
work=$(mktemp -d) && cd "$work" && (
set -e
mkdir -p crontab/crds crontab/templates
cat > crontab/Chart.yaml <<'YAML'
apiVersion: v2
name: crontab
version: 0.1.0
YAML
cat > crontab/crds/crontab.yaml <<'YAML'
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata:
  name: crontabs.stable.example.com
spec:
  group: stable.example.com
  versions:
    - name: v1
      served: true
      storage: true
      schema:
        openAPIV3Schema:
          type: object
          properties:
            spec:
              type: object
              properties:
                cronSpec: {type: string}
                image: {type: string}
  scope: Namespaced
  names: {plural: crontabs, singular: crontab, kind: CronTab}
YAML
cat > crontab/templates/sample.yaml <<'YAML'
apiVersion: stable.example.com/v1
kind: CronTab
metadata:
  name: from-chart
spec:
  cronSpec: "* * * * */5"
  image: my-awesome-cron-image
YAML
)
```

작업 폴더에서 `crd-lab` 네임스페이스에 차트를 설치합니다. 다른 팀도 같은 CRD를 쓰는 상황을 가정해 `team-b` 네임스페이스에 CR을 하나 더 만듭니다.

```console
$ helm install demo ./crontab -n crd-lab --create-namespace
NAME: demo
...
STATUS: deployed
REVISION: 1
...
$ kubectl create namespace team-b
namespace/team-b created
$ kubectl -n team-b create -f - <<'YAML'
apiVersion: stable.example.com/v1
kind: CronTab
metadata: {name: from-team-b}
spec: {cronSpec: "* * * * */5", image: my-awesome-cron-image}
YAML
crontab.stable.example.com/from-team-b created
```

Helm에서는 차트를 설치한 결과를 릴리스라고 합니다. 내 PC에서 `helm get manifest`를 실행해 `demo` 릴리스에 어떤 자원이 있는지 확인합니다. 출력에는 `templates/`에 넣은 CR만 보이고 CRD는 보이지 않습니다.

```console
$ helm get manifest demo -n crd-lab
---
# Source: crontab/templates/sample.yaml
apiVersion: stable.example.com/v1
kind: CronTab
...
```

이제 내 PC에서 `demo` 릴리스를 지우고 어떤 CRD와 CR이 남았는지 확인합니다. `kubectl get crd`에 `-o name`을 붙이면 자원의 종류와 이름만 나옵니다.

```console
$ helm uninstall demo -n crd-lab
release "demo" uninstalled
$ kubectl get crd crontabs.stable.example.com -o name
customresourcedefinition.apiextensions.k8s.io/crontabs.stable.example.com
$ kubectl get crontabs -A
NAMESPACE   NAME          AGE
team-b      from-team-b   ...
```

Helm은 릴리스에 기록한 `from-chart`만 지웠습니다. CRD는 릴리스 기록에 없어 그대로 남았습니다. `team-b`의 `from-team-b`도 여전히 목록에 보입니다.

## CRD를 지우면 CR도 모두 사라집니다

CRD를 직접 지우기 전에는 그 종류의 CR이 어느 네임스페이스에 남아 있는지 확인합니다. 앞에서 실행한 `kubectl get crontabs -A`의 `-A`는 모든 네임스페이스를 조회하는 옵션입니다. 여기서는 실습용 `team-b`에만 CR이 하나 남았습니다. 이제 내 PC에서 CRD를 지우고 목록에서 사라졌는지 확인합니다.

```console
$ kubectl delete crd crontabs.stable.example.com
customresourcedefinition.apiextensions.k8s.io "crontabs.stable.example.com" deleted
$ kubectl get crd -o name | grep -F crontabs.stable.example.com || echo "없음"
없음
```

[쿠버네티스 문서](https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/#delete-a-customresourcedefinition)에서는 CRD를 지운 뒤 API 서버가 하는 일을 설명합니다. API 서버는 해당 리소스의 API 경로를 닫습니다. 그 종류의 CR을 모두 지우므로 `team-b`의 `from-team-b`도 사라집니다. 같은 CRD를 다시 만들어도 이전에 만든 CR은 돌아오지 않습니다.

차트의 `templates/`에 CRD를 넣으면 `helm uninstall`을 실행할 때 Helm이 대신 CRD를 지웁니다.

> [!WARNING]
> finalizer는 정리 작업이 끝날 때까지 쿠버네티스가 객체를 삭제하지 않도록 하는 표시입니다. CR에 finalizer가 남아 있을 때 정리 작업을 맡은 컨트롤러를 먼저 지우면 CR 삭제가 멈출 수 있습니다. 그러면 CRD 삭제도 끝나지 않습니다. CR을 먼저 지우고 컨트롤러와 CRD를 차례로 지웁니다. 삭제가 멈췄을 때 확인할 항목은 [finalizer 글](/posts/finalizer-stuck/)에 정리했습니다.

## CRD를 별도 차트로 옮기고 keep 주석을 답니다

`helm upgrade`는 `crds/`에 있는 CRD를 바꾸지 않습니다. 이 CRD에 새 필드를 추가하려면 변경 사항을 직접 적용해야 합니다. 차트와 함께 CRD도 업그레이드하려면 `templates/`에 넣을 수 있습니다.

[Helm 문서](https://helm.sh/docs/chart_best_practices/custom_resource_definitions/#method-2-separate-charts)에서 소개한 두 번째 방법대로 CRD만 담은 차트를 따로 만듭니다. 이렇게 나누면 앱 차트를 지워도 CRD는 남습니다.

작업 폴더에서 앱 차트의 `crds/` 폴더를 지우고 `crontab-crds` 차트를 만듭니다. 앞에서 쓴 CRD를 새 차트의 `templates/`에 넣습니다. 바뀐 부분은 `helm.sh/resource-policy: keep` 주석 하나뿐입니다. 이 주석이 있으면 Helm은 `uninstall`, `upgrade`, `rollback`을 실행할 때 해당 자원을 지우지 않습니다.

```bash
(
set -e
rm crontab/crds/crontab.yaml
rmdir crontab/crds
mkdir -p crontab-crds/templates
cat > crontab-crds/Chart.yaml <<'YAML'
apiVersion: v2
name: crontab-crds
version: 0.1.0
YAML
cat > crontab-crds/templates/crontab.yaml <<'YAML'
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata:
  name: crontabs.stable.example.com
  annotations:
    helm.sh/resource-policy: keep
spec:
  group: stable.example.com
  versions:
    - name: v1
      served: true
      storage: true
      schema:
        openAPIV3Schema:
          type: object
          properties:
            spec:
              type: object
              properties:
                cronSpec: {type: string}
                image: {type: string}
  scope: Namespaced
  names: {plural: crontabs, singular: crontab, kind: CronTab}
YAML
)
```

이제 앱 차트에는 CR 템플릿만 남았습니다. 작업 폴더에서 CRD 차트를 먼저 설치한 다음 앱 차트를 설치합니다. [Helm 4.3.3 소스](https://github.com/helm/helm/blob/v4.3.3/pkg/action/install.go#L222-L244)가 사용 준비(`Established`)를 항상 기다리는 것은 `crds/`의 CRD뿐입니다. 그래서 중간에 [`kubectl wait`](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_wait/)로 확인합니다. 그 줄의 출력은 [kubectl 소스](https://github.com/kubernetes/kubectl/blob/v0.38.0/pkg/cmd/wait/wait.go#L115)의 형식을 따랐습니다.

```console
$ helm install crontab-crds ./crontab-crds
...
STATUS: deployed
...
$ kubectl wait --for=condition=Established crd/crontabs.stable.example.com
customresourcedefinition.apiextensions.k8s.io/crontabs.stable.example.com condition met
$ helm install demo ./crontab -n crd-lab
...
STATUS: deployed
...
```

내 PC에서 CRD 차트를 지운 뒤 앱 차트로 만든 CR이 남아 있는지 확인합니다. 아래 출력은 Helm 4.3.3 소스의 메시지 형식에 맞춘 예시입니다.

```console
$ helm uninstall crontab-crds
These resources were kept due to the resource policy:
[CustomResourceDefinition] crontabs.stable.example.com

release "crontab-crds" uninstalled
$ kubectl get crontabs -n crd-lab -o name
crontab.stable.example.com/from-chart
```

출력에서 `kept` 문구 아래에 CRD 이름이 보입니다. Helm이 CRD를 지우지 않아 `from-chart`도 그대로 남았습니다. 다만 [Helm 문서](https://helm.sh/docs/howto/charts_tips_and_tricks/#tell-helm-not-to-uninstall-a-resource)에 따르면 Helm은 이렇게 남은 CRD를 더 이상 관리하지 않습니다.

## Helm 4로 다시 설치하면 기존 CRD도 바뀔 수 있습니다

Helm 4는 새 릴리스를 설치할 때 기본적으로 [Server-Side Apply](/posts/server-side-apply/)를 씁니다. Helm 4.3.3 소스를 보면 Helm은 `crds/`의 CRD에도 필드 관리자 이름을 `helm`으로 지정해 Apply 요청을 보냅니다. Apply 요청은 이미 있는 객체에 보내면 그 객체를 고칩니다. 따라서 Helm 4는 앞서 소개한 문서의 설명과 달리 이미 있는 CRD도 건너뛰지 않습니다.

`helm uninstall`을 실행한 뒤 새 버전의 차트를 설치한다고 가정해 봅니다. 이때 남아 있던 CRD가 새 차트의 내용에 맞게 바뀔 수 있습니다. 다른 관리자가 맡은 필드의 값이 차트와 다르면 충돌이 일어나 설치에 실패합니다.

`--server-side=false`로 설치하면 Helm은 Create 요청을 보냅니다. 이때는 이미 있는 CRD를 건너뛰고 디버그 로그만 남깁니다.

Helm 4에서도 `helm upgrade`는 `crds/`의 CRD를 API 서버에 보내지 않습니다. 다만 `helm upgrade --install`을 실행했을 때 릴리스가 없으면 새로 설치하므로 `crds/`의 CRD도 보냅니다.
