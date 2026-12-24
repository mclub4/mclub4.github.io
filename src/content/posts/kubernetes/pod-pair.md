---
title: "컨테이너 두 개를 언제 한 파드에 넣을까"
description: "웹으로 받은 파일이 옆 컨테이너에서 보이지 않는 이유를 찾고, 웹 서버를 늘릴 때 점검 프로그램도 함께 늘릴지 따져 봅니다."
category: kubernetes
level: 1
date: 2026-12-25
checked: 2026-12-24
tldr:
  - "웹 서버마다 원본 파일을 점검할 프로그램이 하나씩 필요하다면 둘을 한 파드에 넣습니다."
  - "한 파드에서 네트워크는 기본으로 공유하지만, 한쪽이 쓴 파일을 다른 쪽이 직접 읽으려면 같은 볼륨을 양쪽에 붙입니다."
  - "같은 설정으로 파드를 늘리면 두 컨테이너가 함께 늘어나므로, 한쪽만 늘려야 한다면 파드를 나눕니다."
tags: [쿠버네티스, 파드, 컨테이너, emptyDir, volumeMounts, localhost]
needs: [pod-unit]
next: [init-order, downward-fields]
sources:
  - { t: "쿠버네티스 v1.38, 파드의 네트워크와 복제", u: "https://kubernetes.io/docs/concepts/workloads/pods/" }
  - { t: "쿠버네티스 v1.38, 컨테이너의 파일 시스템과 볼륨", u: "https://kubernetes.io/docs/concepts/storage/volumes/" }
  - { t: "쿠버네티스 공식 실습, 한 파드에서 볼륨 공유하기", u: "https://kubernetes.io/docs/tasks/access-application-cluster/communicate-containers-same-pod-shared-volume/" }
  - { t: "Docker, 다른 컨테이너의 네트워크 함께 쓰기", u: "https://docs.docker.com/engine/network/#container-networks" }
  - { t: "Docker, docker run의 작업 폴더와 볼륨 설정", u: "https://docs.docker.com/reference/cli/docker/container/run/" }
---

웹 서버가 시작할 때 자기 이름을 `name.txt`에 씁니다. 옆에서 도는 점검 프로그램은 웹으로 받은 이름과 원본 파일에 적힌 이름을 대조합니다. 웹 서버는 `web-01`이라고 답합니다. 그런데 점검 프로그램이 원본을 열려고 하자 파일이 없다고 나옵니다.

## 같은 파일을 두 가지 방법으로 읽습니다

