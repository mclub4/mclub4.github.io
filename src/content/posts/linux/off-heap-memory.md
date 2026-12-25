---
title: "힙은 512MiB인데 왜 1GiB 파드가 OOMKilled될까"
description: "JVM 힙 바깥의 메모리를 JVM 자체, 다이렉트 버퍼, glibc malloc 아레나의 세 층으로 나누고, 층마다 확인하는 명령과 줄이는 설정을 살펴봅니다."
category: linux
level: 2
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "컨테이너 메모리 한도에는 힙뿐 아니라 메타스페이스, 스레드 스택, 코드 캐시, 다이렉트 버퍼, malloc이 쓴 메모리가 모두 들어갑니다."
  - "JDK 25에서 MaxDirectMemorySize를 주지 않으면 다이렉트 버퍼 한도는 최대 힙 크기와 거의 같습니다. 힙 512MiB에 다이렉트 버퍼까지 차면 둘만으로 1GiB에 닿습니다."
  - "NMT는 JVM이 요청한 메모리만 셉니다. 64비트 glibc가 CPU 수의 8배까지 만드는 malloc 아레나에 남은 빈자리는 NMT에 잡히지 않으며, MALLOC_ARENA_MAX로 아레나 수를 줄일 수 있습니다."
tags: [JVM, NMT, 다이렉트 버퍼, MALLOC_ARENA_MAX, glibc malloc, OOMKilled]
needs: [rss-pss, cgroup-memory, overcommit]
next: [swap-limited, qos-eviction]
sources:
  - { t: "JDK 25 문서, Native Memory Tracking", u: "https://docs.oracle.com/en/java/javase/25/vm/native-memory-tracking.html" }
  - { t: "JDK 25 소스, 다이렉트 버퍼 기본 한도", u: "https://github.com/openjdk/jdk/blob/jdk-25-ga/src/java.base/share/classes/jdk/internal/misc/VM.java#L248-L261" }
  - { t: "Linux 매뉴얼, mallopt(3)의 M_ARENA_MAX와 MALLOC_ARENA_MAX", u: "https://man7.org/linux/man-pages/man3/mallopt.3.html" }
  - { t: "토스 기술 블로그, Reactor Netty Memory Leak 이슈 탐방기", u: "https://toss.tech/article/reactor-netty-memory-leak" }
  - { t: "토스 기술 블로그, Spark Connect on Kubernetes #2", u: "https://toss.tech/article/spark-connect-on-kubernetes-2" }
---

Deployment `api`의 컨테이너는 메모리 한도가 1Gi이고, `JAVA_TOOL_OPTIONS`로 `-Xms512m -Xmx512m`을 줬습니다. 힙 사용량 그래프는 512MiB 아래에서 오르내립니다. 그런데 며칠에 한 번씩 컨테이너가 `OOMKilled`로 다시 시작합니다. 이 글을 따라 하면 힙 밖의 메모리를 세 층으로 나눠, 어느 층이 늘었는지 명령으로 확인할 수 있습니다.

## 1GiB에서 힙을 빼면 512MiB가 남습니다

[컨테이너의 메모리 한도](/posts/cgroup-memory/)는 힙만이 아니라 프로세스가 쓰는 메모리 전체에 걸립니다. JVM은 힙 밖에서도 메모리를 씁니다. 클래스 정보를 담는 메타스페이스, 스레드마다 하나씩 있는 스택, JIT 컴파일러가 만든 기계어를 담는 코드 캐시가 그 예입니다.

다이렉트 버퍼도 힙 밖에 있습니다. 소켓이나 파일과 데이터를 주고받을 때 쓰는 메모리입니다. JDK 25는 `-XX:MaxDirectMemorySize`를 주지 않으면 그 한도를 `Runtime.maxMemory()`, 즉 최대 힙 크기와 거의 같은 값으로 정합니다. Netty도 따로 설정하지 않으면 이 한도를 그대로 씁니다.

```bars
title: 한도 1GiB 컨테이너에서 기본값대로 띄운 JVM
rows:
  - { t: 컨테이너 한도, v: 1024, label: 1024MiB, tone: ink }
  - { t: 최대 힙, v: 512, label: 512MiB, tone: blue }
  - { t: 다이렉트 버퍼 한도, v: 512, label: 약 512MiB, tone: orange }
foot: 메타스페이스, 스레드 스택, 코드 캐시, malloc이 쓴 메모리는 따로 더해집니다.
```

힙 밖의 메모리는 어떤 도구에 보이는지에 따라 세 층으로 나눕니다.

```layers
title: 힙 밖의 메모리 세 층
layers:
  - t: JVM 자신
    d: NMT의 Class, Thread, Code 줄
    items: [메타스페이스, 스레드 스택, 코드 캐시]
  - t: 다이렉트 버퍼
    d: NMT의 Other 줄, 한도는 MaxDirectMemorySize
    tone: orange
  - t: malloc 아레나의 빈자리
    d: NMT에 없음, pmap과 cgroup으로 봄
    tone: red
```

