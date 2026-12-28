---
title: "컨테이너 런타임을 올렸더니 왜 Too many open files가 났을까"
description: "Docker Engine 29로 올린 뒤 컨테이너의 열린 파일 한도가 1024로 줄어든 이유와, 파일 디스크립터 한도의 네 층에서 어디에 걸렸는지 찾는 법을 봅니다."
category: linux
level: 2
date: 2026-12-28
checked: 2026-12-28
tldr:
  - "Docker Engine 29.0 릴리스 노트에 따르면 함께 올라간 containerd 2.1.5가 컨테이너에 systemd 기본값을 써서, 한도를 따로 주지 않은 컨테이너의 `ulimit -n`이 1048576에서 1024로 바뀌었습니다."
  - "fd 한도는 프로세스의 소프트·하드 한도, 하드 한도의 상한인 `fs.nr_open`, 시스템 전체 상한인 `fs.file-max`로 쌓여 있습니다. 프로세스 한도에 걸리면 EMFILE, 시스템 상한에 걸리면 ENFILE이 납니다."
  - "한도를 올리기 전에 `/proc/PID/fd`의 개수가 부하가 같아도 계속 느는지 셉니다. 정말 모자라면 그 컨테이너에만 `--ulimit`으로 올리고 `ulimit -n`으로 확인합니다."
tags: [파일 디스크립터, ulimit, LimitNOFILE, containerd, EMFILE, ENFILE]
needs: [everything-is-a-file, systemd-service, container-is-a-process]
next: [port-exhaustion-connect, epoll]
sources:
  - { t: "moby 이슈 51485: 새 containerd에서 LimitNOFILE이 바뀜", u: "https://github.com/moby/moby/issues/51485" }
  - { t: "Docker Engine 29 릴리스 노트, 29.0.0의 containerd v2.1.5 항목", u: "https://docs.docker.com/engine/release-notes/29/" }
  - { t: "systemd v240 NEWS: 기본 하드 한도 512K와 소프트 한도 1024의 이유", u: "https://github.com/systemd/systemd/blob/v240/NEWS#L60-L105" }
  - { t: "Linux 매뉴얼: proc_sys_fs(5)의 file-max, file-nr, nr_open", u: "https://man7.org/linux/man-pages/man5/proc_sys_fs.5.html" }
  - { t: "리눅스 6.12 소스: alloc_empty_file()의 ENFILE", u: "https://github.com/torvalds/linux/blob/v6.12/fs/file_table.c#L191-L230" }
---

Docker Engine을 29로 올린 서버에서 컨테이너 앱이 `Too many open files`를 남기기 시작합니다. 이미지와 앱 설정은 그대로이고, 함께 바뀐 것은 컨테이너를 띄우는 런타임 containerd의 판뿐입니다.

