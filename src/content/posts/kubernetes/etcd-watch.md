---
title: "watch가 끊기면 컨트롤러는 어디서부터 다시 읽을까"
description: "파드 목록을 받은 뒤 watch를 끊고, 마지막 resourceVersion으로 다시 연결해 그사이의 변경을 확인합니다."
category: kubernetes
level: 3
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "기록이 남아 있으면 파드 목록의 `metadata.resourceVersion`으로 watch를 열어 그 시점 이후의 변경을 받습니다."
  - "초기 목록을 받은 뒤 연결이 끊기면 `client-go`의 informer는 마지막으로 반영한 버전으로 다시 연결을 시도합니다."
  - "버전이 너무 오래돼 `410 Gone`이 오면 현재 상태를 다시 읽지만 그사이의 변경 이력까지 복구할 수는 없습니다."
tags: [쿠버네티스, watch, resourceVersion, informer, BOOKMARK, etcd]
needs: [etcd-mvcc, reconcile-loop]
next: [lease-election, crd-operator, etcd-restore]
sources:
  - { t: "쿠버네티스 API 개념, 변경 감지와 watch 북마크", u: "https://kubernetes.io/docs/reference/using-api/api-concepts/#efficient-detection-of-changes" }
  - { t: "쿠버네티스 공식 블로그, 파드 교체 중 kubectl 출력", u: "https://kubernetes.io/blog/2022/05/27/maxunavailable-for-statefulset/" }
  - { t: "kubectl 공식 명령 참조, 네임스페이스와 파드 생성 및 레이블 변경", u: "https://kubernetes.io/docs/reference/generated/kubectl/kubectl-commands" }
  - { t: "쿠버네티스 v1.38.0, API 서버가 watch 오류를 이벤트로 보내는 코드", u: "https://raw.githubusercontent.com/kubernetes/kubernetes/v1.38.0/staging/src/k8s.io/apiserver/pkg/storage/cacher/cacher.go" }
  - { t: "쿠버네티스 v1.38.0, Reflector의 watch 재접속과 WatchList 처리", u: "https://raw.githubusercontent.com/kubernetes/kubernetes/v1.38.0/staging/src/k8s.io/client-go/tools/cache/reflector.go" }
---

쿠버네티스에서 웹 서버가 뜨기를 기다리며 파드 목록을 봅니다. 목록 아래에서 커서가 깜빡입니다. 명령은 한 번만 쳤는데 잠시 뒤 한 줄이 더 찍힙니다.

내 PC에서 `kubectl get pods`에 `--watch`를 붙입니다. 출력은 쿠버네티스 공식 블로그에서 `web-3`을 다시 띄우는 대목만 추렸습니다.

```console
$ kubectl get pods --watch
NAME    READY   STATUS    RESTARTS   AGE
...
web-3   0/1     ContainerCreating   0          2s
web-3   1/1     Running             0          2s
...
```

맨 오른쪽 `AGE`는 두 줄 다 `2s`입니다. 파드가 생긴 지 2초가 지났다는 뜻입니다. 그 짧은 사이에 컨테이너가 생성 중(`ContainerCreating`)에서 실행 중(`Running`)으로 바뀌었습니다. `kubectl`은 얼마나 자주 목록을 읽는 걸까요?

## 두 요청 사이에 파드가 생기면 어떨까

`kubectl`은 처음에 쿠버네티스 API 서버에서 목록을 한 번 읽습니다. 이어서 파드가 바뀔 때마다 알려 달라고 요청합니다. 이 두 번째 요청이 watch입니다.

API 서버는 HTTP 응답을 끝내지 않고 열어 둡니다. 파드가 바뀔 때마다 그 파드의 정보를 같은 응답에 이어서 보냅니다. 이런 알림 하나를 이벤트라고 합니다.

그런데 목록을 읽고 watch를 열기까지는 시간이 조금 걸립니다. 그사이에 새 파드가 생기면 이미 받은 목록에는 없습니다. watch를 연 뒤의 변경만 받으면 이 파드가 생긴 사실을 놓칩니다.

