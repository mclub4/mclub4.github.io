---
title: "Helm에 3을 넣었는데 왜 파드 수는 2일까"
description: "helm template으로 만든 Deployment에서 파드 수가 어디서 왔는지 찾고, 값 파일 두 개의 순서를 바꿔 확인합니다."
category: tools
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "이 차트에서는 두 파일에 모두 `replicaCount`가 있어 뒤에 넘긴 공통 파일의 2가 운영용 파일의 3을 덮어씁니다."
  - "템플릿이 읽는 키를 `--set` 계열 옵션에서 먼저 찾고, 없으면 `-f`로 넘긴 파일을 오른쪽부터 살핀 뒤 차트 기본값을 봅니다."
  - "기본 설정의 `helm template`은 내 PC에서 YAML을 만들고 서버 검증은 생략합니다."
tags: [Helm, helm template, values.yaml, Deployment, 쿠버네티스]
needs: [pod-deployment-service]
next: [argo-cd-gitops, helm-crd-lifecycle, kustomize-vs-helm]
sources:
  - { t: "Helm 4, helm template의 기본 동작과 서버 검증 범위", u: "https://helm.sh/docs/helm/helm_template/" }
  - { t: "Helm 4, Values Files와 차트 기본값", u: "https://helm.sh/docs/chart_template_guide/values_files/" }
  - { t: "Helm 4, helm install에서 값 파일을 여러 개 지정할 때의 순서", u: "https://helm.sh/docs/helm/helm_install/" }
  - { t: "Helm 4.3.3 소스, 값 파일과 명령행 옵션을 합치는 순서", u: "https://github.com/helm/helm/blob/v4.3.3/pkg/cli/values/options.go#L43-L92" }
  - { t: "Helm 4, YAML에서 숫자와 문자열을 구별하는 법", u: "https://helm.sh/docs/chart_template_guide/yaml_techniques/" }
---

웹 서버를 새 버전으로 바꾸면서 파드도 두 개에서 세 개로 늘리려고 합니다. 운영용 설정 파일에서 이미지 이름 끝을 `blue`에서 `green`으로 바꾸고 파드 수를 3으로 고쳤습니다. 배포 전에 Helm이 만든 설정을 열어 보니 이미지는 `green`인데 파드 수는 여전히 2입니다.

## 파드 수가 2인 줄부터 찾습니다

Helm은 쿠버네티스 배포 설정을 만들 때 미리 써 둔 양식에 값을 채웁니다. 이 양식을 템플릿이라고 합니다. 템플릿과 기본값을 한데 묶어 둔 게 차트입니다.

템플릿에 값을 넣어 배포용 YAML을 만드는 일을 렌더링이라고 합니다. `helm template`을 쓰면 차트를 설치하지 않고도 렌더링 결과를 볼 수 있습니다.

