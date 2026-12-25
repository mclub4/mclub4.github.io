---
title: "unshare로 띄운 셸은 1번인데 왜 ps에는 4172번일까"
description: "일반 계정으로 셸을 띄워 프로세스 목록과 네트워크, 호스트 이름을 분리하고 어떤 파일이 바깥에 남는지 확인합니다."
category: linux
level: 3
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "`unshare --pid --fork`로 띄운 첫 셸은 안에서 PID 1이지만, 바깥의 `/proc`을 그대로 쓰면 `ps`에는 바깥 PID가 나옵니다."
  - "`--mount-proc`를 더해 새 PID namespace에 맞게 `/proc`을 마운트하면 `ps`에도 셸이 1번으로 나옵니다."
  - "여기에 `--net`과 `--uts`를 더해도 작업 폴더와 cgroup은 그대로입니다."
tags: [unshare, namespace, 컨테이너, PID, /proc, lsns]
needs: [container-is-a-process, capabilities]
next: [cgroup-memory, user-namespaces, macvlan-host]
sources:
  - { t: "util-linux 2.42.4 매뉴얼, unshare(1)", u: "https://github.com/util-linux/util-linux/blob/v2.42.4/sys-utils/unshare.1.adoc" }
  - { t: "Linux 매뉴얼, PID namespace와 /proc", u: "https://man7.org/linux/man-pages/man7/pid_namespaces.7.html" }
  - { t: "Linux 매뉴얼, /proc에서 namespace 구별하기", u: "https://man7.org/linux/man-pages/man7/namespaces.7.html" }
  - { t: "procps-ng 매뉴얼, ps(1)의 프로세스 선택과 출력 열", u: "https://man7.org/linux/man-pages/man1/ps.1.html" }
  - { t: "Linux 매뉴얼, proc_pid_status(5)의 NStgid", u: "https://man7.org/linux/man-pages/man5/proc_pid_status.5.html" }
---

터미널에서 새 셸을 하나 띄웠습니다. 명령을 받아 실행하는 이 프로그램에 자기 번호를 물으니 1이라고 합니다. 그런데 실행 중인 프로그램 목록에는 방금 띄운 셸이 4172번으로 나옵니다. 같은 셸인데 왜 번호가 다를까요?

## 일반 계정이 새 셸에서는 root로 보입니다

리눅스에서는 사용자 번호나 프로세스 목록을 따로 관리할 범위를 정할 수 있습니다. 이 범위를 namespace라고 합니다. `unshare`는 원하는 종류의 namespace를 새로 만들어 프로그램을 실행합니다.

리눅스 시험 서버에는 세 가지가 필요합니다.

- 일반 계정이 user namespace를 만들고 그 안에서 권한을 쓸 수 있는 설정(아래 경고 상자)
- 커널 4.1 이상(같은 셸의 두 프로세스 번호를 한 줄에서 볼 때)
- util-linux의 `unshare`와 `lsns`, procps-ng의 `ps`, 그리고 `hostname`

서버에 일반 계정으로 로그인한 뒤 한 줄씩 실행합니다. 처음 연 셸이 바깥 셸이고 `unshare`로 띄운 셸이 안쪽 셸입니다. 명령이 실패하면 다음 줄로 넘어가지 않습니다.

