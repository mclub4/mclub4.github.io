---
title: "같은 태그를 받았는데 왜 노드마다 이미지가 다를까"
description: "저장소에서 태그가 다른 이미지로 옮겨지면 노드마다 다른 코드가 뜰 수 있습니다. 파드의 다이제스트로 확인하고 고정합니다."
category: tools
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "이미지 태그는 저장소에서 다른 이미지로 옮겨 붙일 수 있는 이름입니다. 다이제스트는 이미지 매니페스트의 바이트로 계산한 해시값이라 같은 다이제스트는 늘 같은 내용을 가리킵니다."
  - "imagePullPolicy를 비워 두고 latest가 아닌 태그를 쓰면 IfNotPresent가 됩니다. 그 이미지를 이미 받아 둔 노드는 태그가 옮겨져도 예전 이미지를 계속 씁니다."
  - "파드의 imageID로 노드별 다이제스트를 비교합니다. image를 이름:태그@다이제스트로 적으면 이미지를 받을 때 다이제스트만 쓰고 태그는 읽는 용도로 남습니다."
tags: [이미지 태그, 다이제스트, imagePullPolicy, 쿠버네티스, containerd, OCI]
needs: [container-is-a-process]
next: [image-layers, argo-cd-gitops, cached-image-auth, image-provenance]
sources:
  - { t: "쿠버네티스 문서: 이미지 이름, 태그, 다이제스트와 imagePullPolicy", u: "https://kubernetes.io/docs/concepts/containers/images/" }
  - { t: "쿠버네티스 v1.38.0 소스: imagePullPolicy 기본값", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/apis/core/v1/defaults.go#L82-L93" }
  - { t: "OCI 이미지 명세 v1.1.1: 다이제스트", u: "https://github.com/opencontainers/image-spec/blob/v1.1.1/descriptor.md#digests" }
  - { t: "OCI 배포 명세 v1.1.1: 태그와 매니페스트", u: "https://github.com/opencontainers/distribution-spec/blob/v1.1.1/spec.md#definitions" }
  - { t: "containerd v2.4.4 소스: 컨테이너 상태의 이미지 다이제스트", u: "https://github.com/containerd/containerd/blob/v2.4.4/internal/cri/server/container_status.go#L40-L72" }
---

웹 서비스 `web`을 파드 두 개로 띄워 두었습니다. 두 파드 모두 `example.com/web:1.4` 이미지를 씁니다. 설정은 같은데 오류 로그는 한쪽 파드에서만 나옵니다.

## 파드가 실제로 받은 이미지를 봅니다

이미지 이름 끝의 `:1.4`를 태그라고 합니다. 이미지를 보관했다가 내려 주는 서버는 저장소(registry)입니다. 파드를 실행하는 서버는 노드라고 부릅니다.

같은 파드를 정해진 개수만큼 유지하는 쿠버네티스 자원이 Deployment입니다. 이 서비스의 Deployment는 아래와 같습니다. `imagePullPolicy`는 적지 않았습니다.

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 2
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
          image: example.com/web:1.4
```

클러스터에 kubectl로 접속하는 내 PC에서 두 파드의 노드와 요청한 이미지를 봅니다. kubectl의 `custom-columns` 형식을 따른 예시입니다.

```console
$ kubectl get pods -l app=web \
    -o custom-columns='NODE:.spec.nodeName,IMAGE:.spec.containers[0].image'
NODE     IMAGE
node-a   example.com/web:1.4
node-b   example.com/web:1.4
```

요청한 이미지는 같습니다. 이번에는 파드의 `status`에 적힌 `imageID`를 봅니다. 노드에서 파드를 실행하는 kubelet이 컨테이너 런타임에서 받아 적은 값입니다. containerd를 쓰는 노드라면 실제로 받은 이미지의 다이제스트가 `이름@sha256:...` 형식으로 들어 있습니다.

같은 PC의 같은 셸에서 실행합니다. 출력 틀이 길어서 변수 `ids`에 두 번 나눠 담습니다. 출력의 두 다이제스트는 쿠버네티스 공식 문서에 나온 예시 값을 빌려 썼습니다.

```console
$ ids='{range .items[*]}{.spec.nodeName}{"\n  "}'
$ ids+='{.status.containerStatuses[0].imageID}{"\n"}{end}'
$ kubectl get pods -l app=web -o jsonpath="$ids"
node-a
  example.com/web@sha256:45b23dee08af5e43a7fea6c4cf9c25ccf269ee113168c19722f87876677c5cb2
node-b
  example.com/web@sha256:1ff6c18fbef2045af6b9c16bf034cc421a29027b800e4f9b68ae9b1cb3e9ae07
```

`@` 뒤의 값이 다릅니다. 두 노드는 이름이 같은 서로 다른 이미지를 실행하고 있습니다.

## 태그는 옮겨 붙일 수 있는 이름입니다

이미지마다 매니페스트가 있습니다. 매니페스트는 이미지를 이루는 설정 파일과 레이어의 목록을 적은 JSON 문서입니다. 레이어는 [이미지 레이어 글](/posts/image-layers/)에서 다뤘습니다.

다이제스트는 이 매니페스트의 바이트로 계산한 해시값이고, 보통 SHA-256을 씁니다. 그때는 `sha256:` 뒤에 16진수 64자리가 붙습니다. 매니페스트에는 레이어마다 다이제스트가 적혀 있습니다. 그래서 레이어가 한 바이트만 달라져도 매니페스트의 다이제스트가 바뀝니다.

태그는 매니페스트를 가리키는 이름일 뿐입니다. 저장소가 덮어쓰기를 막지 않으면 같은 태그로 새 이미지를 다시 올릴 수 있습니다. 그 순간부터 태그는 새 매니페스트를 가리킵니다.

```seq
title: 같은 1.4를 두 번 올리면
actors: [빌드 서버, 저장소, node-a, node-b]
msgs:
  - { from: 빌드 서버, to: 저장소, t: 1.4 올림, d: "sha256:45b2…" }
  - { from: node-a, to: 저장소, t: 1.4 받기 }
  - { from: 저장소, to: node-a, t: "45b2…", dash: true }
  - { gap: 코드를 고쳐 같은 태그로 다시 빌드 }
  - { from: 빌드 서버, to: 저장소, t: 1.4 다시 올림, d: "sha256:1ff6…", tone: orange }
  - { note: 새 파드가 node-b에 배치됨, at: node-b }
  - { from: node-b, to: 저장소, t: 1.4 받기 }
  - { from: 저장소, to: node-b, t: "1ff6…", dash: true, tone: red }
  - { note: 이미 있으니 다시 받지 않음, at: node-a }
```

## IfNotPresent는 이미 받은 이미지를 씁니다

kubelet이 언제 저장소에서 이미지를 받을지는 `imagePullPolicy`가 정합니다. `IfNotPresent`는 노드에 그 이미지가 없을 때만 받습니다. `Always`는 컨테이너를 시작할 때마다 런타임에 받기를 맡깁니다. 런타임은 저장소에 물어 태그를 다이제스트로 바꾸고, 노드에 없는 레이어만 내려받습니다.

이 값을 비워 두면 쿠버네티스가 객체를 처음 만들 때 채웁니다. 공식 문서와 v1.38.0 소스의 규칙입니다.

| `image`에 적은 것 | 비워 둔 `imagePullPolicy`에 들어가는 값 |
| --- | --- |
| 태그 없음 (`example.com/web`) | `Always` |
| `:latest` 태그 | `Always` |
| latest가 아닌 태그 (`:1.4`) | `IfNotPresent` |
| 다이제스트만 (`@sha256:...`) | `IfNotPresent` |

이 값은 처음 만들 때 정해지므로 나중에 태그를 `:latest`로 바꿔도 `Always`가 되지 않습니다. 내 PC에서 Deployment에 저장된 값을 봅니다. 출력은 위 표의 규칙을 따른 예시입니다.

```console
$ kubectl get deployment web \
    -o jsonpath='{.spec.template.spec.containers[0].imagePullPolicy}{"\n"}'
IfNotPresent
```

node-a는 처음 올린 1.4가 있어 저장소에 다시 묻지 않습니다. node-b는 1.4가 없어서 새 파드가 배치될 때 다시 올린 1.4를 받았습니다.

`Always`로 바꿔도 문제는 남습니다. 새로 뜨는 컨테이너가 그 순간 태그가 가리키는 이미지를 받을 뿐입니다. 태그가 또 옮겨지면 그 뒤에 시작하는 컨테이너부터 다시 달라집니다.

## 다이제스트로 고정합니다

`image`에 다이제스트를 적으면 누가 태그를 옮겨도 모든 노드가 같은 매니페스트를 받습니다. `이름:태그@다이제스트`처럼 둘을 함께 적어도 됩니다. 공식 문서에 따르면 이때는 다이제스트만 써서 받습니다.

```compare
title: 무엇을 image에 적을까
panels:
  - t: 태그만
    tone: orange
    sub: "`example.com/web:1.4`"
    list:
      - 사람이 판을 바로 알아봅니다
      - 태그가 옮겨지면 노드마다 달라질 수 있습니다
  - t: 태그와 다이제스트
    tone: green
    sub: "`example.com/web:1.4@sha256:45b2…`"
    list:
      - 태그는 읽는 용도로만 남습니다
      - 64자리라 눈으로 견주기 어렵습니다
      - 새 판을 낼 때마다 다이제스트도 바꿔 적습니다
```

여기서는 오류가 없던 node-a의 다이제스트로 고정합니다. 태그를 잃은 이 이미지가 저장소에 남아 있어야 node-b도 받을 수 있습니다. 내 PC의 같은 셸에서 빈 작업 폴더를 만들고 지금 값을 저장해 둡니다.

```bash
work=$(mktemp -d) && cd "$work" &&
kubectl get deployment web \
  -o jsonpath='{.spec.template.spec.containers[0].image}' > image.before &&
cat image.before
```

마지막 줄에 `example.com/web:1.4`가 나오면 같은 셸에서 이미지를 바꿉니다. 아래 두 메시지는 kubectl 소스에 나온 문구입니다.

```console
$ digest=sha256:45b23dee08af5e43a7fea6c4cf9c25ccf269ee113168c19722f87876677c5cb2
$ kubectl set image deployment/web web="example.com/web:1.4@$digest"
deployment.apps/web image updated
$ kubectl rollout status deployment/web
...
deployment "web" successfully rolled out
```

`web=` 앞의 `web`은 컨테이너 이름입니다. 파드 템플릿이 바뀌었으니 Deployment가 파드를 새로 띄웁니다. Git으로 배포를 관리한다면 같은 값을 매니페스트에 적어 커밋합니다. 클러스터에서만 바꾸면 [Git의 설정과 달라집니다](/posts/argo-cd-gitops/).

같은 셸에서 앞의 `imageID` 명령을 다시 실행합니다. 처음 출력의 형식을 따른 예시입니다.

```console
$ kubectl get pods -l app=web -o jsonpath="$ids"
node-a
  example.com/web@sha256:45b23dee08af5e43a7fea6c4cf9c25ccf269ee113168c19722f87876677c5cb2
node-b
  example.com/web@sha256:45b23dee08af5e43a7fea6c4cf9c25ccf269ee113168c19722f87876677c5cb2
```

두 노드의 값이 같습니다. 되돌려야 한다면 같은 작업 폴더에서 `kubectl set image deployment/web web="$(cat image.before)"`를 실행합니다. 일이 끝나면 `cd ~ && rm -r "$work"`로 작업 폴더를 지웁니다.

> [!NOTE]
> 여러 CPU 아키텍처용 이미지를 한 이름으로 묶었다면 containerd는 `imageID`에 그 묶음 목록의 다이제스트를 적습니다. amd64 노드와 arm64 노드가 같은 값을 보여도 각자 자기 아키텍처의 이미지를 실행합니다.