아래에서 만들 예제의 결과부터 봅니다. 실행 위치는 내 PC에 띄울 Helm 컨테이너 안의 작업 폴더입니다. [Helm 4.3.3의 테스트 출력](https://github.com/helm/helm/blob/v4.3.3/pkg/cmd/testdata/output/template.txt) 형식에 예제 값을 넣었습니다.

```console
$ helm template demo ./web -f prod.yaml -f base.yaml
---
# Source: web/templates/deployment.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 2
...
          image: example.com/web:green
```

[`spec.replicas`는 Deployment가 유지할 파드 수](/posts/pod-deployment-service/)입니다. 클러스터에 보내기 전부터 이 자리에 2가 적혀 있습니다. **`# Source` 뒤에 적힌 경로**를 따라가면 이 줄을 만든 템플릿이 나옵니다.

## 템플릿에는 어떤 이름이 적혀 있을까

실습에는 [Helm 4.3.3](https://github.com/helm/helm/releases/tag/v4.3.3)이 들어 있는 [Docker 이미지](https://hub.docker.com/r/alpine/helm/tags)를 씁니다. 내 PC의 터미널에서 컨테이너를 띄우고 그 안에 Bash를 엽니다.

```bash
docker run --rm -it --entrypoint /bin/bash alpine/helm:4.3.3
```

웹 서버 이미지 주소는 예시용입니다. 렌더링할 때는 이 이미지를 내려받지 않습니다. 컨테이너 안의 Bash에서 빈 작업 폴더를 만들고 그 안에 [차트](https://helm.sh/docs/topics/charts/)를 준비합니다. `Chart.yaml`에 차트 이름과 버전을 적고 `values.yaml`에 기본값을 둡니다.

```bash
work=$(mktemp -d) && cd "$work" &&
mkdir -p web/templates &&
cat > web/Chart.yaml <<'YAML' &&
apiVersion: v2
name: web
version: 0.1.0
YAML
cat > web/values.yaml <<'YAML'
replicaCount: 1
image: example.com/web:blue
YAML
```

같은 컨테이너의 작업 폴더에서 앞서 `# Source`에 나온 파일을 만듭니다.

```bash
cat > web/templates/deployment.yaml <<'YAML'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: {{ .Values.replicaCount | toJson }}
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      containers:
        - name: web
          image: {{ .Values.image }}
YAML
```

Helm은 기본값과 사용자가 넘긴 값을 합쳐 `.Values`에 담습니다. 여기서 값을 찾을 때 쓰는 이름을 키라고 합니다. `replicas` 줄의 중괄호 안을 보면 **템플릿이 읽는 키는 `replicaCount`**입니다. 뒤의 `toJson`은 숫자와 문자열을 구별해 출력하려고 넣었습니다.

왼쪽의 `replicas`는 완성된 YAML에서 쿠버네티스가 읽을 이름입니다. 그래서 값 파일에 `replicas: 3`을 적어도 이 템플릿은 여전히 `replicaCount`에서 파드 수를 가져옵니다.

## 운영용 파일에서 왜 이미지만 반영됐을까

운영용 `prod.yaml`에는 파드 수와 이미지 이름을 함께 적습니다. 공통 설정인 `base.yaml`에는 파드 수만 적습니다. 컨테이너 안의 같은 작업 폴더에서 두 파일을 만듭니다.

```bash
cat > prod.yaml <<'YAML'
replicaCount: 3
image: example.com/web:green
YAML
cat > base.yaml <<'YAML'
replicaCount: 2
YAML
```

명령에서 `demo`는 배포에 붙일 이름이고, `./web`은 차트 경로입니다. `-f`는 추가로 읽을 값 파일을 지정합니다. 이 차트에는 Deployment가 하나뿐이라 `grep`으로 `replicas:`가 있는 줄만 골라도 됩니다.

컨테이너의 작업 폴더에서 파일을 하나씩 추가하며 파드 수를 봅니다. [Helm의 기본값 처리 규칙](https://helm.sh/docs/chart_template_guide/values_files/)과 [파일 순서](https://helm.sh/docs/helm/helm_install/)에 따른 출력 예시입니다.

```console
$ helm template demo ./web | grep replicas:
  replicas: 1
$ helm template demo ./web -f prod.yaml | grep replicas:
  replicas: 3
$ helm template demo ./web -f prod.yaml -f base.yaml | grep replicas:
  replicas: 2
```

운영용 파일만 넣었을 때는 3이 맞습니다. 공통 파일을 추가하자 2로 돌아갑니다.

배포 명령이 길어도 값의 출처는 거꾸로 찾을 수 있습니다. 먼저 명령행에서 `--set` 계열 옵션(`--set-string`, `--set-json`, `--set-file`, `--set-literal` 포함)으로 `replicaCount`를 직접 지정했는지 봅니다. [Helm 4.3.3 소스](https://github.com/helm/helm/blob/v4.3.3/pkg/cli/values/options.go#L43-L116)는 이 값들을 `-f` 파일 다음에 합칩니다. 위 명령에는 없으니 `-f`로 넘긴 파일을 오른쪽부터 살핍니다. 이 파일들에도 키가 없으면 `web/values.yaml`의 기본값을 씁니다.

```compare
title: "같은 명령에서 두 키를 따로 찾는 순서"
desc: "`-f prod.yaml -f base.yaml`만 지정한 경우입니다."
panels:
  - t: replicaCount
    tone: orange
    steps:
      - base.yaml | 2를 찾음
    note: "여기서 멈춥니다. prod.yaml의 3은 쓰지 않습니다."
  - t: image
    tone: green
    steps:
      - base.yaml | image가 없음
      - prod.yaml | example.com/web:green을 찾음
    note: "기본값인 blue까지 갈 필요가 없습니다."
```

Helm은 키마다 따로 값을 정합니다. 그래서 `green`을 보면 운영용 파일을 읽었다는 건 알 수 있어도 그 파일의 파드 수까지 썼는지는 알 수 없습니다.

## 숫자 3과 문자열 "3"은 어떻게 보일까

이번에는 공통 파일의 2를 명령행에서 3으로 바꿔 봅니다. `--set`은 여기서 3을 정수로 읽고, `--set-string`은 문자열로 읽습니다. 템플릿의 [`toJson`](https://helm.sh/docs/chart_template_guide/function_list/#tojson-musttojson)은 문자열에만 큰따옴표를 붙입니다.

컨테이너의 작업 폴더에서 두 명령을 실행합니다. [Helm이 명령행 값을 읽는 방식](https://github.com/helm/helm/blob/v4.3.3/pkg/strvals/parser.go#L526-L557)과 `toJson`의 출력 형식을 따른 예시입니다.

```console
$ helm template demo ./web --set-string replicaCount=3 -f base.yaml | grep replicas:
  replicas: "3"
$ helm template demo ./web --set replicaCount=3 -f base.yaml | grep replicas:
  replicas: 3
```

`-f base.yaml`을 뒤에 적어도 두 번 다 명령행의 값이 우선합니다. 쿠버네티스의 [`spec.replicas`에는 정수](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/api/apps/v1/types.go#L422-L427)가 들어가야 합니다. 첫 번째 출력의 `"3"`은 YAML 문법에 맞습니다. 하지만 문자열이므로 정수가 필요한 이 자리에는 쓸 수 없습니다.

> [!WARNING]
> 기본 설정의 [`helm template`](https://helm.sh/docs/helm/helm_template/)은 쿠버네티스 API 서버에 접속하지 않습니다. 위처럼 값의 형식이 틀려도 YAML이 나올 수 있습니다. 대상 클러스터가 해당 API를 지원하는지도 확인하지 않습니다.

## 운영용 파일을 뒤에 둡니다

`--set replicaCount=3`을 남겨 두면 나중에 운영용 파일에서 파드 수를 바꿔도 계속 3이 나옵니다. 다음부터는 `prod.yaml`만 고치면 되도록 공통 파일을 먼저 넘기고 운영용 파일을 뒤에 둡니다.

컨테이너의 작업 폴더에서 처음 명령의 `-f` 순서만 바꿔 다시 실행합니다. [Helm의 파일 우선순위](https://helm.sh/docs/helm/helm_install/)를 적용한 출력 예시입니다.

```console
$ helm template demo ./web -f base.yaml -f prod.yaml
---
# Source: web/templates/deployment.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 3
...
          image: example.com/web:green
```

이미지는 그대로 `green`입니다. 같은 Deployment의 `replicas`가 2에서 따옴표 없는 3으로 바뀌었습니다.
