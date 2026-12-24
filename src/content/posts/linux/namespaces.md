---
title: "unshare로 띄운 셸은 1번인데 왜 ps에는 8번일까"
description: "일반 계정으로 셸을 띄워 프로세스 목록과 네트워크, 호스트 이름을 분리하고 어떤 파일이 바깥에 남는지 확인합니다."
category: linux
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "`unshare --pid --fork`로 새 셸에 PID 1을 줘도 `ps`는 바깥의 프로세스 목록을 읽을 수 있습니다."
  - "`--mount-proc`를 붙여 새 PID namespace에 맞는 `/proc`을 연결하면 `ps`에도 안쪽 프로세스만 나옵니다."
  - "네트워크와 호스트 이름까지 분리해도 루트 파일 시스템과 cgroup은 그대로입니다."
tags: [unshare, namespace, 컨테이너, PID, /proc, lsns]
needs: [container-is-a-process, capabilities]
next: [cgroup-memory]
sources:
  - { t: "util-linux 매뉴얼, unshare(1)", u: "https://man7.org/linux/man-pages/man1/unshare.1.html" }
  - { t: "Linux 매뉴얼, PID namespace와 /proc", u: "https://man7.org/linux/man-pages/man7/pid_namespaces.7.html" }
  - { t: "Linux 매뉴얼, /proc에서 namespace 구별하기", u: "https://man7.org/linux/man-pages/man7/namespaces.7.html" }
  - { t: "Ubuntu 24.04 LTS 릴리스 노트, 일반 계정의 user namespace 제한", u: "https://documentation.ubuntu.com/release-notes/24.04/" }
  - { t: "OCI 런타임 명세, 리눅스 컨테이너 설정", u: "https://github.com/opencontainers/runtime-spec/blob/main/config-linux.md" }
---

터미널에서 새 셸을 하나 띄웠습니다. 명령을 받아 실행하는 이 프로그램에 자기 번호를 물으니 1이라고 합니다. 그런데 실행 중인 프로그램 목록을 열어 보니 방금 띄운 셸이 8번입니다. 같은 셸에서 물었는데 왜 답이 다를까요?

## 일반 계정이 새 셸에서는 root로 보입니다

리눅스에서는 사용자 번호나 프로세스 목록을 따로 관리할 범위를 정할 수 있습니다. 이 범위를 namespace라고 합니다. `unshare`는 원하는 종류의 namespace를 새로 만들어 프로그램을 실행합니다.

먼저 일반 계정으로 터미널을 열고 `id -u`로 사용자 번호(UID)를 확인합니다.

```console
$ id -u
1000
$ unshare --user --map-root-user sh
$ id -u
0
$ cat /proc/self/uid_map
         0       1000          1
$ exit
```

`--user`로 user namespace를 만들고 그 안에서 셸(`sh`)을 띄웠습니다. `--map-root-user`를 붙이면 명령을 실행한 계정이 새 셸에서 root의 번호인 0을 받습니다. `exit`로 새 셸을 닫으면 원래 셸로 돌아옵니다.