## 첫째 층은 NMT로 봅니다

NMT(Native Memory Tracking)는 JVM이 쓰는 메모리를 용도별로 세는 기능입니다. 기본으로 꺼져 있고, 실행 중에는 켤 수 없습니다. Oracle 문서는 켜면 성능이 5~10% 떨어진다고 적습니다.

내 PC에서 지금 환경 변수를 작업 폴더에 저장하고, 옵션을 더해 파드를 다시 띄웁니다.

```bash
work=$(mktemp -d) &&
kubectl set env deployment/api --list > "$work/env.before" && echo "$work" &&
kubectl set env deployment/api \
  JAVA_TOOL_OPTIONS='-Xms512m -Xmx512m -XX:NativeMemoryTracking=summary' &&
kubectl rollout status deployment/api
```

같은 PC에서 새 파드의 요약을 봅니다. 이미지에 JDK의 `jcmd`가 있고 JVM이 PID 1이라고 가정합니다. JDK 25 소스의 출력 형식을 따른 예시로, 힙 줄의 숫자는 `-Xms`와 `-Xmx`로 정해집니다.

```console
$ kubectl exec deploy/api -- jcmd 1 VM.native_memory summary scale=MB
1:

Native Memory Tracking:
...
-                 Java Heap (reserved=512MB, committed=512MB)
                            (mmap: reserved=512MB, committed=512MB, at peak)
...
```

`committed`가 실제로 받은 메모리이고, MB는 1,048,576바이트입니다. 힙 아래 줄 가운데 넷을 봅니다.

| NMT 줄 | 담긴 것 |
| --- | --- |
| `Class` | 메타스페이스. 기본 한도가 없습니다 |
| `Thread` | 스레드 스택. Linux/x64에서는 스레드마다 기본 1,024KB를 예약합니다 |
| `Code` | 코드 캐시. 기본 최대 240MB입니다 |
| `Other` | `ByteBuffer.allocateDirect` 등으로 만든 다이렉트 버퍼 |

어느 줄이 늘었는지는 두 시점을 비교해야 보입니다. 같은 PC에서 `jcmd 1 VM.native_memory baseline`으로 기준을 남깁니다. 몇 시간 뒤 `jcmd 1 VM.native_memory summary.diff scale=MB`를 실행하면 줄마다 늘어난 양이 `+`로 붙습니다.

## 둘째 층은 release하지 않은 버퍼입니다

`Other`가 계속 늘면 다이렉트 버퍼를 돌려주지 않는 코드를 의심합니다. Netty의 `ByteBuf`는 참조 카운트로 관리합니다. 쓰는 쪽이 `release()`를 불러 카운트가 0이 돼야 메모리가 풀로 돌아갑니다.

