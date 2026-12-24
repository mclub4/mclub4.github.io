---
title: "80번 포트를 열려면 꼭 root여야 할까"
description: "웹 서버에 낮은 번호의 포트를 열 권한만 주고, 실행 중인 프로세스가 그 권한을 받았는지 확인합니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "커널 기본값으로는 1024번 미만의 포트를 열 때 특별한 권한이 필요합니다."
  - "웹 서버를 일반 계정으로 띄우고 CAP_NET_BIND_SERVICE만 주면 80번을 열 수 있습니다."
  - "컨테이너 안에서 ip_unprivileged_port_start가 0이면 이 권한도 필요 없습니다."
tags: [capabilities, setcap, CAP_NET_BIND_SERVICE, systemd, Docker, 쿠버네티스]
needs: [permissions, root-cant-delete]
next: [namespaces]
sources:
  - { t: "Linux 매뉴얼, capabilities(7)", u: "https://man7.org/linux/man-pages/man7/capabilities.7.html" }
  - { t: "리눅스 커널, ip_unprivileged_port_start", u: "https://docs.kernel.org/networking/ip-sysctl.html" }
  - { t: "systemd.exec(5), AmbientCapabilities", u: "https://man7.org/linux/man-pages/man5/systemd.exec.5.html" }
  - { t: "Docker, 컨테이너의 기본 권한과 변경 옵션", u: "https://docs.docker.com/engine/containers/run/" }
  - { t: "쿠버네티스, 컨테이너의 보안 설정", u: "https://kubernetes.io/docs/tasks/configure-pod-container/security-context/" }
  - { t: "쿠버네티스 KEP-2763, ambient capability 제안", u: "https://github.com/kubernetes/enhancements/tree/master/keps/sig-security/2763-ambient-capabilities" }
---

일반 계정으로 웹 서버를 띄우면 8080번 포트에서는 잘 돌아갑니다. 포트 번호만 80으로 바꾸면 권한이 없다는 오류가 납니다. 포트 하나 때문에 웹 서버를 통째로 root로 띄워야 할까요?

## 몇 번부터 권한 없이 열 수 있을까

웹 서버를 띄울 곳에서 다음 값을 읽어 봅니다.

```console
$ cat /proc/sys/net/ipv4/ip_unprivileged_port_start
1024
```

1024는 특별한 권한 없이 열 수 있는 첫 포트 번호입니다. 커널 기본값이기도 합니다. 8080은 이보다 크고 80은 작습니다.

웹 서버는 `bind()`를 호출해 요청을 받을 주소와 포트 번호를 커널에 알립니다. 커널은 포트 번호가 위 기준값보다 작으면 **`CAP_NET_BIND_SERVICE`** 권한이 있는지 봅니다.

리눅스는 root가 할 수 있는 일을 수십 개의 권한으로 나눠 뒀습니다. 이렇게 나눈 권한 하나를 capability라고 합니다. [파일의 삭제 보호를 푸는 권한](/posts/root-cant-delete/)과 포트를 여는 권한도 따로 있습니다.

`CAP_NET_BIND_SERVICE`를 주면 80번뿐 아니라 443번도 열 수 있습니다. 포트 하나를 지정해서 허용하는 권한은 아닙니다.

## 파일에 줄까, 서비스에 줄까

`app` 계정으로 실행할 웹 서버 파일이 `/usr/local/bin/web`에 있습니다. 이 파일을 직접 실행할 때도 권한이 필요할까요? 서비스를 관리하는 systemd가 띄울 때만 필요할 수도 있습니다.

```compare
title: 같은 파일을 두 가지 방법으로 실행하면
panels:
  - t: 파일에 설정
    tone: blue
    steps:
      - 셸에서 직접 실행 | 포트 권한 있음
      - 서비스로 실행 | 포트 권한 있음
  - t: 서비스에만 설정
    tone: green
    steps:
      - 셸에서 직접 실행 | 포트 권한 없음
      - 서비스로 실행 | 포트 권한 있음
foot: 두 경우 모두 app 계정으로 실행하며, 셸에는 포트 권한이 없습니다.
```

서비스로만 쓴다면 systemd 서비스 설정의 `[Service]`에 다음 두 줄을 넣습니다. systemd 229부터 쓸 수 있고 리눅스 커널은 4.3 이상이어야 합니다.

```ini
[Service]
User=app
AmbientCapabilities=CAP_NET_BIND_SERVICE
```

`User`는 실행할 계정입니다. `AmbientCapabilities`는 systemd가 프로그램을 실행할 때 넘겨줄 권한입니다. 웹 서버가 다른 일반 프로그램을 실행하면 그 프로그램도 이 권한을 물려받을 수 있습니다.

서비스 파일을 직접 고쳤다면 `sudo systemctl daemon-reload`로 systemd에 변경 사항을 알립니다. 그런 다음 서비스를 재시작합니다.

직접 실행할 때도 권한이 필요하다면 서비스 설정 대신 `setcap`으로 웹 서버 실행 파일에 권한을 붙입니다. `getcap`으로 같은 파일을 읽어 확인합니다.

```console
$ sudo setcap 'cap_net_bind_service=+ep' /usr/local/bin/web
$ getcap /usr/local/bin/web
/usr/local/bin/web cap_net_bind_service=ep
```

`p`는 실행할 때 이 권한을 보유할 수 있다는 뜻입니다. `e`는 프로그램이 시작하자마자 그 권한을 쓸 수 있게 합니다. 이미 떠 있는 웹 서버에는 적용되지 않습니다.