`uid_map`에 나온 숫자 셋은 왼쪽부터 안쪽 첫 번호, 바깥쪽 첫 번호, 번호의 개수입니다. 여기서는 **안쪽 0과 바깥쪽 1000** 한 쌍만 이어집니다. [새 셸에서 얻은 권한](https://man7.org/linux/man-pages/man7/user_namespaces.7.html)으로 바깥의 root만 읽을 수 있는 파일까지 열 수는 없습니다.

> [!WARNING]
> 리눅스 3.8부터 일반 계정도 user namespace를 만들 수 있습니다. 다만 배포판이나 실행 환경에서 이를 막기도 합니다. Ubuntu 24.04 LTS부터는 AppArmor가 기본으로 user namespace 안에서 쓸 수 있는 권한을 제한합니다. AppArmor는 프로그램마다 허용할 작업을 정하는 보안 기능입니다. 첫 `unshare` 명령에서부터 `Operation not permitted` 오류가 나면 AppArmor 정책을 확인합니다.

## 셸은 1번인데 ps에는 8번으로 나옵니다

[같은 프로세스도 안팎에서 번호가 다릅니다](/posts/container-is-a-process/). 이번에는 두 번호를 한 셸에서 확인해 봅니다. `--pid`로 프로세스 번호를 따로 매기고 `--fork`로 자식 프로세스를 하나 띄웁니다. `ps`의 `-C`로 이름이 `unshare`나 `sh`인 프로세스만 고릅니다.

```console
$ unshare --user --map-root-user --pid --fork sh
$ echo $$
1
$ ps -C unshare,sh -o pid,comm
    PID COMMAND
      7 unshare
      8 sh
$ exec readlink /proc/self
8
```

`$$`는 셸 자신의 프로세스 번호(PID)입니다. `unshare`가 새 PID namespace를 만들어도 자기 번호는 바뀌지 않습니다. 그 뒤에 띄운 자식부터 새 번호를 받습니다. 그래서 첫 자식인 `sh`가 1번입니다.

그런데 `ps`에는 바깥에 남은 `unshare`까지 나옵니다. 그 아래 `sh` 옆에 적힌 8은 어디서 왔을까요?

리눅스는 실행 중인 프로세스 정보를 `/proc` 아래에 번호별로 보여 줍니다. 그중 `/proc/self`는 읽는 프로그램 자신의 폴더를 가리키는 링크입니다. `readlink`는 링크가 가리키는 곳을 출력합니다.

`readlink`를 자식으로 띄우면 그 자식의 번호가 나옵니다. 그래서 앞에 `exec`를 붙였습니다. 셸의 번호를 그대로 두고 실행할 프로그램만 `readlink`로 바꿉니다. 결과는 `ps`에서 본 **바깥쪽 번호 8**입니다. 이 번호는 실행할 때마다 달라집니다. 예시를 실행한 환경에서는 PID가 작게 나왔습니다. 일반적인 서버에서는 훨씬 큰 번호가 나옵니다. 안쪽 셸은 이미 `readlink`로 바뀌었으니 명령이 끝나면 바로 바깥으로 돌아옵니다.

## ps는 어느 쪽 목록을 읽을까

`ps`도 `/proc`에서 프로세스 목록을 읽습니다. 파일 시스템을 특정 폴더에 연결하는 일을 마운트라고 합니다. `/proc`에 보일 목록은 **누가 마운트했는지**에 달려 있습니다. 커널은 그때 마운트를 요청한 프로세스의 PID namespace를 기준으로 목록을 보여 줍니다.

```compare
title: 새 셸에서 자기 번호를 두 번 물으면
panels:
  - t: 기존 /proc
    tone: orange
    steps:
      - 셸의 PID | 안쪽에서 받은 1
      - /proc/self | 바깥 목록의 8
    note: ps에도 바깥 프로세스가 보입니다.
  - t: 새 /proc
    tone: green
    steps:
      - 셸의 PID | 안쪽에서 받은 1
      - /proc/self | 안쪽 목록의 1
    note: ps에는 안쪽 프로세스만 보입니다.
```

앞에서는 바깥에서 마운트한 `/proc`을 새 셸에서도 그대로 썼습니다. 이번에는 `--mount-proc`를 붙여 봅니다. 그러면 `unshare`가 마운트 목록을 따로 관리하는 mount namespace도 만듭니다. 새 PID namespace에 들어간 자식이 `/proc`을 다시 마운트해도 바깥 셸이 읽는 목록은 그대로입니다.

```console
$ unshare --user --map-root-user --pid --fork --mount-proc sh
$ echo $$
1
$ ps -e -o pid,comm
    PID COMMAND
      1 sh
      2 ps
$ exec readlink /proc/self
1
```

이번에는 `$$`와 `/proc/self`가 모두 1입니다. `ps`에 `-e`를 붙여 전체 목록을 뽑아도 두 줄뿐입니다. 1번은 `ps`가 끝나기를 기다리는 셸이고 2번은 목록을 읽는 `ps` 자신입니다.

## 네트워크와 호스트 이름도 따로 씁니다

이제 네트워크를 분리하는 `--net`과 호스트 이름을 분리하는 `--uts`를 더합니다. 나중에 파일을 하나 남겨 볼 테니 빈 폴더에서 시작합니다. 바깥의 호스트 이름은 `before`에 담아 둡니다.

```console
$ cd "$(mktemp -d)"
$ before=$(hostname)
$ unshare --user --map-root-user --pid --fork --mount-proc --net --uts sh
$ hostname web-01
$ hostname
web-01
$ awk '/:/ {print $1}' /proc/net/dev
lo:
```

`/proc/net/dev`에는 네트워크 장치마다 주고받은 데이터 양이 나옵니다. `awk`로 콜론이 있는 줄에서 첫 칸만 꺼냈습니다. 자기 자신과 통신할 때 쓰는 장치인 `lo`만 있습니다. 이름은 `web-01`로 바꿨지만 외부로 패킷을 보낼 장치는 아직 없습니다.

## 두 프로세스가 네트워크를 같이 쓸까

안쪽 셸에서 `lsns`로 셸이 속한 namespace를 확인합니다. `-p` 뒤에는 셸의 PID를 주고 `-t`로 방금 만든 다섯 종류만 고릅니다.

```console
$ lsns -p $$ -t pid -t mnt -t net -t uts -t user -o TYPE,NS
TYPE          NS
user  4026534306
mnt   4026534307
uts   4026534308
pid   4026534309
net   4026534310
$ readlink /proc/$$/ns/pid
pid:[4026534309]
$ readlink /proc/$$/ns/net
net:[4026534310]
```

`NS` 열은 namespace를 구별하는 번호입니다. `/proc/<pid>/ns` 아래의 링크에도 같은 번호가 대괄호 안에 나옵니다. 지금 셸의 PID는 1이고, 이 셸이 속한 PID namespace의 번호는 4026534309입니다.

한 서버에서 웹 서버 두 개가 같은 포트를 열 수 있는지 확인할 때는 `net`을 봅니다. 바깥에서 두 프로그램의 PID를 찾아 각각 `/proc/<pid>/ns/net`을 읽습니다. 두 번호가 다르면 각자 자기 네트워크에서 같은 포트를 열 수 있습니다.

## 셸이 끝나도 파일은 남습니다

자원 사용량을 관리하려고 프로세스를 묶은 단위가 cgroup입니다. 안쪽에서 실행한 명령이 어느 cgroup에 속하는지 `inside` 파일에 남겨 봅니다. 그런 다음 `exec`로 셸 자리에 `ps`를 실행합니다.

```console
$ cat /proc/self/cgroup > inside
$ exec ps -e -o pid,comm
    PID COMMAND
      1 ps
```

이제 1번인 `ps` 한 줄만 나옵니다. 바깥으로 돌아왔으니 호스트 이름과 파일을 확인해 봅니다. `cmp`는 두 파일의 내용이 같으면 아무 글자도 출력하지 않고 성공합니다.

```console
$ test "$(hostname)" = "$before" && echo '호스트 이름이 같습니다'
호스트 이름이 같습니다
$ readlink /proc/$$/ns/net
net:[4026535661]
$ cmp inside /proc/self/cgroup && echo '같은 cgroup입니다'
같은 cgroup입니다
$ rm inside
```

바깥의 호스트 이름은 그대로이고 `net` 번호는 안쪽과 다릅니다. 그런데 안에서 쓴 `inside`는 바깥에서도 열립니다. `/proc`을 새로 마운트해도 작업 폴더는 두 셸이 함께 쓰기 때문입니다. `cmp` 결과를 보면 안에서 실행한 `cat`과 밖에서 실행한 `cmp`는 같은 cgroup에 속합니다.

컨테이너를 실제로 띄우는 프로그램을 런타임이라고 합니다. 런타임은 컨테이너의 최상위 폴더 `/`에 이미지에서 준비한 루트 파일 시스템을 연결합니다. 메모리 한도를 지정했다면 cgroup에 그 한도를 적용합니다.

설정에 따라 프로그램에 필요한 [권한(capability)](/posts/capabilities/)만 남기기도 합니다. 프로그램이 파일을 열거나 자식을 띄우려고 커널에 보내는 요청을 시스템 콜이라고 합니다. 런타임은 `seccomp`로 어떤 시스템 콜을 허용할지도 정할 수 있습니다.