토스 기술 블로그의 [Reactor Netty 분석 글](https://toss.tech/article/reactor-netty-memory-leak)이 이 경우입니다. 취소된 요청의 응답 본문이 release되지 않았고, 힙은 그대로인데 다이렉트 버퍼가 계속 늘었습니다. Netty는 이런 버퍼를 일부 표본으로 추적해 `LEAK: ByteBuf.release() was not called before it's garbage-collected.`로 시작하는 로그를 남깁니다.

누수를 고친 뒤에도 한도를 직접 정해 둡니다. 다이렉트 버퍼에 128MiB를 주면 `1,024 - 512 - 128 = 384`MiB가 첫째 층과 셋째 층의 몫입니다. NMT에서 `Class`, `Thread`, `Code`, `GC` 줄의 `committed`를 더한 값과 견줘 여유가 있는지 봅니다.

다이렉트 버퍼가 이 한도에 닿으면 JVM이 `OutOfMemoryError`를 던지고, 메시지에 `direct buffer memory`(JDK)나 `direct memory`(Netty)가 들어갑니다. 컨테이너 한도보다 먼저 닿게 해 두면 커널이 프로세스를 끝내는 대신 원인이 로그에 남습니다.

내 PC에서 옵션을 더하고 확인합니다. 마지막 출력은 JDK 25 소스의 형식에 128MiB와 512MiB를 바이트로 넣은 예시입니다.

```console
$ opts='-Xms512m -Xmx512m -XX:MaxDirectMemorySize=128m -XX:NativeMemoryTracking=summary'
$ kubectl set env deployment/api JAVA_TOOL_OPTIONS="$opts"
deployment.apps/api env updated
$ kubectl rollout status deployment/api
deployment "api" successfully rolled out
$ kubectl exec deploy/api -- jcmd 1 VM.flags | tr ' ' '\n' | grep -E 'MaxDirect|MaxHeap'
-XX:MaxDirectMemorySize=134217728
-XX:MaxHeapSize=536870912
```

## 셋째 층은 NMT에도 잡히지 않습니다

JVM의 스레드는 C 라이브러리 glibc의 `malloc`으로도 메모리를 받습니다. glibc는 스레드끼리 잠금을 두고 다투지 않게 아레나라는 할당 영역을 여러 개 둡니다. glibc 2.43 소스를 보면 64비트에서 아레나는 CPU 수의 8배까지 생깁니다. 이 CPU 수는 `/sys/devices/system/cpu/online`에서 읽습니다. 2.35~2.38은 프로세스의 CPU affinity로 셉니다. 컨테이너의 CPU 한도가 2여도 노드에 CPU가 32개 있으면 아레나는 256개까지 생길 수 있습니다.

한 아레나에서 해제된 메모리는 다른 아레나가 바로 쓰기 어려워, 그 빈자리가 프로세스 메모리로 남습니다. NMT는 JVM이 요청한 크기만 세므로 이 빈자리를 보여 주지 못합니다. JVM 밖의 네이티브 라이브러리가 할당한 메모리도 NMT는 추적하지 않습니다.

같은 블로그의 [Spark 드라이버 운영 글](https://toss.tech/article/spark-connect-on-kubernetes-2)에 이 경우의 숫자가 있습니다. 힙을 8GiB로 고정하고 미리 채운(`AlwaysPreTouch`) 뒤 잰 cgroup의 익명 메모리입니다.

| 조건 | 관측 구간 | 익명 메모리 |
| --- | --- | --- |
| 기본 아레나 수 | 기동 6시간 → 72시간 | 9.26GiB → 10.5GiB 넘음 |
| `MALLOC_ARENA_MAX=2` | 기동 4시간 → 72시간 | 9.06GiB 유지 |

GC 뒤 힙 사용량은 약 0.43GiB였고, NMT가 보여 준 변화로도 증가를 설명하기 어려웠다고 합니다.

[프로세스의 메모리 지도](/posts/rss-pss/)에서는 아레나가 보입니다. glibc는 64비트에서 아레나 영역을 64MiB씩 예약하고, 쓰는 부분만 읽기·쓰기 권한으로 엽니다. 그래서 읽기·쓰기 영역과 막아 둔 영역이 붙어 나오고, 둘을 더하면 64MiB(65,536KiB)입니다.

파드가 뜬 노드에서 JVM의 PID를 찾습니다. 같은 노드에 `api` 컨테이너가 하나만 있다고 가정합니다.

```bash
pid=$(sudo crictl inspect --output go-template --template '{{.info.pid}}' \
  "$(sudo crictl ps --name '^api$' -q)")
```

같은 셸에서 `pmap` 출력 가운데 이런 짝만 고르는 함수를 만듭니다.

```bash
arena_pairs() {
  sudo pmap "$1" | awk 'p && $3 == "-----" && n + $2 == 65536 {print p; print}
    {p = ($3 == "rw---" && $5 == "anon") ? $0 : ""; n = $2 + 0}'
}
```

같은 셸에서 실행합니다. 아래는 procps 소스의 `pmap` 출력 형식에 glibc 소스로 계산한 크기를 넣은 예시이고, 주소는 지어낸 값입니다.

```console
$ arena_pairs "$pid"
00007f3c18000000    132K rw---   [ anon ]
00007f3c18021000  65404K -----   [ anon ]
```

작은 요청으로 새 아레나가 생기면 glibc는 기본 여유분 128KiB에 관리 정보를 더해 페이지 단위로 올린 132KiB를 엽니다. 나머지 65,404KiB는 아직 쓸 수 없게 막아 둔 예약입니다. 시간이 지나며 이런 짝이 늘거나 위쪽 줄이 커지면 아레나가 쥔 메모리가 늘어난 것입니다.

내 PC에서 아레나 수를 줄입니다. 아레나가 적으면 스레드가 잠금을 기다리는 일이 늘 수 있어 응답 시간도 함께 봅니다. 앞의 글은 운영에서 `max(4, CPU 코어 수)`를 골랐습니다.

```console
$ kubectl set env deployment/api MALLOC_ARENA_MAX=2
deployment.apps/api env updated
$ kubectl rollout status deployment/api
deployment "api" successfully rolled out
$ kubectl exec deploy/api -- printenv MALLOC_ARENA_MAX
2
```

효과는 며칠 동안 [익명 메모리(`anon`)](/posts/cgroup-memory/)가 평평한지로 판단합니다. 노드에서 앞의 명령으로 새 파드의 `pid`를 구하고, 같은 셸에서 컨테이너 cgroup의 `anon` 값(바이트)을 매일 같은 시각에 기록합니다.

```bash
cg=/sys/fs/cgroup$(awk -F: '$1 == "0" {print $3}' /proc/"$pid"/cgroup) &&
grep '^anon ' "$cg/memory.stat"
```

확인이 끝나면 내 PC에서 `JAVA_TOOL_OPTIONS`의 NMT 옵션을 뺍니다. 처음 상태로 되돌리려면 `$work/env.before`의 값을 다시 넣고, 그 파일에 없던 `MALLOC_ARENA_MAX`는 `kubectl set env deployment/api MALLOC_ARENA_MAX-`로 지웁니다. 둘 다 파드를 새로 띄웁니다. 끝나면 `rm -r -- "$work"`로 작업 폴더를 지웁니다.
