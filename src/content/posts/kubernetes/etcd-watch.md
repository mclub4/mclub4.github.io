---
title: "watch가 끊기면 컨트롤러는 어디서부터 다시 읽을까"
description: "파드 목록을 받은 직후에 생긴 변경도 놓치지 않는 이유를 watch 응답의 resourceVersion으로 짚어 봅니다."
category: kubernetes
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "파드 목록의 `metadata.resourceVersion`을 watch에 넘기면 목록을 만든 시점 이후의 변경을 받습니다."
  - "컨트롤러의 informer는 연결이 끊기면 마지막으로 받은 버전으로 watch를 다시 엽니다."
  - "`410 Gone`이 오면 목록을 새로 받아 지금 상태를 확인하지만, 그사이의 변경 이력까지 복구할 수는 없습니다."
tags: [쿠버네티스, watch, resourceVersion, informer, BOOKMARK, etcd]
needs: [etcd-mvcc, reconcile-loop]
next: [lease-election]
sources:
  - { t: "쿠버네티스 API 개념, 변경 감지와 watch 북마크", u: "https://kubernetes.io/docs/reference/using-api/api-concepts/#efficient-detection-of-changes" }
  - { t: "쿠버네티스 공식 블로그, 파드 교체 중 kubectl 출력", u: "https://kubernetes.io/blog/2022/05/27/maxunavailable-for-statefulset/" }
  - { t: "kubectl이 목록의 버전으로 watch를 시작하는 코드", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/kubectl/pkg/cmd/get/get.go#L606-L670" }
  - { t: "쿠버네티스 공식 블로그, 컨트롤러의 캐시와 informer", u: "https://kubernetes.io/blog/2026/07/29/controller-runtime-cache-explained/" }
  - { t: "API 서버가 watch에 필요한 기록이 남았는지 확인하는 코드", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/apiserver/pkg/storage/cacher/watch_cache_history.go#L242-L282" }
---

웹 서버가 뜨기를 기다리며 `kubectl get pods --watch`를 실행합니다. 파드 목록이 나오고 커서가 그 아래에서 깜빡입니다. 잠시 뒤 한 줄이 더 찍힙니다. 명령은 한 번만 쳤는데도 말입니다.

```console
$ kubectl get pods --watch
NAME    READY   STATUS    RESTARTS   AGE
...
web-3   0/1     ContainerCreating   0          2s
web-3   1/1     Running             0          2s
...
```

쿠버네티스 공식 블로그에서 `web-3`을 띄우는 대목입니다. 맨 오른쪽 `AGE`는 두 줄 다 `2s`입니다. 그 짧은 사이에 `STATUS`가 컨테이너 생성 중(`ContainerCreating`)에서 실행 중(`Running`)으로 바뀌었습니다. `kubectl`은 얼마나 자주 목록을 읽는 걸까요?

## 두 요청 사이에 파드가 생기면 어떨까

`kubectl`은 처음에 쿠버네티스 API 서버에서 목록을 한 번 읽습니다. 이어서 파드가 바뀔 때마다 알려 달라고 요청합니다. 이 두 번째 요청이 watch입니다.

API 서버는 HTTP 응답을 끝내지 않고 열어 둡니다. 파드가 바뀔 때마다 그 파드의 정보를 같은 응답에 이어서 보냅니다. 이런 알림 하나를 이벤트라고 합니다.

그런데 목록을 읽고 watch를 열기까지는 시간이 조금 걸립니다. 그사이에 새 파드가 생기면 이미 받은 목록에는 없습니다. watch를 연 순간부터 지켜보면 이 파드는 놓치겠죠.

그래서 API 서버는 목록을 만들 때 **어느 시점까지의 변경을 반영했는지** 함께 알려 줍니다. 그 값이 목록의 `metadata.resourceVersion`입니다. `kubectl`은 watch를 요청할 때 이 값을 그대로 돌려줍니다.

```seq
title: 목록을 만든 뒤에 파드가 하나 더 생겼습니다
actors: [kubectl, API 서버]
msgs:
  - { from: kubectl, to: API 서버, t: 파드 목록 요청 }
  - { from: API 서버, to: kubectl, t: 목록과 버전 10245, dash: true }
  - { note: 파드 추가, at: API 서버, tone: orange }
  - { from: kubectl, to: API 서버, t: 10245 이후부터 watch, tone: blue }
  - { from: API 서버, to: kubectl, t: ADDED 10596, tone: green }
  - { gap: 같은 응답이 계속 열려 있음 }
  - { from: API 서버, to: kubectl, t: MODIFIED 11020, tone: green }
```

목록의 버전은 10245이고 새 파드가 생긴 버전은 10596입니다. watch를 열 때 이미 있던 파드라도 목록을 만든 뒤에 생겼다면 알려 줍니다. 그림에서 첫 이벤트가 파드 추가(`ADDED`)인 이유입니다.

## 목록에도 파드에도 버전이 있습니다

그림에 쓴 숫자와 아래 응답은 쿠버네티스 API 문서에 나온 예입니다. 문서에서는 `test` 네임스페이스의 파드만 조회합니다. 네임스페이스는 한 클러스터 안에서 자원을 나누어 관리하는 단위입니다.

`kubectl get --raw`에 API 경로를 주면 서버가 보낸 응답을 그대로 받습니다. JSON에서 원하는 값만 뽑는 도구가 `jq`입니다. 먼저 목록의 버전을 셸 변수 `rv`에 담습니다.

```console
$ pods=/api/v1/namespaces/test/pods
$ rv=$(kubectl get --raw "$pods" | jq -r '.metadata.resourceVersion')
$ echo "$rv"
10245
```

목록 안의 파드마다 `metadata.resourceVersion`이 따로 있습니다. 이 값은 그 파드를 마지막으로 고친 시점을 가리킵니다. 목록 맨 끝에 있는 파드가 가장 오래전에 바뀐 파드일 수도 있습니다. 그러니 watch에는 파드의 값이 아니라 목록의 값을 넘깁니다.

파드가 하나도 없을 때를 생각하면 어느 쪽을 써야 할지 분명해집니다. **빈 목록에도 목록 자체의 버전은 있습니다.** 그 버전으로 watch를 열면 첫 파드가 생길 때부터 알림을 받습니다.

같은 경로에 `watch=1`과 방금 받은 버전을 붙입니다. watch 응답에는 이벤트마다 JSON 문서가 하나씩 옵니다. 여기서 이벤트 종류(`type`)와 파드 버전(`object.metadata.resourceVersion`)만 뽑습니다.

```console
$ query="watch=1&resourceVersion=$rv"
$ kubectl get --raw "$pods?$query" | jq -c '[.type, .object.metadata.resourceVersion]'
["ADDED","10596"]
["MODIFIED","11020"]
...
```

`ADDED`에 이어 파드 정보가 바뀌었다는 `MODIFIED`가 왔습니다. 파드가 사라지면 `DELETED`가 옵니다.

파드를 구분하려고 붙이는 표식을 레이블이라고 합니다. 레이블만 바꿔도 `MODIFIED`가 오는데, 맨 위 표에는 레이블을 보여 주는 열이 없습니다. 그래서 같은 줄이 두 번 찍힌 것처럼 보일 때도 있습니다.

## 연결이 끊기면 어떤 값을 넘길까

위에서 `ADDED`만 받고 연결이 끊겼다고 해 봅니다. 끊긴 사이에 둘째 줄의 변경이 일어납니다. 이때 다시 watch를 열려면 `resourceVersion=10596`을 보냅니다. API 서버는 그 버전 **이후**의 변경을 보내므로 1을 더하지 않습니다. 기록이 남아 있다면 `MODIFIED`와 11020을 이어서 받습니다.

`kubectl get pods --watch`는 연결이 끊기면 자동으로 재접속하지 않습니다. 계속 파드를 지켜봐야 하는 컨트롤러는 어떻게 할까요?

Go로 만든 컨트롤러는 쿠버네티스 라이브러리 `client-go`의 informer를 쓸 수 있습니다. informer는 목록을 메모리에 두고 watch로 받은 변경을 반영합니다. 이렇게 컨트롤러 쪽에 보관한 사본을 로컬 캐시라고 합니다.

파드가 하나 사라지면 informer는 먼저 캐시에서 그 파드를 뺍니다. 그런 다음 컨트롤러에 알립니다. 컨트롤러는 API 서버에 목록을 다시 요청하지 않고도 남은 파드를 셀 수 있습니다.

informer 안에서 API 서버와 통신하는 부분이 `Reflector`입니다. 연결이 끊기면 `Reflector`가 마지막으로 받은 버전으로 watch를 다시 엽니다.

## 파드가 한참 동안 그대로라면

`test`에는 아무 일도 없는데 다른 네임스페이스에서 파드가 계속 생겼다 사라집니다. 우리 쪽에는 새 이벤트가 오지 않으니 마지막으로 받은 버전은 여전히 11020입니다. 한참 뒤에 연결이 끊기면 11020부터 이어 볼 기록이 남아 있을까요?

이럴 때 쓸 수 있는 이벤트가 `BOOKMARK`입니다. 앞의 명령을 `Ctrl+C`로 멈춥니다. 처음 쓴 요청에 `allowWatchBookmarks=true`를 붙이고 응답에서 `BOOKMARK`만 골라 봅니다.

```console
$ url="$pods?$query&allowWatchBookmarks=true"
$ kubectl get --raw "$url" | jq 'select(.type=="BOOKMARK")'
{
  "type": "BOOKMARK",
  "object": {
    "kind": "Pod",
    "apiVersion": "v1",
    "metadata": {
      "resourceVersion": "12746"
    },
    "spec": {
      "containers": null
    },
    "status": {}
  }
}
```

파드 이름도 상태도 없습니다. API 서버가 12746까지 `test`의 파드에 생긴 변경을 모두 보냈다는 뜻입니다. `Reflector`는 다시 연결할 때 쓸 버전만 12746으로 바꿉니다. 캐시에 있는 파드 정보는 그대로 둡니다. `BOOKMARK`가 오는 간격은 정해져 있지 않습니다. 요청해도 한 번도 오지 않을 수 있습니다.

> [!NOTE]
> 처음 목록을 받을 때도 `BOOKMARK`를 볼 수 있습니다. [쿠버네티스 1.35부터](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/client-go/features/known_features.go#L179-L183) `client-go`의 informer는 기본으로 watch 한 번에 목록까지 요청합니다. 이때는 이미 있는 파드가 `ADDED`로 하나씩 옵니다. 초기 목록이 끝났다는 `BOOKMARK` 뒤부터가 실제 변경입니다.

## 410 Gone이 오면 목록을 다시 받습니다

API 서버에도 캐시가 있습니다. 저장소인 etcd에서 변경을 받아 파드의 현재 상태와 최근 이벤트를 메모리에 보관합니다. 이게 watch cache입니다. 여러 컨트롤러가 같은 파드를 지켜보면 API 서버는 [한 번 받은 변경을 여러 곳에 보냅니다](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/apiserver/pkg/storage/cacher/cacher.go#L1257-L1298).

다시 연결할 때 필요한 이벤트가 이미 캐시에서 밀려났다면 `410 Gone`이 올 수 있습니다. 이때 볼 수 있는 오류 문구가 `too old resource version`입니다. etcd도 [compaction으로 옛 기록을 정리합니다](/posts/etcd-mvcc/). [etcd에서 이미 지운 기록을 요청해도](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/apiserver/pkg/storage/etcd3/errors.go#L31-L36) 버전이 너무 오래됐다는 오류가 납니다. 캐시와 etcd가 기록을 지우는 시점은 다를 수 있습니다.

`410 Gone`을 받으면 목록을 새로 받아 로컬 캐시를 교체합니다. 그리고 새 목록의 버전으로 watch를 엽니다. 앞의 예에서는 `rv=$(...)` 줄부터 다시 실행합니다. `query`도 다시 만들어야 새 버전이 들어갑니다.

그런데 이렇게 목록을 다시 받으면 끊긴 사이에 생긴 일을 어디까지 알 수 있을까요?

```compare
title: 연결이 끊긴 동안 파드가 생겼다가 사라졌다면
panels:
  - t: 기록이 남은 경우
    tone: green
    steps:
      - watch 재개 | 마지막 버전을 보냅니다
      - ADDED | 캐시에 파드를 넣습니다
      - DELETED | 캐시에서 파드를 뺍니다
  - t: 기록이 사라진 경우
    tone: orange
    steps:
      - 410 Gone | 이어서 보낼 기록이 부족합니다
      - 목록 다시 읽기 | 그 파드는 목록에 없습니다
      - watch 재개 | 새 목록의 버전을 보냅니다
```

어느 쪽이든 마지막에 로컬 캐시를 보면 그 파드가 없습니다. [컨트롤러가 원하는 파드 수와 지금 파드 수를 견줄 때](/posts/reconcile-loop/)는 지금 목록만 있어도 충분합니다.

> [!WARNING]
> 오늘 생긴 파드 수를 세려고 `ADDED`가 올 때마다 1씩 더하면 틀릴 수 있습니다. 연결이 끊긴 사이에 생겼다 사라진 파드는 새 목록에 흔적이 남지 않습니다.
