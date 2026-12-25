---
title: "장애가 난 뒤에 perf를 설치하려 하면 왜 늦을까"
description: "장애 중에는 진단 도구 설치가 막히기 쉽습니다. 서버에 도구가 미리 있는지, sar 기록이 쌓이는지 확인합니다."
category: tools
level: 1
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "장애 중에는 저장소에 연결하지 못하거나 파일 시스템이 읽기 전용이라 진단 도구를 설치하지 못할 수 있습니다. 그래서 평소에 기본 이미지에 넣어 둡니다."
  - "Ubuntu와 Debian에서는 dpkg-query -W에 꾸러미 이름을 넘겨 확인합니다. 줄 앞이 ii면 설치된 것입니다."
  - "sar로 지난 시간을 보려면 /etc/default/sysstat의 ENABLED가 true여야 합니다. 새로 설치할 때 Ubuntu 24.10부터는 true, Debian 13은 false로 들어갑니다."
tags: [장애 대응, perf, sysstat, sar, dpkg-query, bpftrace]
needs: [first-commands, strace]
next: [use-method, ebpf]
sources:
  - { t: "Brendan Gregg, Linux Crisis Tools (2024)", u: "https://www.brendangregg.com/blog/2024-03-24/linux-crisis-tools.html" }
  - { t: "Ubuntu 계획 문서, 성능 도구를 기본 설치에 넣기", u: "https://discourse.ubuntu.com/t/spec-include-performance-tooling-in-ubuntu/43134" }
  - { t: "Ubuntu 26.04 sysstat 변경 기록, 수집 기본값", u: "https://changelogs.ubuntu.com/changelogs/pool/main/s/sysstat/sysstat_12.7.7-0ubuntu2/changelog" }
  - { t: "Debian 13 sysstat 설명서, 수집을 켜는 법", u: "https://sources.debian.org/src/sysstat/12.7.5-2/debian/sysstat.README.Debian/" }
  - { t: "Debian 13 매뉴얼, dpkg-query(1)의 출력 형식", u: "https://manpages.debian.org/trixie/dpkg/dpkg-query.1.en.html" }
---

서버가 느려졌다는 알림을 받고 SSH로 겨우 접속했습니다. `perf`를 입력하니 명령이 없다고 나옵니다. `sudo apt install linux-perf`를 실행했지만 꾸러미 저장소에 연결하지 못하고 시간이 초과됩니다. 저장소에 연결되더라도 파일 시스템이 읽기 전용이면 설치가 실패합니다.

이 글을 따라 하면 진단 도구가 미리 있는지, 지난 시간의 CPU와 디스크 기록이 쌓이는지 확인할 수 있습니다. 예시는 x86-64용 Ubuntu 26.04 LTS와 Debian 13입니다.

## 도구가 있는지는 평소에 확인합니다

꾸러미(package)는 프로그램과 필요한 파일을 묶은 설치 단위입니다. 꾸러미를 받아 오는 서버가 저장소입니다. `dpkg-query -W`는 설치된 꾸러미 목록에서 이름을 찾고, `-f`는 찍을 내용을 정합니다.