그래서 API 서버는 목록을 만들 때 **어느 시점까지의 변경을 반영했는지** 함께 알려 줍니다. 그 값이 목록의 `metadata.resourceVersion`입니다. [`kubectl`은 watch를 요청할 때 이 값을 API 서버에 그대로 보냅니다.](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/kubectl/pkg/cmd/get/get.go#L651-L693)

```seq
title: 목록을 만든 뒤에 생긴 파드의 기록이 남아 있다면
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

새 파드가 생긴 버전은 10596입니다. 목록의 버전인 10245 이후의 기록이 남아 있으면 이 파드도 알려 줍니다. 첫 이벤트가 파드 추가(`ADDED`)인 이유입니다.

## 목록에도 파드에도 버전이 있습니다

그림처럼 목록을 받은 뒤에 파드를 하나 만듭니다. 내 PC에 `kubectl`과 JSON에서 값을 뽑는 도구인 `jq`가 필요합니다. 실습용 클러스터에서 네임스페이스를 만들고 지울 수 있어야 합니다. 파드 생성과 조회, 변경 감시, 레이블 수정 권한도 필요합니다.

내 PC에서 Bash 터미널 A와 B를 엽니다. 양쪽에서 같은 실습용 클러스터에 접속하도록 설정했는지 확인합니다.

```bash
kubectl config current-context
```

네임스페이스는 클러스터 안에서 자원을 나누어 관리하는 단위입니다. 터미널 A에서 실습용 네임스페이스를 새로 만들고 이름을 찍습니다. 같은 이름이 이미 있거나 생성에 실패하면 `ns`가 빈 값이 됩니다. 출력에 `watch-lab`이 나오지 않으면 실습을 멈춥니다.

```bash
ns=$(kubectl create namespace watch-lab -o jsonpath='{.metadata.name}')
echo "$ns"
```

`kubectl get --raw`에 API 경로를 주면 서버의 응답을 그대로 받습니다. 터미널 A에서 파드 목록의 버전을 셸 변수 `rv`에 담습니다. 실습마다 값이 달라서 그림과 출력에는 쿠버네티스 API 문서의 버전을 썼습니다.

```console
$ pods=/api/v1/namespaces/${ns:?}/pods
$ rv=$(kubectl get --raw "$pods" | jq -er '.metadata.resourceVersion')
$ echo "$rv"
10245
```

파드마다 `metadata.resourceVersion`이 따로 있습니다. 이 값은 그 파드를 마지막으로 고친 시점을 가리킵니다. 목록 맨 끝의 파드가 가장 오래전에 바뀌었을 수도 있습니다. 그러니 처음 watch를 열 때는 목록의 값을 넘깁니다.

**빈 목록에도 목록 자체의 버전은 있습니다.** 터미널 B의 명령은 `watch-lab`이라는 이름을 직접 씁니다. 먼저 B에서 `kubectl get namespace watch-lab`을 실행해 `AGE`가 방금 만든 시간인지 확인합니다. 그다음 B에서 첫 파드를 만듭니다.

```bash
kubectl -n watch-lab run web --image=nginx:1.30.9 --restart=Never
```

파드를 구분하려고 붙이는 표식을 레이블이라고 합니다. 잠시 뒤에 `stage`라는 레이블을 붙여 파드가 바뀌는지 확인합니다.

watch 응답에는 이벤트마다 JSON 문서가 하나씩 옵니다. 이벤트 종류와 버전을 한 줄에 찍고 `stage` 값이 있으면 함께 보여 줍니다. 오류(`ERROR`)가 오면 코드와 메시지를 찍습니다. 터미널 A에서 다음 함수를 정의합니다.

```bash
watch_pods() {
  local query="watch=1&resourceVersion=${1:?}"
  kubectl get --raw "$pods?$query${2:-}" | jq --unbuffered -c '
    if .type == "ERROR" then [.type, .object.code, .object.message]
    else [.type, .object.metadata.resourceVersion,
          (.object.metadata.labels.stage // empty)]
    end'
}
```

터미널 A에서 목록의 버전으로 watch를 엽니다. API 문서의 첫 이벤트에서 두 항목을 뽑은 예입니다.

```console
$ watch_pods "$rv"
["ADDED","10596"]
...
```

watch를 열기 전에 만든 파드가 `ADDED`로 왔습니다. 파드 상태가 바뀌면 `MODIFIED`가 여러 줄 이어질 수 있습니다. 파드가 사라지면 `DELETED`가 옵니다.

## 연결이 끊기면 어떤 값을 넘길까

터미널 A에서 `Ctrl+C`로 watch를 끊습니다. **마지막으로 받은 파드 이벤트의 두 번째 값**을 봅니다. 위 예에서 `ADDED`만 받았다면 10596입니다. `MODIFIED`까지 받았다면 그 마지막 줄의 값을 씁니다.

터미널 A에서 다음 명령을 실행한 뒤 그 값을 따옴표 없이 붙여 넣고 Enter를 누릅니다. API 서버는 그 버전 **이후**의 변경을 보내므로 1을 더하지 않습니다.

```bash
read -r rv
```

watch가 끊긴 사이에 터미널 B에서 파드에 레이블을 붙입니다.

```bash
kubectl -n watch-lab label pod web stage=blue
```

터미널 A에서 같은 함수로 다시 연결합니다. API 문서의 `MODIFIED` 이벤트 형식과 버전에 실습용 레이블 값을 넣은 예입니다.

```console
$ watch_pods "$rv"
["MODIFIED","11020","blue"]
...
```

기록이 남아 있다면 `blue`가 찍힌 줄을 찾을 수 있습니다. 파드 상태가 바뀐 줄이 먼저 올 수도 있습니다. 글 처음의 `kubectl get pods --watch` 출력에는 레이블 열이 없어서 레이블만 바꾸면 같은 줄이 두 번 찍힌 것처럼 보입니다.

`kubectl get pods --watch`는 연결이 끊기면 자동으로 재접속하지 않습니다. 계속 파드를 지켜봐야 하는 컨트롤러는 어떻게 할까요?

Go로 만든 컨트롤러는 쿠버네티스 라이브러리 `client-go`의 informer를 쓸 수 있습니다. informer는 목록을 메모리에 두고 watch로 받은 변경을 반영합니다. 이렇게 컨트롤러 쪽에 보관한 사본을 로컬 캐시라고 합니다.

파드가 사라지면 informer는 캐시에서 그 파드를 뺀 뒤 컨트롤러에 알립니다. 컨트롤러는 목록을 다시 요청하지 않고도 남은 파드를 셀 수 있습니다.

informer 안에서 API 서버와 통신하는 부분이 `Reflector`입니다. 초기 목록을 다 받은 뒤 watch가 끝나면 보통 마지막으로 반영한 버전으로 다시 연결합니다.

## 파드가 한참 동안 그대로라면

`watch-lab`에는 아무 일도 없는데 다른 네임스페이스에서 파드가 계속 생겼다 사라집니다. 파드 변경만 기다리면 마지막으로 받은 버전은 여전히 11020입니다. 한참 뒤에 연결이 끊기면 그 버전부터 이어 볼 기록이 없을 수도 있습니다.

이럴 때 쓸 수 있는 이벤트가 `BOOKMARK`입니다. 터미널 A에서 `Ctrl+C`로 멈추고 앞과 같이 마지막 버전을 `rv`에 넣습니다. 같은 터미널에서 북마크도 요청합니다. API 문서의 `BOOKMARK`에서 두 항목을 뽑은 예입니다.

```console
$ watch_pods "$rv" '&allowWatchBookmarks=true'
["BOOKMARK","12746"]
...
```

API 서버가 12746까지 `watch-lab`의 파드에 생긴 변경을 모두 보냈다는 뜻입니다. `Reflector`는 다시 연결할 때 쓸 버전만 12746으로 바꿉니다. 캐시에 있는 파드 정보는 그대로 둡니다. `BOOKMARK`가 오는 간격은 정해져 있지 않습니다. 요청해도 한 번도 오지 않을 수 있습니다.

> [!NOTE]
> watch 한 번에 초기 목록까지 받는 방식을 WatchList라고 합니다. `client-go`에서 이 기능은 [1.35부터 기본으로 켜졌고, 1.38에서 GA가 되어 끌 수 없습니다](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/client-go/features/known_features.go#L179-L183). API 서버가 지원하지 않으면 예전처럼 목록을 따로 받습니다. 이미 있는 파드가 `ADDED`로 하나씩 옵니다. 초기 목록의 끝을 알리는 `BOOKMARK` 뒤부터가 실제 변경입니다.

## 410 Gone이 오면 목록을 다시 받습니다

API 서버는 저장소인 etcd에서 변경을 받아 파드의 현재 상태와 최근 이벤트를 메모리에 보관합니다. 이게 watch cache입니다.

이어 볼 기록이 캐시에서 밀려나면 [`too old resource version`](https://raw.githubusercontent.com/kubernetes/kubernetes/v1.38.0/staging/src/k8s.io/apiserver/pkg/storage/cacher/watch_cache_history.go) 오류가 날 수 있습니다. etcd도 [compaction으로 옛 기록을 정리합니다](/posts/etcd-mvcc/). 캐시와 etcd가 기록을 지우는 시점은 다를 수 있습니다.

오류가 watch 도중에 오면 `ERROR` 줄의 두 번째 값이 상태 코드입니다. [etcd에서 기록을 이미 지웠을 때의 오류 문구](https://raw.githubusercontent.com/kubernetes/kubernetes/v1.38.0/staging/src/k8s.io/apiserver/pkg/storage/etcd3/errors.go)를 앞의 함수로 출력한 예입니다.

```json
["ERROR",410,"The resourceVersion for the provided watch is too old."]
```

버전이 너무 오래돼 `410 Gone`이 오면 지금 상태를 다시 읽습니다.

실습에서 `410`이 오지 않아도 터미널 A에서 `Ctrl+C`로 멈추고 같은 절차를 따라 할 수 있습니다. A에서 목록을 새로 받고 그 버전으로 watch를 따로 엽니다. 출력은 API 문서 형식에 실습용 파드 이름과 레이블을 넣은 예입니다.

```console
$ list=$(kubectl get --raw "$pods")
$ jq -c '.items[] | [.metadata.name, .metadata.labels.stage]' <<<"$list"
["web","blue"]
$ rv=$(jq -er '.metadata.resourceVersion' <<<"$list")
$ watch_pods "$rv"
```

새 목록에도 `web`의 레이블 값이 `blue`로 나옵니다. 마지막 명령은 다음 변경을 기다립니다.

`Reflector`도 현재 상태로 캐시를 다시 채웁니다. WatchList를 쓸 수 있으면 같은 watch로 이후 변경까지 받습니다. 지원하지 않으면 실습처럼 목록을 따로 요청합니다.

터미널 A에서 `Ctrl+C`로 watch를 멈추고 접속 대상과 네임스페이스 이름을 확인합니다.

```bash
kubectl config current-context
echo "${ns:?}"
```

네임스페이스를 지우면 안에 있는 자원도 함께 지워집니다. 방금 만든 실습용 `watch-lab`이 맞을 때만 터미널 A에서 지웁니다.

```bash
kubectl delete namespace "${ns:?}"
```

실습에서는 연결이 끊긴 사이에 붙인 레이블이 새 목록에도 남았습니다. 그사이에 파드가 생겼다가 사라졌다면 결과가 다릅니다.

```compare
title: 연결이 끊긴 동안 파드가 생겼다가 사라졌다면
panels:
  - t: 기록이 남은 경우
    tone: green
    steps:
      - watch 재개 | 마지막 버전을 보냅니다
      - ADDED | 캐시에 파드를 넣습니다
      - DELETED | 캐시에서 파드를 뺍니다
  - t: 버전이 만료된 경우
    tone: orange
    steps:
      - 410 Gone | 이어서 보낼 기록이 부족합니다
      - 현재 상태 확인 | 그 파드는 목록에 없습니다
      - 변경 받기 | 새 목록 시점 이후부터 받습니다
```

어느 쪽이든 마지막에 로컬 캐시를 보면 그 파드가 없습니다. [컨트롤러가 원하는 파드 수와 지금 파드 수를 견줄 때](/posts/reconcile-loop/)는 지금 목록만 있어도 충분합니다.

> [!WARNING]
> 오늘 생긴 파드 수를 세려고 `ADDED`가 올 때마다 1씩 더하면 틀릴 수 있습니다. 연결이 끊긴 사이에 생겼다 사라진 파드는 새 목록에 흔적이 남지 않습니다.