2025년 11월의 [moby 이슈 51485](https://github.com/moby/moby/issues/51485)가 이 장면입니다.

## 컨테이너 안의 한도가 1024로 줄었습니다

이슈 작성자는 Ubuntu 24.04 서버에서 containerd 패키지만 1.7.29와 2.1.5로 바꿔 가며 같은 명령을 실행했습니다. 이슈에 올라온 결과이며, 첫째가 1.7.29일 때입니다.

```console
$ sudo docker run ubuntu bash -c 'ulimit -n'
1048576
$ sudo docker run ubuntu bash -c 'ulimit -n'
1024
```

`ulimit -n`은 셸이 지금 지키는 **소프트 한도**를 보여 줍니다. 하드 한도는 소프트 한도를 올릴 수 있는 끝입니다. 파일 디스크립터(fd)가 무엇인지와 두 한도를 `/proc`에서 읽는 법은 [Too many open files 글](/posts/everything-is-a-file/)에 있습니다.

Docker [29.0.0 릴리스 노트](https://docs.docker.com/engine/release-notes/29/)는 이 변화를 의도한 것이라고 적습니다. containerd 2.1.5가 컨테이너에 systemd 기본 `LimitNOFILE`을 쓰면서 `ulimit -n`이 1048576에서 1024로 바뀌었습니다. 이슈 작성자는 containerd 서비스 파일에서 `LimitNOFILE=infinity` 줄을 지운 [커밋](https://github.com/containerd/containerd/commit/3ca39ef01608fdd44245c0173bf071682b3bfe3c)을 원인으로 짚었습니다. 한도를 따로 주지 않으면 containerd의 한도가 컨테이너까지 내려갑니다.

## 한도는 네 층으로 쌓여 있습니다

[systemd 240의 NEWS](https://github.com/systemd/systemd/blob/v240/NEWS#L96-L105)는 리눅스가 fd에 거는 한도를 네 개로 셉니다.

```layers
title: 리눅스가 fd에 거는 네 가지 한도
layers:
  - t: fs.file-max
    d: 시스템 전체의 열린 파일 수. 넘으면 ENFILE
    tone: blue
  - t: fs.nr_open
    d: 하드 한도를 올릴 수 있는 끝
  - t: 하드 한도
    d: 소프트 한도를 올릴 수 있는 끝
  - t: 소프트 한도
    d: 이 번호부터는 못 받음. EMFILE
    tone: red
```

아래 두 층은 프로세스마다 붙는 `RLIMIT_NOFILE`입니다. [getrlimit(2)](https://man7.org/linux/man-pages/man2/getrlimit.2.html)에 따르면 이 값은 열 수 있는 가장 큰 fd 번호보다 1 큽니다. 소프트 한도가 1024면 0번부터 1023번까지 씁니다. 빈 번호가 없으면 `open()`, `socket()`, `accept()`가 `EMFILE`(`Too many open files`)로 실패합니다.

프로세스는 하드 한도까지는 권한 없이 소프트 한도를 올릴 수 있습니다. 하드 한도를 올리려면 `CAP_SYS_RESOURCE` 권한이 필요합니다. 권한이 있어도 `fs.nr_open`보다 크게는 못 올리고 `EPERM`을 받습니다. 커널 기본값은 1048576입니다.

맨 위의 `fs.file-max`는 시스템 전체에서 열린 파일 수의 상한입니다. fd 번호가 아니라 커널이 열어 둔 파일(open file description)을 세므로 `dup()`으로 복사한 fd 두 개는 하나입니다. 이 상한에 걸리면 [proc_sys_fs(5)](https://man7.org/linux/man-pages/man5/proc_sys_fs.5.html)대로 `ENFILE`(`Too many open files in system`)이 납니다. 커널 로그에는 `VFS: file-max limit ... reached`가 남습니다. `CAP_SYS_ADMIN` 권한이 있는 프로세스는 이 상한을 넘을 수 있습니다.

systemd 240부터는 부팅할 때 `fs.file-max`와 `fs.nr_open`을 커널이 허용하는 최댓값으로 올립니다. 배포판이 빌드할 때 이 기능을 끄지 않았다면 보통은 프로세스의 두 한도에서 먼저 막힙니다.

## 소프트 한도 1024는 select() 때문에 남았습니다

systemd 240은 서비스에 넘기는 하드 한도를 커널 기본값 4096에서 512K(524288)로 올렸습니다. 소프트 한도는 1024로 남겼습니다. `select()`가 1024 이상의 fd 번호를 다루지 못하기 때문입니다.

Docker의 서비스 파일은 그동안 `LimitNOFILE=infinity`를 썼습니다. [25.0.0 릴리스 노트](https://docs.docker.com/engine/release-notes/25.0/)에 따르면 이 설정에서는 한도를 보고 동작을 정하는 프로그램이 메모리를 많이 썼습니다. 그래서 25.0.0부터 dockerd는 systemd 기본값을 씁니다.

```timeline
title: 컨테이너의 소프트 한도가 1024가 되기까지
events:
  - at: 2018년 12월 21일
    t: systemd 240
    d: 서비스 기본값을 소프트 1024, 하드 524288로
  - at: 2024년 1월 19일
    t: Docker Engine 25.0.0
    d: dockerd가 systemd 기본값을 씀. 빌드 컨테이너만 영향
  - at: 2025년 11월 10일
    t: Docker Engine 29.0.0
    d: containerd 2.1.5와 함께 모든 컨테이너로 넓어짐
    tone: red
```

## 어느 층에 닿았는지 봅니다

Docker 서버에서 컨테이너 `web`의 첫 프로세스 PID를 찾고 한도와 열린 fd 수를 봅니다. 아래 출력은 containerd가 systemd 기본값 1024:524288을 그대로 넘겼다고 놓은 예시입니다. 형식은 [커널 소스](https://github.com/torvalds/linux/blob/v6.12/fs/proc/base.c#L632-L673)를 따랐습니다.

```console
$ pid=$(sudo docker inspect --format '{{.State.Pid}}' web)
$ grep 'Max open files' /proc/"$pid"/limits
Max open files            1024                 524288               files
$ sudo ls /proc/"$pid"/fd | wc -l
1024
```

열린 fd가 소프트 한도와 같은 1024개라 다음 fd는 `EMFILE`로 실패합니다. 워커가 여럿이면 오류를 남긴 프로세스의 PID로 봅니다.

문구가 `Too many open files in system`이면 맨 위 층입니다. 같은 서버에서 `cat /proc/sys/fs/file-nr`를 실행하면 숫자 세 개가 나옵니다. 첫째는 지금 열린 파일 수, 셋째는 `fs.file-max`이고 둘째는 리눅스 2.6부터 늘 0입니다. 첫째가 셋째에 가까우면 이 층입니다.

## 한도를 올리기 전에 새는지 셉니다

연결이나 파일을 쓰고 닫지 않는 코드가 있으면 한도를 올려도 다시 찹니다. Docker 서버의 같은 셸에서 위의 `ls ... | wc -l`을 10분쯤 간격으로 되풀이합니다. 요청량이 비슷하거나 줄었는데 숫자가 계속 커지면 fd가 새고 있습니다. 무엇이 쌓였는지 종류별로 셉니다.

```bash
sudo find /proc/"$pid"/fd -mindepth 1 -printf '%l\n' |
  awk '/ \(deleted\)$/ {print "deleted"; next}
       /^\// {print "file"; next}
       {sub(/:.*/, ""); print}' | sort | uniq -c | sort -rn
```

`-printf '%l'`은 각 fd가 가리키는 대상을 출력합니다. [proc_pid_fd(5)](https://man7.org/linux/man-pages/man5/proc_pid_fd.5.html)대로 소켓은 `socket:[inode]`, 파이프는 `pipe:[inode]`로 보입니다. 개수가 많은 종류부터 나옵니다.

`socket`이 계속 늘면 오류가 난 요청에서 연결을 닫지 않는 경로부터 찾습니다. `pipe`가 늘면 자식 프로세스와 쓴 파이프를 닫지 않은 경우가 많습니다. `deleted`는 지운 파일을 아직 붙잡고 있다는 뜻입니다. 커널이 그런 파일의 경로 뒤에 [` (deleted)`](https://github.com/torvalds/linux/blob/v6.12/fs/d_path.c#L255-L290)를 붙입니다. 로그를 돌린 뒤 옛 파일을 닫지 않는 앱에서 보입니다.

Prometheus로 앱을 수집한다면 기본 지표 `process_open_fds`와 `process_max_fds`의 비율로 미리 알립니다. Go 클라이언트(client_golang)의 [`process_max_fds`](https://github.com/prometheus/client_golang/blob/v1.25.0/prometheus/process_collector_procfsenabled.go#L53-L64)는 소프트 한도입니다. 아래 식은 80%를 넘을 때 참이 됩니다.

```promql
process_open_fds / process_max_fds > 0.8
```

## 모자라면 그 컨테이너만 올립니다

새는 곳이 없고 동시 연결이 정말 많다면 한도가 필요한 컨테이너에만 `--ulimit nofile=소프트:하드`를 줍니다. docker 명령으로는 실행 중인 컨테이너의 한도를 바꿀 수 없습니다. `prlimit`으로 올린 값은 컨테이너를 다시 만들면 사라지니 이 옵션을 붙여 새로 만들고, 시험용 컨테이너로 먼저 확인합니다. [Docker 문서의 예](https://docs.docker.com/reference/cli/docker/container/run/#ulimit)에서 숫자만 바꿨습니다.

```console
$ sudo docker run --rm --ulimit nofile=65536:65536 debian sh -c 'ulimit -n'
65536
```

`--rm`을 붙여 시험용 컨테이너는 남지 않습니다. 되돌릴 때는 옵션 없이 다시 만듭니다. 서버의 모든 컨테이너에 기본값을 주는 `daemon.json`의 `default-ulimits`도 있습니다. 이 항목은 dockerd가 [재시작 없이 다시 읽는 목록](https://github.com/moby/moby/blob/docker-v29.10.2/docs/reference/dockerd.md#configuration-reload-behavior)에 없어서 dockerd를 재시작해야 합니다. [`live-restore`](https://docs.docker.com/engine/daemon/live-restore/)를 켜지 않은 서버에서는 이때 실행 중인 컨테이너가 모두 멈춥니다.

[systemd.exec(5)](https://man7.org/linux/man-pages/man5/systemd.exec.5.html)는 `LimitNOFILE=` 대신, 소프트 한도는 1024로 두고 `select()`를 안 쓰는 앱이 스스로 하드 한도까지 올리라고 권합니다. 앱을 고칠 수 없는 systemd 서비스라면 drop-in 파일로 그 서비스만 올립니다. 예시 `app.service`에 같은 이름의 파일이 이미 있으면 멈춥니다.

```bash
d=/etc/systemd/system/app.service.d &&
sudo mkdir -p "$d" && test ! -e "$d/nofile.conf" &&
printf '[Service]\nLimitNOFILE=65536:524288\n' | sudo tee "$d/nofile.conf" &&
sudo systemctl daemon-reload && sudo systemctl restart app.service
```

같은 서버에서 적용된 값을 봅니다. [systemd 소스](https://github.com/systemd/systemd/blob/v263/src/shared/bus-get-properties.c#L128-L150)를 보면 `LimitNOFILE`은 하드 한도, `LimitNOFILESoft`는 소프트 한도입니다.

```console
$ systemctl show -p LimitNOFILE -p LimitNOFILESoft app.service
LimitNOFILE=524288
LimitNOFILESoft=65536
```

되돌릴 때는 같은 셸에서 이 파일만 지우고 재시작합니다.

```bash
sudo rm -- "$d/nofile.conf" && sudo rmdir --ignore-fail-on-non-empty "$d" &&
sudo systemctl daemon-reload && sudo systemctl restart app.service
```

> [!WARNING]
> 옛 동작으로 돌아가겠다고 `LimitNOFILE=infinity`를 다시 쓰지 않습니다. systemd 240 NEWS는 가능한 fd 수만큼 배열을 미리 잡는 프로그램이 있어, 하드 한도가 아주 크면 메모리를 지나치게 쓴다고 적습니다. 필요한 만큼의 숫자를 적습니다.