이제 다른 계정도 이 파일을 실행하면 같은 권한을 얻을 수 있습니다. 그래서 [실행 권한](/posts/permissions/)이 누구에게 있는지 먼저 봅니다. 파이썬 실행 파일에 붙이면 다른 파이썬 스크립트까지 포트를 열 수 있습니다.

## 지금 웹 서버가 가진 권한은 어디서 볼까

파일을 새 버전으로 교체하면 예전 파일에 붙인 권한이 새 파일에 따라오지 않습니다. 반대로 파일에 아무 표시가 없어도 systemd가 권한을 줬을 수 있습니다. 실행 중인 프로세스의 권한은 `getpcaps`로 봅니다.

먼저 현재 셸로 확인해 봅니다. `$$`는 셸의 프로세스 번호(PID)입니다.

```console
$ pid=$$
$ getpcaps "$pid"
2: =
$ grep '^CapEff:' /proc/$pid/status
CapEff:	0000000000000000
$ capsh --decode=$(awk '/^CapEff:/ {print $2}' /proc/$pid/status)
0x0000000000000000=
```

첫 출력에서 2는 PID입니다. 등호 뒤가 비어 있으니 이 셸이 가진 capability가 없습니다. `/proc/<pid>/status`의 `CapEff`는 지금 쓸 수 있는 권한을 16진수로 표시합니다. 권한마다 한 비트씩 차지합니다.

`awk`로 숫자만 골라 `capsh --decode`에 넘기면 권한 이름이 나옵니다. 모두 0이라 이번에도 등호 뒤가 비었습니다. 그럼 포트를 여는 권한 하나만 켠 값을 넣어 볼까요?

```console
$ capsh --decode=0000000000000400
0x0000000000000400=cap_net_bind_service
```

웹 서버를 확인할 때는 `pid`에 포트를 여는 프로세스의 PID를 넣습니다. 확인 시점도 중요합니다. 웹 서버가 포트를 연 뒤 이 권한을 내려놓으면 해당 비트가 0으로 바뀝니다. 그래도 이미 연 포트로는 계속 요청을 받을 수 있습니다.

## 컨테이너에서는 80번이 그냥 열리기도 합니다

리눅스 4.11부터 첫 명령에서 본 기준값을 네트워크 네임스페이스마다 따로 정할 수 있습니다. 네트워크 네임스페이스는 포트와 네트워크 설정을 서로 분리하는 단위입니다. 그래서 호스트에서 읽은 값과 컨테이너 안에서 읽은 값이 다를 수 있습니다.

[Docker Engine 20.10부터](https://docs.docker.com/engine/release-notes/20.10/) 도커는 새 네트워크 네임스페이스를 만들 때 기본값으로 0을 씁니다. 커널이 이 설정을 지원할 때만 적용됩니다. 컨테이너 안에서 첫 명령을 실행해 0이 나오면 80번을 열 때도 별도 권한이 필요 없습니다.

도커가 기본으로 허용하는 capability 목록에는 이미 `NET_BIND_SERVICE`가 있습니다. 아래는 이름 앞의 `CAP_`을 뺀 목록입니다.

```text
AUDIT_WRITE       CHOWN    DAC_OVERRIDE  FOWNER   FSETID   KILL    MKNOD
NET_BIND_SERVICE  NET_RAW  SETFCAP       SETGID   SETPCAP  SETUID  SYS_CHROOT
```

다른 권한이 필요 없다면 `docker run`에 `--cap-drop ALL`을 붙여 기본 목록을 비웁니다. 기준값이 1024라면 80번을 열 수 있도록 `--cap-add NET_BIND_SERVICE`를 함께 씁니다.

다만 `--cap-add`로 허용한 권한도 일반 계정으로 실행한 프로세스에는 빠질 수 있습니다. 웹 서버의 `CapEff`를 확인합니다. 웹 서버가 8080번을 쓸 수 있다면 포트 권한을 더할 필요도 없습니다. 도커의 `-p 80:8080` 옵션으로 호스트의 80번을 컨테이너의 8080번에 연결하면 됩니다.

쿠버네티스에서는 파드 안의 각 컨테이너에 권한을 지정합니다. 다음은 웹 서버 컨테이너의 `securityContext` 설정입니다.

```yaml
securityContext:
  runAsNonRoot: true
  capabilities:
    drop: ["ALL"]
    add: ["NET_BIND_SERVICE"]
```

일반 계정으로 프로세스를 실행하면 이 설정만으로는 `CapEff`에 해당 권한이 나타나지 않습니다. 쿠버네티스에는 아직 프로그램을 실행할 때 물려줄 권한(ambient capability)을 지정하는 항목이 없습니다. 컨테이너 안의 기준값이 1024라면 두 가지 방법이 있습니다. `setcap`으로 이미지 안의 실행 파일에 권한을 붙입니다. 또는 파드의 `sysctls`에서 `net.ipv4.ip_unprivileged_port_start` 값을 낮춥니다. `allowPrivilegeEscalation: false`를 함께 쓰면 파일에 붙인 권한은 적용되지 않습니다.

`runAsNonRoot`를 켜면 root로 시작하려는 컨테이너는 뜨지 않습니다. 이미지에 일반 사용자 번호를 지정해 둡니다. 포트 권한도 필요 없다면 `add` 줄을 뺍니다.

> [!WARNING]
> 권한 오류가 난다고 `CAP_SYS_ADMIN`을 추가하지 않습니다. 파일 시스템을 마운트하거나 호스트 이름을 바꾸는 일까지 한 권한에 묶여 있습니다. 리눅스 매뉴얼이 ‘새로운 root’라고 부를 만큼 범위가 넓습니다. 그런데도 `CAP_SYS_ADMIN`만으로는 `CAP_NET_BIND_SERVICE` 검사를 통과할 수 없습니다.