바깥 셸과 안쪽 셸에서 `id -u`로 사용자 번호(UID)를 확인합니다. 출력은 `unshare(1)`의 UID 1000 예시를 따릅니다.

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
> 리눅스 3.8부터 일반 계정도 user namespace를 만들 수 있습니다. AppArmor는 프로그램마다 허용할 작업을 정하는 보안 기능입니다. [Ubuntu 24.04 LTS](https://documentation.ubuntu.com/release-notes/24.04/)와 [26.04 LTS](https://documentation.ubuntu.com/security/security-features/security-features-overview/)의 AppArmor 기본 설정은 user namespace 안의 [권한](/posts/capabilities/)을 제한합니다.
>
> 이 제한이 켜진 Ubuntu 서버에서는 위의 첫 `unshare`부터 `unshare: write failed /proc/self/uid_map: Operation not permitted`로 끝납니다. `sysctl kernel.apparmor_restrict_unprivileged_userns`가 `1`이면 [제한이 켜진 상태](https://ubuntu.com/blog/ubuntu-23-10-restricted-unprivileged-user-namespaces)입니다. 이 글의 실습은 Debian 13이나 RHEL 10 시험 VM에서 합니다. 공용 서버에서 이 값을 0으로 바꾸지 않습니다. 모든 일반 계정 프로그램에서 제한이 풀립니다.

## 셸은 1번인데 ps에는 4172번으로 나옵니다

[같은 프로세스도 안팎에서 번호가 다릅니다](/posts/container-is-a-process/). 이번에는 두 번호를 한 셸에서 확인해 봅니다. `--pid`로 프로세스 번호(PID)를 따로 매기고 `--fork`로 자식 프로세스를 하나 띄웁니다.

바깥 셸에서 `unshare`를 실행하고 안쪽 셸에서 `echo $$`와 `ps`의 결과를 비교합니다. 바깥 PID는 실행할 때마다 달라질 수 있습니다. 아래는 `ps(1)`의 형식을 따른 예시로, 목록에서 두 줄만 남겼습니다.

```console
$ unshare --user --map-root-user --pid --fork sh
$ echo $$
1
$ ps -C unshare,sh -o pid,ppid,comm
    PID    PPID COMMAND
    ...
   4171     ... unshare
   4172    4171 sh
    ...
```

`$$`는 셸 자신의 PID입니다. `unshare`가 새 PID namespace를 만들어도 자기 번호는 바뀌지 않습니다. 그 뒤에 띄운 자식부터 새 번호를 받습니다. 그래서 첫 자식인 `sh`가 1번입니다.

`ps -C`는 이름이 `unshare`나 `sh`인 프로세스를 모두 고릅니다. 4172번 `sh`의 부모 번호(`PPID`)가 4171이고 `unshare`의 PID도 4171입니다. 이런 쌍이 여럿이면 지금 셸의 바깥 PID까지 확인해야 합니다.

리눅스는 실행 중인 프로세스 정보를 `/proc` 아래에 번호별로 보여 줍니다. `/proc/self`는 이 경로를 여는 프로그램 자신의 폴더를 가리킵니다. `grep`이 직접 파일을 열면 `grep`의 번호가 나옵니다.

그래서 안쪽 셸이 [`exec 3<`](https://man7.org/linux/man-pages/man1/exec.1p.html)로 먼저 파일을 엽니다. 3은 셸이 열린 파일을 구별하는 번호입니다. 같은 셸에서 `<&3`으로 이 파일을 `grep`에 넘깁니다. 출력은 `proc_pid_status(5)`와 `pid_namespaces(7)`의 형식에 앞의 PID를 넣은 예시입니다.

```console
$ exec 3< /proc/self/status
$ grep '^NStgid:' <&3
NStgid:	4172	1
$ exec 3<&-
$ exec readlink /proc/self
4172
```

`NStgid` 한 줄에 같은 프로세스의 **바깥 PID 4172와 안쪽 PID 1**이 나란히 나옵니다. 첫 숫자 4172를 앞의 `ps`에서 찾으면 부모가 4171번인 `sh`입니다.

`exec 3<&-`로 파일을 닫았습니다. 마지막 `exec`는 셸의 PID를 그대로 두고 실행할 프로그램만 `readlink`로 바꿉니다. `readlink`는 `/proc/self` 링크가 가리키는 번호를 출력합니다. 여기서도 4172가 나옵니다. `readlink`가 끝나면 바깥 셸로 돌아옵니다.

새 PID namespace에서 1번은 초기 프로세스(`init`)입니다. 이 프로세스가 끝나면 커널은 그 안에 남은 프로세스도 `SIGKILL`로 종료합니다.

## ps는 어느 쪽 목록을 읽을까

`ps`도 `/proc`에서 프로세스 목록을 읽습니다. 파일 시스템을 특정 폴더에 연결하는 일을 마운트라고 합니다. `/proc`에 보일 목록은 **누가 마운트했는지**에 달려 있습니다. 커널은 그때 마운트를 요청한 프로세스의 PID namespace를 기준으로 목록을 보여 줍니다.

```compare
title: 새 PID namespace의 첫 셸에서 본 번호
panels:
  - t: 바깥의 /proc
    tone: orange
    steps:
      - 셸의 PID | 안쪽에서 받은 1
      - /proc/self | 바깥에서 받은 4172 (예시)
    note: ps에도 바깥 프로세스가 보입니다.
  - t: 안쪽의 /proc
    tone: green
    steps:
      - 셸의 PID | 안쪽에서 받은 1
      - /proc/self | 안쪽 목록의 1
    note: ps에는 안쪽 프로세스만 보입니다.
foot: 두 경우 모두 셸에서 exec readlink로 /proc/self를 읽습니다.
```

앞에서는 바깥에서 마운트한 `/proc`을 새 셸에서도 그대로 썼습니다. `--mount-proc`를 붙이면 `unshare`가 마운트 목록을 따로 관리하는 mount namespace도 만듭니다. 새 PID namespace에 들어간 자식이 `/proc`을 다시 마운트해도 바깥 셸이 읽는 목록은 그대로입니다.

이번에는 바깥 셸에서 `--mount-proc`를 붙여 새 셸을 띄웁니다. 안쪽 셸에서 앞과 같은 명령으로 번호를 확인합니다. 출력은 `unshare(1)`의 예시와 `ps(1)`의 형식을 따릅니다.

```console
$ unshare --user --map-root-user --pid --fork --mount-proc sh
$ echo $$
1
$ ps -C unshare,sh -o pid,ppid,comm
    PID    PPID COMMAND
      1       0 sh
$ exec readlink /proc/self
1
```

이제 `$$`와 `ps`, `/proc/self`가 모두 1을 가리킵니다. 부모인 `unshare`는 바깥에 있어 안쪽 목록에 나오지 않습니다. 이때 셸의 `PPID`는 0으로 표시됩니다.

## 네트워크와 호스트 이름도 따로 씁니다

이제 네트워크를 분리하는 `--net`과 호스트 이름을 분리하는 `--uts`를 더합니다. 나중에 파일을 하나 남겨 볼 테니 서버의 바깥 셸에서 빈 폴더를 만듭니다. 바깥의 호스트 이름은 `before`에 담아 둡니다.

네 명령을 `&&`로 이었습니다. 앞 명령이 실패하면 뒤 명령을 실행하지 않습니다.

```bash
work=$(mktemp -d) && cd "$work" && before=$(hostname) &&
  unshare --user --map-root-user --pid --fork --mount-proc --net --uts sh
```

새 셸이 열리면 그 안에서만 호스트 이름을 바꿉니다. 아래는 [`hostname(1)`](https://man7.org/linux/man-pages/man1/hostname.1.html)과 [`proc_pid_net(5)`](https://man7.org/linux/man-pages/man5/proc_pid_net.5.html)의 형식을 따른 예시입니다.

```console
$ hostname web-01
$ hostname
web-01
$ awk '/:/ {print $1}' /proc/net/dev
lo:
```

`/proc/net/dev`에는 네트워크 장치마다 주고받은 데이터 양이 나옵니다. `awk`로 콜론이 있는 줄에서 첫 칸만 꺼냈습니다. 이 예에서는 자기 자신과 통신할 때 쓰는 장치인 `lo`만 보입니다. 호스트 이름은 `web-01`로 바꿨지만 외부로 패킷을 보낼 장치는 아직 없습니다.

## 두 프로세스가 네트워크를 같이 쓸까

안쪽 셸에서 `lsns`로 셸이 속한 namespace를 확인합니다. `-p` 뒤에 셸의 PID를 적고 `-t`로 방금 만든 다섯 종류만 고릅니다. 출력은 [`lsns(8)`](https://github.com/util-linux/util-linux/blob/v2.42.4/sys-utils/lsns.8.adoc)과 `namespaces(7)`의 형식을 따른 예시입니다.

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

웹 서버 두 개가 같은 포트 번호를 써도 될지 볼 때는 `net`을 확인합니다. 같은 서버의 바깥 셸에서 두 프로그램의 PID를 확인합니다. 각 PID에 해당하는 `/proc/<pid>/ns/net` 링크를 읽습니다. 다른 계정으로 실행 중인 프로그램의 링크를 읽을 때는 `readlink` 앞에 `sudo`를 붙입니다. 두 프로그램의 `net` 번호가 다르면 [포트를 따로 관리합니다](https://man7.org/linux/man-pages/man7/network_namespaces.7.html). 한쪽이 포트를 열어도 다른 쪽의 같은 번호는 차지하지 않습니다.

## 셸이 끝나도 파일은 남습니다

안쪽 셸에서 `cat`이 속한 [cgroup](https://man7.org/linux/man-pages/man7/cgroups.7.html)을 작업 폴더의 새 파일 `inside`에 기록합니다. 그런 다음 `exec`로 셸 자리에 `ps`를 실행합니다. 출력은 안쪽에 다른 프로세스가 없을 때를 가정한 `ps(1)` 형식의 예시입니다.

```console
$ cat /proc/self/cgroup > inside
$ exec ps -e -o pid,comm
    PID COMMAND
      1 ps
```

`-e`로 전체 목록을 뽑아도 1번인 `ps` 한 줄만 나옵니다. 서버의 바깥 셸로 돌아오면 같은 작업 폴더에서 호스트 이름과 파일을 확인합니다. [`cmp`](https://man7.org/linux/man-pages/man1/cmp.1.html)는 두 파일의 내용이 같으면 아무 글자도 출력하지 않고 성공합니다.

`net`은 `namespaces(7)` 형식의 예시입니다. 한글 두 줄은 각각 `test`와 `cmp`가 성공했을 때 `echo`가 찍는 문구입니다.

```console
$ test "$(hostname)" = "$before" && echo '호스트 이름이 같습니다'
호스트 이름이 같습니다
$ readlink /proc/$$/ns/net
net:[4026531969]
$ cmp inside /proc/self/cgroup && echo '같은 cgroup입니다'
같은 cgroup입니다
$ rm -- "${work:?}/inside" && cd ~ && rmdir -- "$work"
```

바깥의 호스트 이름은 그대로이고 `net` 번호는 안쪽과 다릅니다. 그런데 안에서 쓴 `inside`는 바깥에서도 열립니다. `/proc`을 새로 마운트해도 작업 폴더는 두 셸이 함께 쓰기 때문입니다.

자식 프로세스는 부모의 cgroup을 물려받습니다. 이번에는 어느 프로세스도 다른 그룹으로 옮기지 않았습니다. 그래서 안에서 실행한 `cat`과 밖에서 실행한 `cmp`의 `/proc/self/cgroup` 내용도 같습니다.
