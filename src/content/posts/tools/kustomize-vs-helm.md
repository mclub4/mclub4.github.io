---
title: "스테이징과 운영 설정, Kustomize와 Helm은 어떻게 나눌까"
description: "파드 수, 이미지 태그, 도메인만 다른 두 환경을 Kustomize와 Helm으로 나눠 보고, 두 방식이 만든 최종 YAML이 같은지 diff로 확인합니다."
category: tools
level: 2
date: 2026-12-28
checked: 2026-12-28
tldr:
  - "Helm은 빈칸이 있는 템플릿에 값 파일을 채워 YAML을 만듭니다. helm install과 helm upgrade로 설치하면 릴리스 기록이 남지만, Argo CD는 helm template으로 YAML만 만들어 적용합니다."
  - "Kustomize는 그대로 적용할 수 있는 YAML(base)에 환경별 변경(overlay)을 덧씌웁니다. 템플릿 문법이 없고 replicas, images, patches로 바꿀 값만 적습니다."
  - "도구를 바꿀 때는 두 방식의 최종 YAML을 같은 Kustomize로 정리해 diff가 비어 있는지 먼저 확인하고, Argo CD Application의 source만 바꿉니다. 되돌릴 때는 source를 원래대로 돌립니다."
tags: [Kustomize, Helm, overlay, kubectl kustomize, Argo CD, 환경 분리]
needs: [helm-render, argo-cd-gitops]
next: [terraform-drift, server-side-apply]
sources:
  - { t: "쿠버네티스 문서, Kustomize로 객체 관리하기", u: "https://kubernetes.io/docs/tasks/manage-kubernetes-objects/kustomization/" }
  - { t: "Kustomize 참조 문서(replicas, images, patches, helmCharts)", u: "https://kubectl.docs.kubernetes.io/references/kustomize/" }
  - { t: "Helm 4, v3 플러그인 옮기기(post-renderer는 플러그인 이름)", u: "https://helm.sh/docs/plugins/migrate" }
  - { t: "Argo CD v3.6.7, Kustomize 애플리케이션", u: "https://github.com/argoproj/argo-cd/blob/v3.6.7/docs/user-guide/kustomize.md" }
  - { t: "Argo CD v3.6.7, 도구를 고르는 규칙", u: "https://github.com/argoproj/argo-cd/blob/v3.6.7/docs/user-guide/tool_detection.md" }
---

웹 서버의 스테이징과 운영 설정은 파드 수, 이미지 태그, 도메인 세 가지만 다릅니다. 그런데 Deployment YAML을 통째로 복사해 두 벌로 관리합니다. 몇 달 뒤 열어 보니 스테이징 파일에만 고친 줄이 남아 있습니다. 이 글은 같은 Deployment 하나를 Kustomize와 Helm으로 나눠 보고, 두 방식이 만든 최종 YAML이 같은지 확인하는 방법을 보여 줍니다.

## 두 도구는 차이를 적는 자리가 다릅니다

Helm은 차트의 템플릿에 값을 채워 YAML을 만듭니다. 템플릿은 `{{ .Values.replicaCount }}` 같은 빈칸이 있는 양식이고, 값은 환경별 값 파일에 적습니다. [값을 찾는 순서는 앞의 글](/posts/helm-render/)에서 다뤘습니다.

Kustomize는 빈칸 없이 완성된 YAML에서 출발합니다. 공통 YAML을 모은 폴더가 base이고, base를 가져와 바꿀 값만 덧씌우는 환경별 폴더가 overlay입니다. 이 폴더들에는 무엇을 가져와 어떻게 바꿀지 적은 `kustomization.yaml`이 있습니다.

```compare
title: 같은 Deployment를 두 환경으로 나누는 자리
panels:
  - t: Helm
    tone: blue
    sub: 템플릿 + 값 파일
    steps:
      - templates/ | 빈칸이 있는 양식
      - values-prod.yaml | 빈칸에 넣을 값
      - helm template | 빈칸을 채운 YAML
    note: helm install로 설치하면 릴리스 기록이 남습니다.
  - t: Kustomize
    tone: green
    sub: 완성된 YAML + 덧씌울 값
    steps:
      - base/ | 그대로 적용할 수 있는 YAML
      - overlays/prod/ | 바꿀 값만 적은 파일
      - kubectl kustomize | 덧씌운 YAML
    note: 바뀐 기록은 Git 커밋에 남습니다.
```