Docker로 컨테이너 두 개를 띄웁니다. 둘 다 [파이썬 이미지](https://hub.docker.com/_/python)를 씁니다.

`-v /site`로 새 저장 공간(볼륨)을 만들어 컨테이너의 `/site`에 붙입니다. `-w /site`는 그 폴더에서 프로그램을 시작하라는 뜻입니다. Docker를 켠 리눅스 PC의 새 Bash 창에서 빈 작업 폴더를 만들고 웹 서버를 띄웁니다.

```bash
work=$(mktemp -d) || exit 1
cd "$work" || exit 1
image=python:3.15.3-slim
web=$(docker run --rm -d --hostname web-01 -v /site -w /site "$image" python -c '
from http.server import HTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from socket import gethostname

Path("name.txt").write_text(gethostname())
HTTPServer(("", 8000), SimpleHTTPRequestHandler).serve_forever()
') || exit 1
```

`web`에는 웹 서버 컨테이너의 식별자가 들어갑니다. 파일에 쓸 이름은 `--hostname`으로 정한 `web-01`입니다. `/name.txt`를 요청하면 [웹 서버가 작업 폴더에서 파일을 읽어](https://docs.python.org/3.15/library/http.server.html#http.server.SimpleHTTPRequestHandler) 보내 줍니다.

점검 프로그램은 `localhost`의 8000번 포트로 요청을 보낸 뒤 파일을 직접 엽니다. 같은 PC의 작업 폴더에서 점검 코드와 실행 명령을 준비합니다.

```bash
cat > check.py <<'PY'
from http.client import HTTPConnection
from pathlib import Path

try:
    conn = HTTPConnection("localhost", 8000)
    conn.request("GET", "/name.txt")
    print("웹", conn.getresponse().read().decode())
except ConnectionRefusedError:
    print("웹 연결 거부")

try:
    print("파일", Path("/site/name.txt").read_text())
except FileNotFoundError:
    print("파일 없음")
PY
pair_check() {
  docker run --rm -i "$@" "$image" python - < check.py
}
```

`pair_check`는 뒤에 적은 옵션(`"$@"`)으로 점검 컨테이너를 새로 띄웁니다.

같은 Bash에서 옵션 없이 한 번, 네트워크만 공유해서 한 번 점검합니다. Docker의 [네트워크 설정](https://docs.docker.com/engine/network/#container-networks)과 파이썬의 [웹 요청](https://docs.python.org/3.15/library/http.client.html), [파일 읽기](https://docs.python.org/3.15/library/pathlib.html#pathlib.Path.read_text) 동작을 따른 예시 출력입니다.

```console
$ pair_check
웹 연결 거부
파일 없음
$ pair_check --network "container:$web"
웹 web-01
파일 없음
```

처음에는 점검 컨테이너 안에 웹 서버가 없어 연결이 거부됩니다. 두 번째에는 웹 요청이 성공합니다. 이때 **파일을 연 쪽은 웹 서버입니다.** 점검 컨테이너에는 여전히 `/site/name.txt`가 없습니다.

## 볼륨만 함께 쓰면 어떻게 될까

`--volumes-from`으로 웹 서버의 볼륨을 붙이면 원본을 읽을 수 있습니다. `:ro`는 읽기만 허용합니다. 같은 Bash에서 볼륨만 붙인 뒤 네트워크 옵션까지 더해 봅니다. [Docker의 볼륨 공유 규칙](https://docs.docker.com/reference/cli/docker/container/run/)을 따른 예시 출력입니다.

```console
$ pair_check --volumes-from "$web:ro"
웹 연결 거부
파일 web-01
$ pair_check --network "container:$web" --volumes-from "$web:ro"
웹 web-01
파일 web-01
```

마지막에야 두 줄에 같은 이름이 나옵니다. 같은 Bash에서 `docker stop "$web"`으로 웹 서버를 멈춥니다. `--rm` 덕분에 [이름 없이 만든 볼륨도 지워집니다](https://docs.docker.com/engine/storage/volumes/#remove-anonymous-volumes).

## 파드에서는 볼륨 이름을 맞춥니다

[같은 파드에서는 네트워크를 함께 씁니다](/posts/pod-unit/). 위 웹 서버에는 `localhost`로 접속할 수 있습니다. 이 예에서는 TCP를 씁니다. 두 프로그램이 먼저 연결을 맺고 데이터를 주고받는 방식입니다.

8000번 포트로 연결을 받는 쪽은 웹 서버뿐입니다. 점검 프로그램도 같은 IP 주소의 같은 포트로 TCP 연결을 받으려 하면 [포트 공유 설정이 없는 한 충돌합니다](https://man7.org/linux/man-pages/man7/socket.7.html).

최상위 폴더 `/`에서 시작하는 [루트 파일 시스템](/posts/container-is-a-process/)은 컨테이너마다 따로 있습니다. 볼륨을 컨테이너의 특정 폴더에 연결하는 일을 마운트라고 합니다.

```map
title: 한 파드에서 점검 프로그램이 이름을 읽는 두 경로
size: [10, 5]
nodes:
  - { id: check, x: 0, y: 0, w: 3, h: 1.7, t: 점검 프로그램, d: /input/name.txt, tone: blue }
  - { id: web, x: 7, y: 0, w: 3, h: 1.7, t: 웹 서버, d: /site/name.txt, tone: ink }
  - { id: vol, x: 0, y: 3.3, w: 10, h: 1.7, t: "볼륨 page (emptyDir)", d: name.txt, tone: green }
edges:
  - { from: check, to: web, t: "localhost:8000", tone: blue }
  - { from: check, to: vol, t: 원본 읽기, tone: blue }
  - { from: web, to: vol, t: 쓰기와 읽기 }
```

`spec.volumes`에 빈 폴더로 시작하는 볼륨(`emptyDir`)을 하나 둡니다. `spec.containers`에 두 컨테이너를 적고 양쪽의 `volumeMounts`에 같은 이름 `page`를 씁니다.

아래는 [쿠버네티스 v1.38.0](https://kubernetes.io/releases/1.38/)의 [공유 볼륨 실습](https://kubernetes.io/docs/tasks/access-application-cluster/communicate-containers-same-pod-shared-volume/)을 응용한 설정입니다. 내 PC의 같은 작업 폴더에 새 파일 `pair.yaml`로 저장합니다.

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: web-01
spec:
  volumes:
    - name: page
      emptyDir: {}
  containers:
    - name: web
      image: python:3.15.3-slim
      volumeMounts:
        - name: page
          mountPath: /site
      workingDir: /site
      command: ["python", "-c"]
      args:
        - |
          from http.server import HTTPServer, SimpleHTTPRequestHandler
          from pathlib import Path
          from socket import gethostname
          Path("name.txt").write_text(gethostname())
          HTTPServer(("", 8000), SimpleHTTPRequestHandler).serve_forever()
    - name: check
      image: python:3.15.3-slim
      volumeMounts:
        - name: page
          mountPath: /input
          readOnly: true
      command: ["python", "-u", "-c"]
      args:
        - |
          from http.client import HTTPConnection
          from pathlib import Path
          from time import sleep
          while True:
              conn = HTTPConnection("localhost", 8000)
              try:
                  conn.request("GET", "/name.txt")
                  page = conn.getresponse().read().decode()
                  print(page == Path("/input/name.txt").read_text())
              except OSError as error:
                  print(error)
              finally:
                  conn.close()
              sleep(10)
```

`mountPath`는 각 컨테이너에서 볼륨이 보이는 경로입니다. 웹 서버가 `/site/name.txt`에 쓰면 점검 프로그램은 `/input/name.txt`에서 읽습니다. 두 경로가 달라도 **원본은 하나**입니다.

## 두 이름이 같은지 확인합니다

리눅스 컨테이너를 실행할 수 있는 실습용 클러스터와 `kubectl`이 필요합니다. 내 PC에서 `kubectl config current-context`로 접속 대상을 확인합니다. 실습용이 맞을 때만 같은 작업 폴더에서 설정을 검사하고 파드를 만듭니다.

```bash
kubectl create --dry-run=server -f pair.yaml || exit 1
kubectl create -f pair.yaml || exit 1
kubectl wait --for=condition=Ready pod/web-01 --timeout=120s || exit 1
```

`Ready`는 파드가 준비됐다는 뜻입니다. [`kubectl wait`는 기본으로 30초만 기다리므로](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_wait/) 처음 이미지를 받는 시간까지 생각해 `--timeout=120s`를 붙였습니다. 두 이름이 같은지는 같은 PC에서 `check`의 마지막 출력 한 줄로 확인합니다. 아래는 두 이름이 같을 때를 [`kubectl logs` 형식](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_logs/)에 맞춰 쓴 예시입니다.

```console
$ kubectl logs web-01 -c check --tail=1
True
```

`check`가 먼저 뜨면 첫 요청은 거부될 수 있습니다. `check`는 10초 뒤에 다시 점검합니다. 연결 오류가 보이면 그때 같은 PC에서 위 명령을 다시 실행합니다.

파드 안에서 컨테이너만 다시 떠도 `emptyDir`의 파일은 남습니다. 같은 PC의 작업 폴더에서 방금 만든 파드를 `kubectl delete -f pair.yaml`로 지우면 파일도 사라집니다.

> [!NOTE]
> 리눅스에서 실행 중인 파드에 앱 컨테이너를 추가하거나 빼려면 [Dynamic Containers](https://kubernetes.io/docs/concepts/workloads/pods/dynamic-containers/)가 필요합니다. v1.38에서 도입한 알파 기능으로 기본 설정에서는 꺼져 있습니다.

## 웹 서버를 늘리면 점검 프로그램도 더 필요할까

[파드 수를 관리하는 Deployment](/posts/pod-deployment-service/)로 위와 같은 파드를 세 개 띄웁니다. 웹 서버도 점검 프로그램도 세 개씩 뜹니다. 웹 서버는 각자 자기 `emptyDir`에 [파드 이름](https://kubernetes.io/docs/concepts/workloads/pods/pod-hostname/)을 씁니다. 파드 A의 원본과 파드 B의 응답을 비교하면 둘 다 정상이어도 이름이 다릅니다. 그래서 각 서버 옆에 점검 프로그램을 하나씩 둡니다.

사용자가 보는 웹 주소 하나가 열리는지만 점검한다면 원본 파일은 필요 없습니다. 둘을 묶으면 같은 일을 하는 프로그램이 두 개 더 떠서 메모리를 씁니다. 이때는 Deployment를 나눠 웹 서버만 세 개로 늘리고 점검 프로그램은 하나로 둡니다.
