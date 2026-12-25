---
title: "컨테이너 안에서 본 load average는 누구의 숫자일까"
description: "컨테이너 안의 /proc/loadavg는 노드 전체의 값입니다. 이 값을 보고 주기적 GC를 미루는 G1을 재현하고 고칩니다."
category: linux
level: 2
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "LXCFS 같은 도구를 쓰지 않으면 컨테이너 안에서 읽은 /proc/loadavg와 getloadavg()의 load average는 노드 전체의 값입니다. 컨테이너가 한가해도 노드가 바쁘면 숫자가 큽니다."
  - "G1은 주기적 GC를 켜고 G1PeriodicGCSystemLoadThreshold를 0보다 크게 두면, 노드의 1분 load average가 이 값을 넘을 때 주기적 GC를 건너뜁니다."
  - "컨테이너 자신이 CPU를 기다리는지는 cgroup v2의 cpu.pressure와 cpu.stat으로 봅니다."
tags: [load average, 컨테이너, cgroup v2, G1 GC, PSI, getloadavg]
needs: [load-average, container-is-a-process, cgroup-memory]
next: [cpu-throttling, use-method]
sources:
  - { t: "Linux 매뉴얼: proc_loadavg(5)", u: "https://man7.org/linux/man-pages/man5/proc_loadavg.5.html" }
  - { t: "OpenJDK jdk-21+35 소스, G1 주기적 GC 옵션과 기본값", u: "https://raw.githubusercontent.com/openjdk/jdk/jdk-21%2B35/src/hotspot/share/gc/g1/g1_globals.hpp" }
  - { t: "OpenJDK jdk-21+35 소스, 주기적 GC를 건너뛰는 조건", u: "https://github.com/openjdk/jdk/blob/jdk-21%2B35/src/hotspot/share/gc/g1/g1PeriodicGCTask.cpp" }
  - { t: "JEP 346, Promptly Return Unused Committed Memory from G1", u: "https://openjdk.org/jeps/346" }
  - { t: "토스 기술 블로그, Apache Flink + RocksDB 튜닝", u: "https://toss.tech/article/flink-realtime-frequency-capping" }
---

여러 파드가 함께 쓰는 쿠버네티스 노드에서 Java 앱이 밤새 한가합니다. 앱이 쓰는 CPU는 거의 0입니다. 그런데 한가할 때 돌아야 할 주기적 GC가 돌지 않아 힙 메모리가 운영체제로 돌아가지 않습니다.

