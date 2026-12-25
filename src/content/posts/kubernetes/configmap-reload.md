---
title: "ConfigMap을 고쳤는데 왜 서버는 옛 설정으로 답할까"
description: "같은 설정을 환경 변수와 볼륨, subPath로 전달하고 파드 안의 파일과 nginx 응답이 언제 달라지는지 확인합니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "ConfigMap을 고쳐도 실행 중인 컨테이너의 환경 변수와 `subPath`로 연결한 파일은 자동으로 바뀌지 않습니다."
  - "ConfigMap 볼륨을 폴더째 연결하면 시간이 지나 파일에 새 값이 반영됩니다."
  - "nginx는 파일이 바뀌어도 이전 설정으로 응답하므로, 파드 안에서 새 파일을 확인한 뒤 설정을 다시 읽게 합니다."
tags: [쿠버네티스, ConfigMap, subPath, 환경 변수, kubelet, nginx]
needs: [pod-unit]
next: [secret-mount, downward-fields]
sources:
  - { t: "쿠버네티스 v1.38, ConfigMap을 볼륨과 환경 변수로 쓸 때의 갱신 방식", u: "https://kubernetes.io/docs/concepts/configuration/configmap/#mounted-configmaps-are-updated-automatically" }
  - { t: "쿠버네티스 v1.38, 볼륨에서 subPath로 경로를 고르는 법", u: "https://kubernetes.io/docs/concepts/storage/volumes/#using-subpath" }
  - { t: "쿠버네티스 v1.38, ConfigMap 볼륨의 subPath 예외", u: "https://kubernetes.io/docs/reference/storage/volume-types/#configmap" }
  - { t: "쿠버네티스 v1.38.0 소스, AtomicWriter가 ..data 링크를 교체하는 과정", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/volume/util/atomic_writer.go" }
  - { t: "nginx 공식 문서, 설정을 다시 읽고 요청을 처리하는 과정", u: "https://nginx.org/en/docs/beginners_guide.html#control" }
---

웹 서버가 보내는 문구를 `blue`에서 `green`으로 바꾸려고 합니다. 쿠버네티스에 새 설정을 저장하고 다시 열어 보니 `green`이 맞습니다. 그런데 웹 페이지를 새로 고치면 여전히 `blue`가 나옵니다.

## 저장한 값과 서버의 답을 나란히 봅니다

쿠버네티스에서 설정에 이름을 붙여 보관하는 객체를 ConfigMap이라고 합니다. 여기서는 `colors`라는 ConfigMap의 `site` 항목에 웹 서버 nginx의 설정을 넣었습니다. `return 200` 뒤에 적은 글자가 응답 본문에 나옵니다.

먼저 ConfigMap만 고친 직후의 화면을 봅니다. 아래 실습에서 만들 파드 이름은 `web`입니다. 내 PC에서 첫 명령으로 `site`의 값을 꺼냅니다. 같은 PC에서 두 번째 명령을 내리면 `kubectl exec`가 파드 안에서 `curl`을 실행합니다. [kubectl의 출력 형식](https://kubernetes.io/docs/reference/kubectl/jsonpath/)과 [nginx의 return 문법](https://nginx.org/en/docs/http/ngx_http_rewrite_module.html#return)을 따른 예시입니다.

```console
$ kubectl -n cm-demo get configmap colors -o jsonpath='{.data.site}'
events {}
http { server { listen 80; return 200 "green\n"; } }
$ kubectl -n cm-demo exec web -- curl -fsS http://localhost/
blue
```

`localhost`로 요청을 보내면 [같은 파드 안의 서버](/posts/pod-unit/)가 받습니다. 웹 서버를 여러 파드에 띄워도 이 방법으로 한 파드의 설정과 응답을 짝지어 볼 수 있습니다.

## 같은 설정을 세 가지 방법으로 넘깁니다

실습에는 리눅스 노드에서 파드를 실행할 수 있는 [쿠버네티스 v1.38.0](https://kubernetes.io/releases/1.38/) 클러스터를 씁니다. 내 PC의 새 Bash에서 `kubectl config current-context`로 접속 대상을 확인합니다. 실습용 클러스터가 맞을 때만 진행합니다.

네임스페이스는 클러스터 안에서 자원 이름을 구분하는 공간입니다. 앞서 본 `-n cm-demo`는 이 공간을 지정하는 옵션입니다. 내 PC의 같은 Bash에서 실습용 네임스페이스를 만듭니다. 이미 있거나 만들 권한이 없으면 오류가 나므로 여기서 멈춥니다.

```bash
kubectl create namespace cm-demo
```

볼륨은 컨테이너 안의 경로에 연결해서 쓰는 저장 공간입니다. ConfigMap을 볼륨으로 쓸 때 경로를 따로 지정하지 않으면 항목 이름이 파일 이름이 됩니다. `subPath`를 쓰면 볼륨 안에서 파일 하나만 골라 연결할 수도 있습니다.

[nginx 이미지](https://github.com/nginx/docker-nginx/blob/0f97ccfcfb9b2c1947583e741d33ee2535953ffa/stable/debian/Dockerfile)에는 응답을 확인할 `curl`도 들어 있습니다. 같은 PC의 Bash에서 다음 설정으로 ConfigMap과 파드를 만들고 파드가 준비될 때까지 기다립니다. 괄호로 묶은 하위 셸은 만들기에 실패하면 기다리지 않고 끝납니다.

```bash
(
set -e
kubectl -n cm-demo create -f - <<'YAML'
apiVersion: v1
kind: ConfigMap
metadata:
  name: colors
data:
  site: |
    events {}
    http { server { listen 80; return 200 "blue\n"; } }
---
apiVersion: v1
kind: Pod
metadata:
  name: web
spec:
  containers:
    - name: nginx
      image: nginx:1.30.9
      command: ["nginx", "-c", "/config/site", "-g", "daemon off;"]
      env:
        - name: AT_START
          valueFrom:
            configMapKeyRef: {name: colors, key: site}
      volumeMounts:
        - name: settings
          mountPath: /config
          readOnly: true
        - name: settings
          mountPath: /tmp/fixed
          subPath: site
          readOnly: true
  volumes:
    - name: settings
      configMap: {name: colors}
YAML
kubectl -n cm-demo wait --for=condition=Ready pod/web --timeout=120s
)
```

`env`로 넘긴 환경 변수 `AT_START`와 두 파일에 같은 설정이 들어갑니다. 이 중 nginx가 읽는 곳은 **`-c`로 지정한 `/config/site`**입니다. 나머지 둘은 비교용입니다.

내 PC에서 맨 위의 `kubectl exec` 명령으로 `blue`가 나오는지 확인합니다. 같은 PC에서 `kubectl -n cm-demo edit configmap colors`를 실행합니다. 편집기에서 `data.site`의 `blue`만 `green`으로 바꾸고 저장한 뒤 닫습니다. 이제 같은 PC에서 맨 위의 두 명령으로 설정과 응답을 비교합니다.

## 기다리면 어느 파일이 바뀔까

파드가 뜬 노드에서 컨테이너를 관리하는 프로그램이 `kubelet`입니다. 기본 설정에서 `kubelet`은 쿠버네티스 API 서버의 변경 알림을 받아 설정 사본을 갱신합니다. 볼륨의 파일은 주기적으로 파드 상태를 점검할 때 바꿉니다. 알림이 오는 데 걸린 시간에 다음 점검까지 기다리는 시간이 더해질 수 있습니다. 점검 주기(`syncFrequency`)의 [기본값은 1분](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/apis/config/v1beta1/defaults.go#L76-L78)이므로 길면 1분 남짓 걸립니다.

내 PC에서 아래 첫 명령으로 `/config/site`를 확인합니다. 아직 `blue`라면 잠시 뒤에 다시 확인합니다. `green`이 보이면 같은 PC에서 나머지 명령으로 파일과 환경 변수, 응답을 비교합니다. 그사이 컨테이너는 재시작 없이 계속 실행 중입니다. 아래 출력은 [쿠버네티스의 갱신 규칙](https://kubernetes.io/docs/concepts/configuration/configmap/#mounted-configmaps-are-updated-automatically)과 [nginx의 동작](https://nginx.org/en/docs/beginners_guide.html#control)을 따른 예시입니다.

```console
$ kubectl -n cm-demo exec web -- cat /config/site
events {}
http { server { listen 80; return 200 "green\n"; } }
$ kubectl -n cm-demo exec web -- cat /tmp/fixed
events {}
http { server { listen 80; return 200 "blue\n"; } }
$ kubectl -n cm-demo exec web -- sh -c 'printf %s "$AT_START"'
events {}
http { server { listen 80; return 200 "blue\n"; } }
$ kubectl -n cm-demo exec web -- curl -fsS http://localhost/
blue
```

환경 변수 `AT_START`에는 컨테이너를 시작할 때 받은 값이 남습니다. 눈여겨볼 곳은 `cat`으로 연 두 파일입니다. **`/config/site`만 `green`으로 바뀌었습니다.**

리눅스에서 `kubelet`은 [ConfigMap 볼륨을 갱신할 때](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/volume/configmap/configmap.go#L241-L258) 새 폴더를 만들어 그 안에 설정을 저장합니다. `/config/site`는 다른 경로를 가리키는 심볼릭 링크입니다. 이 링크를 따라가면 중간에 `..data`라는 링크를 한 번 더 거칩니다.

```compare
title: 같은 컨테이너에서 볼륨 갱신 후 파일을 새로 열면
panels:
  - t: 폴더째 연결
    tone: green
    steps:
      - /config/site | ..data/site를 찾음
      - ..data | 새 폴더를 가리킴
      - 새 폴더의 site | green
  - t: subPath로 연결
    tone: orange
    steps:
      - /tmp/fixed | ..data를 거치지 않음
      - 처음 연결한 site | blue
```

새 파일을 다 쓰면 `kubelet`은 새 폴더를 가리키는 링크로 `..data`를 교체합니다. [리눅스에서 subPath를 쓰면](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/volume/util/subpath/subpath_linux.go#L203-L261) `kubelet`은 컨테이너를 시작할 때 링크를 끝까지 따라갑니다. `kubelet`은 그때 찾은 파일을 `/tmp/fixed`에 직접 연결합니다. 나중에 링크가 바뀌어도 `/tmp/fixed`에서는 처음 연결한 파일을 읽습니다.

환경 변수나 `subPath` 파일에서 설정을 가져오는 앱이라면 새 설정으로 파드를 교체합니다. 이 예에서는 폴더째 연결한 경로에 이미 `green`이 보이니 파드를 그대로 둡니다.

## 파일이 바뀌면 nginx에 다시 읽으라고 알립니다

`cat`은 실행할 때마다 파일을 새로 엽니다. 앱이 [전에 열어 둔 파일](/posts/readonly-overwritten/)을 처음부터 다시 읽어도 링크를 새로 따라가지는 않습니다.

nginx는 요청이 올 때마다 설정 파일을 열지 않습니다. 시작할 때 읽어 둔 설정으로 요청을 처리합니다. 그래서 `cat`으로는 `green`이 보이는데 바로 뒤에 보낸 요청에는 `blue`라고 답했습니다.

여기서 순서가 중요합니다. ConfigMap을 저장하자마자 nginx가 파일을 다시 열면 아직 `blue`가 남아 있을 수 있습니다. 그래서 먼저 파드 안의 파일에서 `green`을 확인했습니다.

내 PC에서 파드 안의 nginx로 새 설정을 검사합니다. 아래는 nginx 1.30.9의 [문법 검사 메시지](https://github.com/nginx/nginx/blob/release-1.30.9/src/core/ngx_cycle.c#L290-L293)와 [검사 완료 메시지](https://github.com/nginx/nginx/blob/release-1.30.9/src/core/nginx.c#L303-L307)에 예시 경로를 넣은 결과입니다.

```console
$ kubectl -n cm-demo exec web -- nginx -c /config/site -t
nginx: the configuration file /config/site syntax is ok
nginx: configuration file /config/site test is successful
```

검사를 통과하면 같은 PC에서 [`-s reload`](https://nginx.org/en/docs/switches.html)로 실행 중인 nginx에 설정을 다시 읽으라고 요청합니다.

```bash
kubectl -n cm-demo exec web -- nginx -c /config/site -s reload
```

이 명령은 파드 하나에만 적용됩니다. 파드가 여럿이면 파드마다 같은 명령을 보내야 하고, 나중에 새로 뜨는 파드는 처음부터 새 설정을 읽습니다.

nginx가 새 설정을 적용하면 새로 띄운 프로세스가 요청을 받습니다. 내 PC에서 처음과 같은 명령으로 같은 파드에 다시 요청합니다. nginx 공식 문서의 설정 갱신 동작과 `return` 문법을 따른 응답 예시입니다.

```console
$ kubectl -n cm-demo exec web -- curl -fsS http://localhost/
green
```

실습이 끝나면 내 PC에서 `kubectl delete namespace cm-demo`로 실습 자원을 지웁니다.