서버에서 일반 계정으로 실행합니다. 아래는 tcpdump와 linux-perf가 빠진 서버를 가정한 예시이고, 형식은 dpkg-query 매뉴얼과 [소스](https://github.com/guillemj/dpkg/blob/1.22.22/src/query/main.c#L84-L105)를 따랐습니다.

```console
$ dpkg-query -W -f='${db:Status-Abbrev} ${Package}\n' \
    procps util-linux sysstat iproute2 tcpdump linux-perf \
    bpfcc-tools bpftrace ethtool strace
ii  bpfcc-tools
ii  bpftrace
ii  ethtool
ii  iproute2
ii  procps
ii  strace
ii  sysstat
ii  util-linux
dpkg-query: no packages found matching tcpdump
dpkg-query: no packages found matching linux-perf
```

설치된 꾸러미는 이름순으로 나옵니다. 앞 두 글자가 `ii`면 설치된 것입니다. dpkg가 모르는 이름은 맨 아래에 `no packages found`로 나옵니다. `un`(이름만 앎)이나 `rc`(설정 파일만 남음)도 설치되지 않은 것입니다.

## 장애 중에는 설치가 여러 단계에서 막힙니다

Brendan Gregg는 [Linux Crisis Tools](https://www.brendangregg.com/blog/2024-03-24/linux-crisis-tools.html)에서 진단 도구를 서버에 기본으로 설치해 두라고 권합니다. 장애 중에는 설치부터 막히기 쉽기 때문입니다.

```flow
title: 장애 중에 apt install이 거치는 단계
steps:
  - t: 저장소 연결
    d: DNS나 방화벽이 막으면 시간 초과
    tone: red
  - t: 내려받기
    d: 서버가 느리면 몇 분씩 걸림
    tone: orange
  - t: 디스크에 설치
    d: 읽기 전용 파일 시스템이면 실패
    tone: red
  - t: 진단 시작
    d: 여기까지 와야 원인을 찾기 시작
    tone: green
```

아래 표는 Gregg의 목록에서 고른 꾸러미에 [strace](/posts/strace/)를 더한 것입니다. Ubuntu 26.04와 Debian 13에서 perf는 [linux-perf 꾸러미](https://packages.ubuntu.com/resolute/linux-perf)에 있습니다.

| 꾸러미 | 명령 | 답하는 질문 |
| --- | --- | --- |
| procps | `ps`, `top`, `vmstat` | 누가 CPU와 메모리를 쓰나 |
| util-linux | `dmesg`, `lsblk` | 커널이 남긴 오류, 디스크 목록 |
| sysstat | `iostat`, `mpstat`, `pidstat`, `sar` | 디스크 요청이 밀렸나, CPU마다 얼마나 바쁜가 |
| iproute2 | `ip`, `ss` | 주소, 경로, TCP 연결 상태 |
| tcpdump | `tcpdump` | 패킷이 이 서버까지 오나 |
| linux-perf | `perf` | CPU 시간을 어느 함수가 쓰나 |
| bpfcc-tools | `execsnoop-bpfcc`, `biolatency-bpfcc` 등 | 잠깐 떴다 사라진 프로세스, 디스크 지연 분포 |
| bpftrace | `bpftrace` | 커널 이벤트를 짧은 스크립트로 추적 |
| ethtool | `ethtool` | 랜카드 설정과 오류 카운터 |
| strace | `strace` | 프로세스가 어느 시스템 콜에서 멈췄나 |

[Ubuntu 문서](https://ubuntu.com/server/docs/how-to/debugging/ebpf/)에 따르면 Ubuntu 24.04 LTS부터 서버 설치에는 bpftrace와 bpfcc-tools가 들어갑니다. 둘 다 [eBPF](/posts/ebpf/) 도구입니다. 클라우드 최소 이미지와 LXD 이미지는 예외라서 서버마다 확인합니다.

## 빠진 꾸러미는 평소에 설치합니다

장애가 없는 시간에 서버에서 설치하고 같은 명령으로 확인합니다.

```console
$ sudo apt install tcpdump linux-perf
...
$ dpkg-query -W -f='${db:Status-Abbrev} ${Package}\n' tcpdump linux-perf
ii  linux-perf
ii  tcpdump
```

서버를 이미지로 찍어 늘린다면 이미지를 만드는 단계에도 같은 설치 명령을 넣습니다. 설치를 되돌리려면 같은 서버에서 `sudo apt remove tcpdump linux-perf`를 실행합니다.

## sar로 지난 시간을 보려면 수집을 켜 둡니다

`iostat`은 지금 값을 보여 줍니다. 장애가 끝난 뒤 아까 디스크가 얼마나 바빴는지 보려면 sysstat이 미리 기록해 둬야 합니다.

systemd는 서비스를 시작하고 관리하는 프로그램입니다. sysstat의 systemd 타이머는 [기본 10분마다](https://github.com/sysstat/sysstat/blob/v12.7.7/configure.ac#L639-L647) 기록을 `/var/log/sysstat/`에 하루치 파일로 남깁니다. Ubuntu는 `/etc/default/sysstat`의 `ENABLED`가 `true`일 때만 수집합니다. Debian 13은 설치 스크립트가 이 값에 맞춰 타이머를 켜고 끄므로, 파일만 고치지 말고 아래처럼 켭니다.

새로 설치할 때 Ubuntu는 24.10부터 이 값을 `true`로, Debian 13은 `false`로 넣습니다. Debian 13 서버에서 확인합니다. sar의 메시지는 [sysstat 소스](https://github.com/sysstat/sysstat/blob/v12.7.5/sa_common.c#L1994-L2004)에 있는 문구이고, `sa26`은 26일에 실행한 예시입니다.

```console
$ grep '^ENABLED' /etc/default/sysstat
ENABLED="false"
$ sar
Cannot open /var/log/sysstat/sa26: No such file or directory
Please check if data collecting is enabled
```

같은 서버에서 `sudo dpkg-reconfigure sysstat`를 실행하고 수집을 켤지 묻는 질문에 `Yes`를 고릅니다. 이때 Debian 13의 설치 스크립트가 타이머를 켜고 첫 기록을 남깁니다. 다시 확인한 출력은 설치 스크립트와 sar 매뉴얼의 형식을 따른 예시입니다.

```console
$ grep '^ENABLED' /etc/default/sysstat
ENABLED="true"
$ systemctl is-enabled sysstat-collect.timer
enabled
$ ls /var/log/sysstat/
sa26
```

다음 날에는 `sar -1`로 어제 기록을 봅니다. 수집을 끄려면 같은 명령을 다시 실행하고 `No`를 고릅니다.

## 크고 드물게 쓰는 것은 받는 길을 시험해 둡니다

디버그 정보(debuginfo)는 기계어 주소를 함수 이름과 소스 줄로 바꾸는 자료입니다. Gregg는 합쳐서 약 1GB인 debuginfo가 크기 때문에 기본 설치에서 빠지는 것을 봤다고 적었습니다. 이런 것은 받는 길을 평소에 시험합니다.

`apt-get download`는 꾸러미를 설치하지 않고 현재 폴더에 내려받기만 합니다. 서버의 빈 작업 폴더에서 실행합니다. 디버그 꾸러미를 다른 저장소에서 받는다면 그 저장소의 꾸러미로 시험합니다. 파일 이름은 2026년 12월 26일 Ubuntu 26.04 저장소의 tcpdump 판(4.99.6-1)으로 만든 예시입니다.

```console
$ work=$(mktemp -d) && cd "$work" && apt-get download tcpdump
...
$ ls
tcpdump_4.99.6-1_amd64.deb
```

파일이 생겼다면 저장소까지 가는 길은 열려 있습니다. 끝나면 같은 셸에서 `cd / && rm -r -- "$work"`로 작업 폴더를 지웁니다.

> [!WARNING]
> 내려받기에 성공해도 설치까지 된다는 뜻은 아닙니다. 읽기 전용 파일 시스템 같은 제약은 운영 서버와 같은 이미지로 만든 시험 서버에서 실제로 설치해 봐야 드러납니다.