Helm 4는 `helm install`과 `helm upgrade` 때 릴리스 기록을 클러스터에 남기고, `helm rollback`으로 이전 판에 돌아갈 수 있습니다. 다만 [Argo CD는 `helm template`](https://github.com/argoproj/argo-cd/blob/v3.6.7/docs/user-guide/helm.md)으로 YAML만 만들어 적용합니다. Argo CD로 배포하면 두 도구 모두 기록은 Git에 남습니다.

## Kustomize로 나눠 봅니다

준비물은 kubectl v1.38.0과 Helm 4.3.3입니다. kubectl v1.38.0에는 [Kustomize v5.8.3](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/kubectl/go.mod#L45)이 들어 있어 `kubectl kustomize`로 결과를 볼 수 있습니다. 클러스터에 접속하지 않습니다.

내 PC의 Bash에서 빈 작업 폴더를 만들고 base를 준비합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
mkdir -p base overlays/staging overlays/prod &&
cat > base/deployment.yaml <<'YAML' &&
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 1
  selector:
    matchLabels:
      app: web
  template:
    metadata:
      labels:
        app: web
    spec:
      containers:
      - name: web
        env:
        - name: PUBLIC_HOST
          value: www.example.com
        image: example.com/web:1.4.0
YAML
printf 'resources:\n- deployment.yaml\n' > base/kustomization.yaml
```

같은 작업 폴더에서 스테이징 overlay를 만듭니다. [`replicas`](https://kubectl.docs.kubernetes.io/references/kustomize/kustomization/replicas/)는 파드 수를, [`images`](https://kubectl.docs.kubernetes.io/references/kustomize/kustomization/images/)는 이름이 맞는 이미지의 태그를 바꿉니다. 도메인처럼 전용 필드가 없는 값은 [`patches`](https://kubectl.docs.kubernetes.io/references/kustomize/kustomization/patches/)에 바꿀 부분만 적습니다.

```bash
cat > overlays/staging/kustomization.yaml <<'YAML'
resources:
- ../../base
replicas:
- name: web
  count: 1
images:
- name: example.com/web
  newTag: "1.5.0"
patches:
- patch: |-
    apiVersion: apps/v1
    kind: Deployment
    metadata:
      name: web
    spec:
      template:
        spec:
          containers:
          - name: web
            env:
            - name: PUBLIC_HOST
              value: staging.example.com
YAML
```

운영 overlay도 같은 모양으로 만들고 세 값만 바꿉니다. 파일 하나만 열어도 그 환경의 세 값이 다 보이도록 base와 같은 값도 적었습니다.

```bash
cat > overlays/prod/kustomization.yaml <<'YAML'
resources:
- ../../base
replicas:
- name: web
  count: 3
images:
- name: example.com/web
  newTag: "1.4.0"
patches:
- patch: |-
    apiVersion: apps/v1
    kind: Deployment
    metadata:
      name: web
    spec:
      template:
        spec:
          containers:
          - name: web
            env:
            - name: PUBLIC_HOST
              value: www.example.com
YAML
```

같은 작업 폴더에서 두 환경의 최종 YAML을 견줍니다. `<(...)`는 명령의 출력을 파일처럼 넘기는 Bash 문법입니다. `diff` 결과에서 바뀐 줄만 고릅니다. Kustomize는 결과를 [JSON으로 바꿨다가 YAML로 쓰므로](https://github.com/kubernetes-sigs/kustomize/blob/api/v0.21.3/api/resource/resource.go#L382-L388) 키가 알파벳 순으로 놓입니다. 아래 출력은 이 규칙과 [쿠버네티스 문서](https://kubernetes.io/docs/tasks/manage-kubernetes-objects/kustomization/)에 나온 `kubectl kustomize`의 들여쓰기를 따른 예시입니다.

```console
$ diff <(kubectl kustomize overlays/staging) \
    <(kubectl kustomize overlays/prod) | grep '^[<>]'
<   replicas: 1
>   replicas: 3
<           value: staging.example.com
<         image: example.com/web:1.5.0
>           value: www.example.com
>         image: example.com/web:1.4.0
```

`<`는 스테이징, `>`는 운영의 줄입니다. 차이가 세 값뿐이라는 것을 눈으로 확인할 수 있습니다. 나중에 base의 다른 줄을 고치면 두 환경에 함께 들어갑니다.

## Helm으로 같은 Deployment를 만듭니다

같은 작업 폴더에 차트를 만듭니다. 템플릿은 base의 YAML에서 세 값을 빈칸으로 바꾼 것입니다.

```bash
mkdir -p chart/templates &&
printf 'apiVersion: v2\nname: web\nversion: 0.1.0\n' > chart/Chart.yaml &&
cat > chart/templates/deployment.yaml <<'YAML' &&
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: {{ .Values.replicaCount }}
  selector:
    matchLabels:
      app: web
  template:
    metadata:
      labels:
        app: web
    spec:
      containers:
      - name: web
        env:
        - name: PUBLIC_HOST
          value: {{ .Values.host }}
        image: {{ .Values.image.repository }}:{{ .Values.image.tag }}
YAML
cat > chart/values-staging.yaml <<'YAML' &&
replicaCount: 1
host: staging.example.com
image:
  repository: example.com/web
  tag: "1.5.0"
YAML
cat > chart/values-prod.yaml <<'YAML'
replicaCount: 3
host: www.example.com
image:
  repository: example.com/web
  tag: "1.4.0"
YAML
```

Helm 템플릿에는 조건문과 반복문도 쓸 수 있어 환경마다 차이가 많을 때 편합니다. 대신 리뷰하는 사람은 템플릿과 값 파일을 함께 읽어야 최종 YAML을 알 수 있습니다. Kustomize의 overlay는 바뀌는 값이 YAML 그대로 보입니다.

## 도구를 바꾸기 전에 최종 YAML을 견줍니다

Argo CD로 배포하는 앱을 Helm에서 Kustomize로 옮긴다고 해 봅니다. 먼저 두 방식이 같은 YAML을 만드는지 봅니다. 그대로 `diff`를 하면 Helm이 붙인 `# Source` 주석과 YAML을 쓰는 형식의 차이까지 섞여 나올 수 있습니다. 그래서 Helm 출력에서 주석을 빼고 Kustomize로 한 번 더 통과시켜 형식을 맞춥니다.

같은 작업 폴더에서 실행합니다. `diff`는 두 입력이 같으면 아무것도 출력하지 않고 0으로 끝나므로 `same`이 찍힙니다.

```console
$ mkdir from-helm
$ helm template web ./chart -f chart/values-prod.yaml | grep -v '^#' > from-helm/all.yaml
$ printf 'resources:\n- all.yaml\n' > from-helm/kustomization.yaml
$ diff <(kubectl kustomize overlays/prod) <(kubectl kustomize from-helm) && echo same
same
```

실제 차트가 `helm.sh/chart` 같은 라벨을 붙인다면 그 줄이 diff에 나옵니다. 그 차이를 overlay에 옮기거나 일부러 빼기로 정한 뒤에 다음으로 넘어갑니다. `spec.selector`에 든 라벨은 옮겨야 합니다. [Deployment의 selector는 만든 뒤 바꿀 수 없어서](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#label-selector-updates) 동기화가 실패합니다. 파드 템플릿의 라벨을 빼면 파드가 교체됩니다. [Argo CD v3.6.7](https://github.com/argoproj/argo-cd/blob/v3.6.7/hack/tool-versions.sh)에 든 Kustomize도 v5.8.3이라 내 PC의 결과와 같은 판으로 만듭니다.

```flow
title: 도구를 바꾸는 순서
steps:
  - 최종 YAML 비교 | diff가 비어 있는지 봅니다
  - source 변경 | path를 바꾸고 helm 항목을 뺀 커밋
  - 변경 없음 확인 | Synced, generation 그대로
  - t: 문제가 생기면
    d: 그 커밋을 되돌립니다
    tone: orange
```

Application의 source에서 경로를 바꾸고 `helm` 항목을 지웁니다. [Argo CD는 도구가 명시돼 있으면](https://github.com/argoproj/argo-cd/blob/v3.6.7/docs/user-guide/tool_detection.md) 그 도구를 쓰므로 `helm`이 남아 있으면 Kustomize 폴더도 Helm으로 읽으려 합니다.

```diff
   source:
     repoURL: https://example.com/ops.git
     targetRevision: main
-    path: chart
-    helm:
-      valueFiles:
-        - values-prod.yaml
+    path: overlays/prod
```

내 PC에서 운영 클러스터에 접속한 kubectl로, 바꾸기 전에 Deployment의 `generation`을 적어 둡니다. 쿠버네티스는 Deployment의 [spec이나 주석이 바뀔 때만](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/registry/apps/deployment/strategy.go#L131-L137) 이 숫자를 1 올립니다.

```console
$ before=$(kubectl get deployment web -n prod -o jsonpath='{.metadata.generation}')
```

source를 바꾼 커밋이 반영된 뒤 같은 셸에서 확인합니다. 출력은 Application과 Deployment의 필드를 jsonpath로 고른 형식입니다.

```console
$ kubectl get application web -n argocd \
    -o jsonpath='{.spec.source.path} {.status.sync.status}{"\n"}'
overlays/prod Synced
$ after=$(kubectl get deployment web -n prod -o jsonpath='{.metadata.generation}')
$ [ "$before" = "$after" ] && echo same
same
```

`same`이 나오지 않거나 파드가 교체되면 source를 바꾼 커밋을 `git revert`로 되돌립니다. 경로가 `chart`로 돌아가면 Argo CD는 다시 Helm으로 YAML을 만듭니다.

## 설정 값이 바뀌면 파드를 다시 띄우려면

ConfigMap 내용만 바꾸면 Deployment의 파드 템플릿은 그대로라 파드가 교체되지 않습니다. Kustomize의 `configMapGenerator`는 내용으로 계산한 해시를 ConfigMap 이름 뒤에 붙입니다. 아래는 [쿠버네티스 문서](https://kubernetes.io/docs/tasks/manage-kubernetes-objects/kustomization/#configmapgenerator)에 나온 입력과 출력입니다.

```yaml
configMapGenerator:
- name: example-configmap-2
  literals:
  - FOO=Bar
```

```console
$ kubectl kustomize ./
apiVersion: v1
data:
  FOO: Bar
kind: ConfigMap
metadata:
  name: example-configmap-2-g2hdhfc6tk
```

값을 바꾸면 접미사가 바뀝니다. 이 ConfigMap을 이름으로 가리키는 Deployment의 참조도 Kustomize가 새 이름으로 바꿉니다. 파드 템플릿이 달라지므로 새 파드로 교체됩니다. Helm에는 이런 생성기가 없습니다. [Helm 문서](https://helm.sh/docs/howto/charts_tips_and_tricks/#automatically-roll-deployments)는 ConfigMap 템플릿의 `sha256sum`을 파드 템플릿 주석에 넣는 방법을 안내합니다.

## 외부 차트에 우리 차이만 덧씌우려면

외부에서 받은 차트에 값 파일로 바꿀 수 없는 줄이 있을 때 두 도구를 섞습니다. 각각 대가가 있습니다.

Kustomize의 [`helmCharts`](https://kubectl.docs.kubernetes.io/references/kustomize/kustomization/helmcharts/)는 Kustomize가 `helm template`을 실행한 결과에 patches를 덧씌웁니다. `--enable-helm` 옵션이 필요합니다. Argo CD에서는 `argocd-cm`의 `kustomize.buildOptions`에 이 옵션을 넣는데, 모든 Kustomize 앱에 함께 적용됩니다. Kustomize는 받은 차트를 `charts/` 폴더에 두고 그 자리에 차트가 있으면 다시 받지 않습니다. [소스](https://github.com/kubernetes-sigs/kustomize/blob/api/v0.21.3/api/internal/builtins/HelmChartInflationGenerator.go#L157-L169)를 보면 `repo`와 `version`을 함께 적을 때만 폴더 이름에 버전이 붙습니다. `version`을 빼면 처음 받은 차트를 계속 씁니다. CRD는 `includeCRDs`를 켜야 결과에 들어갑니다.

Helm의 post-renderer는 `helm install`과 `helm upgrade`가 만든 YAML을 다른 프로그램에 넘겨 고친 뒤 설치합니다. [Helm 3에서는 실행 파일 경로](https://github.com/helm/helm/blob/v3.22.2/cmd/helm/flags.go#L122)를 받았습니다. [Helm 4에서는](https://helm.sh/docs/plugins/migrate) `postrenderer/v1` 종류의 플러그인 이름을 받습니다. [Helm 문서](https://helm.sh/docs/topics/advanced/#post-rendering)에 따르면 Helm 4는 훅도 post-renderer에 넘깁니다. 같은 릴리스를 업그레이드하는 사람은 모두 같은 post-renderer를 써야 같은 결과가 나옵니다.

실습이 끝나면 같은 셸에서 `cd / && rm -r -- "$work"`로 작업 폴더를 지웁니다.