[토스의 Flink 운영기](https://toss.tech/article/flink-realtime-frequency-capping)는 G1 GC가 노드 전체의 부하를 보고 GC를 미뤘다고 설명합니다. 이 글을 읽으면 컨테이너 안의 load average가 누구의 값인지 확인하고, 같은 증상을 Docker로 재현해 고칠 수 있습니다.

## 안에서 읽어도 노드의 숫자가 나옵니다

cgroup v2를 쓰는 리눅스 시험 서버에서 Docker로 실습합니다. 서버의 Bash에서 빈 작업 폴더를 만들고 아래 내용을 `Idle.java`로 저장합니다. 아무것도 하지 않고 잠만 자는 프로그램입니다.

```bash
work=$(mktemp -d) && cd "$work" &&
cat > Idle.java <<'EOF'
public class Idle {
    public static void main(String[] args) throws Exception {
        Thread.sleep(Long.MAX_VALUE);
    }
}
EOF
```

같은 폴더에서 이 프로그램을 CPU 한 개로 제한한 컨테이너에 띄웁니다. 주기적 GC는 10초마다, 부하 기준은 2로 둡니다. CPU가 하나면 JDK가 G1을 고르지 않으므로 `-XX:+UseG1GC`를 적습니다. 같은 이름의 컨테이너가 있으면 `docker run`이 실패하고 멈춥니다.

```bash
docker run -d --name g1-lab --cpus 1 -v "$work":/work:ro -w /work \
  eclipse-temurin:25-jdk java -XX:+UseG1GC \
  -XX:G1PeriodicGCInterval=10000 -XX:G1PeriodicGCSystemLoadThreshold=2 \
  -Xlog:gc,gc+periodic=debug Idle.java
```

이번에는 서버에서 다른 컨테이너를 띄워 계산만 하는 반복문 4개를 5분 동안 돌립니다. 이웃 파드가 바쁜 상황을 흉내 냅니다.

```bash
docker run -d --rm --name load-lab debian:bookworm-slim sh -c \
  'for i in 1 2 3 4; do timeout 300 sh -c "while :; do :; done" & done; wait'
```

서버에서 `/proc/loadavg`의 앞 세 칸을 읽고, `g1-lab` 안에서도 같은 칸을 읽어 비교합니다. 이 글의 출력은 실행해 얻은 값이 아니라 커널·JDK 소스와 문서에 맞춰 예상한 값입니다.

```console
$ host=$(cut -d' ' -f1-3 /proc/loadavg)
$ ctr=$(docker exec g1-lab cut -d' ' -f1-3 /proc/loadavg)
$ [ "$host" = "$ctr" ] && echo 같음
같음
```

커널은 약 5초마다 값을 갱신합니다. 두 번 읽는 사이에 갱신되면 드물게 다를 수 있으니 다시 실행합니다. `g1-lab`은 잠만 자는데도 두 값 모두 `load-lab`의 반복문 4개를 세어 함께 오릅니다.

## 커널은 load average를 하나만 셉니다

[proc_loadavg(5)](https://man7.org/linux/man-pages/man5/proc_loadavg.5.html)는 앞 세 칸을 시스템의 실행 대기열(R)과 디스크 대기(D) 작업 수의 평균이라고 설명합니다. 무엇을 세는지는 [load average 글](/posts/load-average/)에 있습니다. [리눅스 6.12 소스](https://github.com/torvalds/linux/blob/v6.12/kernel/sched/loadavg.c#L60)에서 이 평균은 `avenrun[3]` 배열 하나에만 있습니다. 네임스페이스나 cgroup마다 따로 두지 않습니다.

[`/proc/loadavg`](https://github.com/torvalds/linux/blob/v6.12/fs/proc/loadavg.c)와 `sysinfo(2)`는 둘 다 이 배열을 읽습니다. 다섯째 칸인 마지막 PID만 읽는 프로세스의 PID 네임스페이스를 따릅니다. JVM은 리눅스에서 [C 라이브러리의 `getloadavg()`](https://github.com/openjdk/jdk/blob/jdk-21%2B35/src/hotspot/os/linux/os_linux.cpp#L5216-L5218)를 부릅니다. [glibc 2.43의 이 함수](https://sourceware.org/git/?p=glibc.git;a=blob;f=sysdeps/unix/sysv/linux/getloadavg.c;hb=glibc-2.43)는 `sysinfo(2)`의 값을 돌려줍니다. 2.34까지는 `/proc/loadavg`를 읽었습니다. LXCFS를 마운트하면 `/proc/loadavg`를 컨테이너의 값으로 바꿔 보여 줄 수 있습니다. 그래도 glibc 2.35 이상의 `getloadavg()`는 이 파일 대신 시스템 호출을 쓰므로 JVM은 노드의 값을 받습니다.

```flow
title: G1이 부하를 읽는 길
steps:
  - G1 주기적 GC | 10초마다 조건을 봄
  - { t: "os::loadavg()", d: HotSpot의 리눅스 구현 }
  - { t: "getloadavg()", d: "glibc 2.43은 sysinfo(2)를 씀" }
  - t: 커널 avenrun
    d: 노드에 하나뿐인 평균
    tone: red
```

## G1은 노드가 바쁘면 GC를 건너뜁니다

주기적 GC는 [JEP 346](https://openjdk.org/jeps/346)으로 JDK 12에 들어왔습니다. 한가한 동안 GC를 돌려 남는 힙을 운영체제에 돌려주는 기능입니다. JDK 21과 25 소스에서 두 옵션의 기본값은 모두 0입니다. `G1PeriodicGCInterval`이 0이면 주기적 GC가 꺼져 있습니다. `G1PeriodicGCSystemLoadThreshold`가 0이면 부하를 보지 않습니다. 운영기는 이 동작을 G1의 기본 동작처럼 적었지만, 두 옵션을 모두 0보다 크게 둔 경우에만 생깁니다.

[`g1PeriodicGCTask.cpp`](https://github.com/openjdk/jdk/blob/jdk-21%2B35/src/hotspot/share/gc/g1/g1PeriodicGCTask.cpp#L56-L63)는 기준이 0보다 크면 1분 평균과 비교합니다. 평균이 더 크면 이번 GC를 건너뛰고 디버그 로그를 남깁니다. JEP 346은 이 값을 컨테이너 같은 JVM 호스트의 부하라고 적었지만, 컨테이너 안에서 읽어도 노드의 값입니다.

반복문을 시작하고 2분쯤 지나 서버에서 `g1-lab`의 최근 30초 로그를 봅니다. 한가한 서버에서 작업 4개가 2분 동안 줄곧 돌면 1분 평균은 4 × (1 − e^(−2)) ≈ 3.46입니다. 아래는 이 계산을 소스의 로그 형식에 넣은 예시입니다.

```console
$ docker logs --since 30s g1-lab 2>&1 | grep -o 'Load .*Skipping\.' | tail -1
Load 3.46 is higher than threshold 2.00. Skipping.
```

## 실행 중인 JVM에서 바로 바꿉니다

두 옵션은 실행 중에 바꿀 수 있는 `manageable` 옵션입니다. 바꾸기 전에 지금 값을 작업 폴더에 저장합니다. 서버의 같은 셸에서 실행합니다.

```console
$ docker exec g1-lab jcmd 1 VM.flags -all |
  awk '/G1PeriodicGC(Interval|SystemLoadThreshold) / {print $2, $4}' | tee before.txt
G1PeriodicGCInterval 10000
G1PeriodicGCSystemLoadThreshold 2.000000
```

컨테이너 안에서 `java`가 PID 1입니다. 부하 기준을 0으로 바꿔 검사를 끕니다. `jcmd`는 대상 PID를 먼저 찍고, 출력이 없는 명령이 성공하면 [다음 줄](https://github.com/openjdk/jdk/blob/jdk-25-ga/src/jdk.jcmd/share/classes/sun/tools/jcmd/JCmd.java#L126-L128)을 찍습니다.

```console
$ docker exec g1-lab jcmd 1 VM.set_flag G1PeriodicGCSystemLoadThreshold 0
1:
Command executed successfully
```

서버의 같은 셸에서 15초를 기다린 뒤 그동안의 로그만 봅니다. 출력은 JEP 346에 나온 로그 형식입니다. 괄호 안의 단계는 힙 상태에 따라 `Mixed` 등으로 바뀔 수 있습니다.

```console
$ sleep 15; docker logs --since 15s g1-lab 2>&1 |
  grep -o 'Pause Young ([^)]*) (G1 Periodic Collection)' | tail -1
Pause Young (Concurrent Start) (G1 Periodic Collection)
```

되돌릴 때는 `before.txt`에 적힌 값을 넣어 `docker exec g1-lab jcmd 1 VM.set_flag G1PeriodicGCSystemLoadThreshold 2`를 실행합니다. 이렇게 바꾼 값은 JVM을 다시 시작하면 사라집니다. 계속 쓰려면 JVM 옵션에 `-XX:G1PeriodicGCSystemLoadThreshold=0`을 적습니다. 앞의 운영기도 주기 30초에 부하 검사 0을 넣어 고쳤습니다. 원문에는 옵션이 `G1PeriodicGCSysloadThreshold`로 적혀 있지만 소스의 이름은 `G1PeriodicGCSystemLoadThreshold`입니다.

두 옵션을 모두 빼면 기본값 0으로 돌아가 주기적 GC 자체가 꺼집니다.

## 컨테이너의 부하는 cgroup에서 봅니다

`--cgroupns=private`이 기본인 cgroup v2의 Docker에서는 컨테이너 안의 `/sys/fs/cgroup`이 그 컨테이너의 그룹입니다. [PSI 문서](https://docs.kernel.org/accounting/psi.html)에 따르면 그룹마다 `cpu.pressure`가 있습니다. 같은 셸에서 `g1-lab`의 CPU 대기를 봅니다. 형식은 PSI 문서를 따랐고, 잠만 자는 컨테이너라 0.00에 가까운 값을 예로 들었습니다.

```console
$ docker exec g1-lab awk '{print $1, $2}' /sys/fs/cgroup/cpu.pressure
some avg10=0.00
full avg10=0.00
```

`/proc/pressure/cpu`는 LXCFS를 마운트하지 않았다면 컨테이너 안에서 읽어도 노드 전체의 값입니다. 커널이 [시스템 전체의 집계](https://github.com/torvalds/linux/blob/v6.12/kernel/sched/psi.c#L1501-L1504)를 보여 주기 때문입니다.

```compare
title: 어느 파일이 누구의 값일까
panels:
  - t: 노드 전체
    tone: orange
    list:
      - "`/proc/loadavg`, `uptime`"
      - "`getloadavg()`, `sysinfo(2)`"
      - "`/proc/pressure/cpu`"
  - t: 컨테이너 자신
    tone: green
    list:
      - "`/sys/fs/cgroup/cpu.pressure`"
      - "`/sys/fs/cgroup/cpu.stat`"
    note: 컨테이너 안에서 읽을 때는 cgroup 네임스페이스가 따로여야 합니다.
```

CPU 한도에 걸려 기다린 주기는 `cpu.stat`의 `nr_throttled`로 셉니다. 읽는 법은 [CPU throttling 글](/posts/cpu-throttling/)에 있습니다. 모니터링 에이전트의 경보나 자동 조정 로직이 load average로 한가한지 판단한다면 같은 함정에 빠집니다.

실습이 끝나면 서버에서 `docker rm -f g1-lab load-lab`으로 두 컨테이너를 지웁니다. `load-lab`은 5분이 지나면 스스로 지워지므로 없다는 오류가 나도 괜찮습니다. 이어서 `cd / && rm -r -- "$work"`로 작업 폴더를 지웁니다.
