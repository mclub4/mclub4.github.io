---
title: "가상 스레드가 수천 개인데 왜 요청을 하나도 못 받을까"
description: "JDK 21에서 synchronized 안에서 기다리는 가상 스레드가 carrier를 모두 붙잡아 서버가 멈추는 과정을 재현하고 고칩니다."
category: cs
level: 3
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "JDK 21에서 가상 스레드가 synchronized 안에서 기다리면 carrier에 고정됩니다. 고정된 가상 스레드가 carrier 수만큼 쌓이면 다른 가상 스레드는 하나도 실행되지 못합니다."
  - "carrier가 모두 고정된 채 기다리는 잠금의 차례가 고정되지 않은 가상 스레드에게 가면, 그 스레드는 탈 carrier가 없어 잠금을 가져가지 못하고 서버 전체가 멈춥니다."
  - "JDK 21에서는 그 synchronized를 ReentrantLock으로 바꿉니다. JEP 491이 들어간 JDK 24부터는 synchronized 안에서 기다려도 carrier를 놓습니다."
tags: [가상 스레드, virtual thread, pinning, synchronized, ReentrantLock, JDK 21]
needs: [concurrent-hashmap, epoll, littles-law]
next: [off-heap-memory, pool-nesting]
sources:
  - { t: "Netflix 기술 블로그, Java 21 Virtual Threads - Dude, Where's My Lock?", u: "https://netflixtechblog.com/java-21-virtual-threads-dude-wheres-my-lock-3052540e231d" }
  - { t: "JEP 444, Virtual Threads (JDK 21)", u: "https://openjdk.org/jeps/444" }
  - { t: "JEP 491, Synchronize Virtual Threads without Pinning (JDK 24)", u: "https://openjdk.org/jeps/491" }
  - { t: "OpenJDK jdk-21-ga 소스, VirtualThread.java", u: "https://github.com/openjdk/jdk/blob/jdk-21-ga/src/java.base/share/classes/java/lang/VirtualThread.java" }
  - { t: "토스페이먼츠 기술 블로그, Feign 코드 분석과 서버 성능 개선", u: "https://toss.tech/article/engineering-note-3" }
---

vCPU가 4개인 서버에서 Java 21 웹 애플리케이션이 갑자기 응답을 멈춥니다. JVM 프로세스는 살아 있고, 스레드 덤프에는 하는 일이 없는 것처럼 보입니다. 그런데 `CLOSE_WAIT` 상태의 소켓이 계속 늘어납니다. 클라이언트는 기다리다 연결을 끊었는데, 서버는 그 연결을 읽지도 닫지도 못했다는 뜻입니다.

[Netflix의 사고 보고서](https://netflixtechblog.com/java-21-virtual-threads-dude-wheres-my-lock-3052540e231d)에 나온 증상입니다. 이 글을 끝까지 읽으면 같은 멈춤을 작은 프로그램으로 재현하고, 스레드 덤프에서 원인을 찾고, 고친 결과까지 확인할 수 있습니다.

## 가상 스레드는 carrier를 빌려 탑니다

가상 스레드(virtual thread)는 JVM이 관리하는 가벼운 스레드입니다. 운영체제(OS) 스레드 하나에 가상 스레드 하나를 붙여 두지 않습니다. 많은 가상 스레드가 적은 수의 OS 스레드를 번갈아 씁니다. 이런 방식을 M:N 모델이라고 합니다.

가상 스레드를 실제로 실행하는 OS 스레드를 carrier라고 합니다. [JEP 444](https://openjdk.org/jeps/444)에 따르면 carrier는 `ForkJoinPool` 하나에 모여 있습니다. 기본 개수는 JVM이 보는 CPU 수입니다. vCPU가 4개면 carrier도 4개입니다.

가상 스레드가 소켓을 읽거나 잠금을 기다리면 보통 carrier에서 내려옵니다(unmount). 비워진 carrier는 다른 가상 스레드를 태웁니다. 그래서 carrier 4개로 요청 수천 건을 기다릴 수 있습니다. [epoll](/posts/epoll/)이 스레드 하나로 연결 여러 개를 지켜보는 것과 같은 목적입니다.

예외가 있습니다. JDK 21에서는 `synchronized` 블록이나 메서드 안에서 기다리면 가상 스레드가 내려오지 못합니다. 이것을 고정(pinning)이라고 합니다. JEP 444에 따르면 고정된 만큼 carrier를 더 만들지도 않습니다.

## 잠금은 비었는데 아무도 가져가지 못합니다

앞의 보고서에 나온 서버에서는 가상 스레드 네 개가 `synchronized` 블록 안에서 같은 `ReentrantLock`을 기다렸습니다. 넷 다 고정되어 carrier 4개를 모두 차지했습니다.

잠금을 쥐고 있던 스레드가 잠금을 풀자 대기열 맨 앞의 다섯째 가상 스레드가 깨어났습니다. 이 스레드는 `synchronized` 밖에서 기다렸으므로 고정되지 않았습니다. 깨어난 가상 스레드는 carrier에 올라야 잠금을 가져갈 수 있습니다. 그런데 빈 carrier가 없습니다.

```map
title: carrier 4개가 모두 고정되면
size: [12, 6.6]
groups:
  - { t: "carrier 4개 (ForkJoinPool)", x: 0, y: 0, w: 6.4, h: 6.6, tone: red }
nodes:
  - { id: c1, x: 0.4, y: 0.9, w: 2.7, h: 1.4, t: carrier 1, d: 고정된 VT가 대기, tone: red }
  - { id: c2, x: 3.4, y: 0.9, w: 2.7, h: 1.4, t: carrier 2, d: 고정된 VT가 대기, tone: red }
  - { id: c3, x: 0.4, y: 3.2, w: 2.7, h: 1.4, t: carrier 3, d: 고정된 VT가 대기, tone: red }
  - { id: c4, x: 3.4, y: 3.2, w: 2.7, h: 1.4, t: carrier 4, d: 고정된 VT가 대기, tone: red }
  - { id: lock, x: 8.4, y: 0.6, w: 3.4, h: 1.6, t: ReentrantLock, d: 주인 없음, tone: blue }
  - { id: vt5, x: 8.4, y: 3.6, w: 3.4, h: 1.8, t: 다섯째 VT, d: 깨어났지만 carrier 없음, tone: orange }
edges:
  - { from: lock, to: vt5, t: 차례 }
  - { from: vt5, to: c4, dash: true, tone: orange }
foot: 고정된 넷은 잠금을 받기 전에는 carrier를 놓지 않고, 다섯째는 carrier가 있어야 잠금을 받습니다.
```

고정된 넷은 잠금을 얻어야 carrier를 놓습니다. 다섯째는 carrier가 있어야 잠금을 얻습니다. 보고서는 이것을 잠금 하나와 허가 네 개짜리 세마포어 사이의 교착 상태라고 설명합니다. 그사이 새 요청마다 가상 스레드가 생기지만 한 번도 실행되지 못합니다. 보고서의 덤프에는 스택이 빈 가상 스레드가 수천 개 있었고, 그 수가 `CLOSE_WAIT` 소켓 수와 비슷했습니다.

## carrier 하나로 재현합니다

JDK 21이 설치된 시험용 PC의 터미널에서 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work"
```

같은 폴더에 아래 코드를 `Pin.java`로 저장합니다. `main`이 먼저 잠금을 쥡니다. `free`는 고정되지 않은 채 잠금을 기다리고, `pinned`는 `synchronized` 안에서 같은 잠금을 기다립니다. `Thread.sleep(200)`은 두 가상 스레드가 이 순서로 줄을 서게 합니다.

```java
import java.time.Duration;
import java.util.concurrent.locks.ReentrantLock;

public class Pin {
    static final ReentrantLock LOCK = new ReentrantLock();
    static final Object MONITOR = new Object();

    static void free() {
        LOCK.lock();
        LOCK.unlock();
    }

    static void pinned() {
        synchronized (MONITOR) {
            LOCK.lock();
            LOCK.unlock();
        }
    }

    public static void main(String[] args) throws Exception {
        LOCK.lock();
        Thread a = Thread.ofVirtual().name("free").start(Pin::free);
        Thread.sleep(200);
        Thread b = Thread.ofVirtual().name("pinned").start(Pin::pinned);
        Thread.sleep(200);
        LOCK.unlock();
        System.out.println("free 끝남: " + a.join(Duration.ofSeconds(2)));
        System.out.println("pinned 끝남: " + b.join(Duration.ofSeconds(2)));
    }
}
```

`jdk.virtualThreadScheduler.parallelism=1`로 carrier를 하나만 둡니다. `jdk.tracePinnedThreads=short`는 JDK 21에서 가상 스레드가 고정된 채 기다릴 때 그 자리의 스택을 출력합니다.

같은 폴더에서 컴파일하고 실행합니다. 아래는 JEP 444의 설명과 JDK 21 소스의 출력 형식에 맞춰 예상한 출력입니다. 4초쯤 뒤에 끝납니다.

```console
$ javac Pin.java
$ java -Djdk.virtualThreadScheduler.parallelism=1 -Djdk.tracePinnedThreads=short Pin |
  grep -E 'monitors|끝남'
    Pin.pinned(Pin.java:15) <== monitors:1
free 끝남: false
pinned 끝남: false
```

첫 줄은 15번째 줄의 `LOCK.lock()`에서 모니터 하나를 쥔 채 기다렸다는 뜻입니다. `main`이 잠금을 풀자 맨 앞의 `free`가 깨어났지만 하나뿐인 carrier는 `pinned`가 차지하고 있습니다. 그래서 2초씩 기다려도 둘 다 끝나지 않습니다. 가상 스레드는 데몬 스레드라서 `main`이 끝나면 프로그램도 끝납니다.

## 운영 서버에서는 덤프로 셉니다

`jstack`이 보여 주는 기존 스레드 덤프에는 가상 스레드가 들어 있지 않습니다. JDK 21에서는 `jcmd`의 `Thread.dump_to_file`로 가상 스레드까지 받습니다. JVM은 이미 있는 파일을 덮어쓰지 않으므로 새 폴더에 받습니다.

서버에서 JVM과 같은 계정으로 아래 명령을 실행합니다. `<pid>`에는 `jcmd`를 인자 없이 실행해 찾은 프로세스 번호를 넣습니다.

```bash
dump=$(mktemp -d) && cd "$dump" &&
jcmd <pid> Thread.dump_to_file "$dump/threads.txt" &&
grep -c 'VirtualThread.parkOnCarrierThread' threads.txt
```

`VirtualThread.parkOnCarrierThread`는 JDK 21에서 고정된 가상 스레드가 carrier째로 잠드는 메서드입니다. 앞의 보고서에 실린 덤프에도 이 줄이 고정된 가상 스레드 넷의 스택에 있었습니다. 마지막 명령이 센 수가 carrier 수와 같다면 다른 가상 스레드가 탈 자리가 없습니다.

JDK 21의 이 덤프에는 스레드 상태와 잠금 정보가 없습니다. 같은 명령으로 받은 JDK 25의 덤프에는 `WAITING` 같은 상태와 `- parking to wait for` 줄이 함께 나옵니다([JDK 25 소스](https://github.com/openjdk/jdk/blob/jdk-25-ga/src/java.base/share/classes/jdk/internal/vm/ThreadDumper.java)).

JDK Flight Recorder의 `jdk.VirtualThreadPinned` 이벤트도 고정을 알려 줍니다. JEP 444에 따르면 기본으로 켜져 있고 20ms 넘게 고정된 경우만 기록합니다. 다만 [JDK 21 소스](https://github.com/openjdk/jdk/blob/jdk-21-ga/src/java.base/share/classes/java/lang/VirtualThread.java#L658-L692)는 고정이 풀린 뒤에 이벤트를 기록합니다. 위의 재현처럼 완전히 멈추면 남지 않으므로 덤프도 받습니다.

## 플랫폼 스레드라면 느려질 뿐입니다

carrier가 아닌 일반 OS 스레드를 플랫폼 스레드라고 합니다. [토스페이먼츠의 성능 개선기](https://toss.tech/article/engineering-note-3)에서는 JDK 11의 `HttpURLConnection`을 쓰는 플랫폼 스레드들이 한 줄로 섰습니다. 모든 연결이 함께 쓰는 `KeepAliveCache`의 `put`이 [`synchronized` 메서드](https://github.com/openjdk/jdk/blob/jdk-11%2B28/src/java.base/share/classes/sun/net/www/http/KeepAliveCache.java#L88)였기 때문입니다.

이때 `jstack` 덤프에서 기다리는 스레드는 `BLOCKED (on object monitor)` 상태입니다. 그 아래에는 `- waiting to lock <주소> (a sun.net.www.http.KeepAliveCache)`가 찍힙니다. 서버에서 아래 명령으로 잠금별로 기다리는 스레드 수를 셉니다.

```bash
jstack <pid> | grep -o 'waiting to lock <[^>]*> (a [^)]*)' | sort | uniq -c | sort -rn
```

맨 앞의 숫자가 같은 잠금을 기다리는 스레드 수입니다. 같은 주소에 `- locked`가 찍힌 스레드가 잠금을 쥔 쪽입니다. 반면 외부 응답을 기다리는 스레드는 JDK 11에서 `RUNNABLE` 상태로 `socketRead0`에 머뭅니다. 그래서 `BLOCKED` 스레드를 세면 외부 응답 대기와 섞지 않고 `synchronized` 경합만 볼 수 있습니다.

플랫폼 스레드는 각자 OS 스레드를 가지므로 잠금을 쥔 스레드가 계속 실행됩니다. 고정된 가상 스레드는 기다리는 동안에도 carrier를 붙잡습니다. 그래서 같은 경합이 멈춤으로 바뀔 수 있습니다.

## synchronized를 ReentrantLock으로 바꿉니다

JEP 444는 자주 실행되면서 오래 기다릴 수 있는 `synchronized`를 `ReentrantLock`으로 바꾸라고 권합니다. `ReentrantLock`으로 기다리는 가상 스레드는 carrier에서 내려옵니다. 시작할 때만 한 번 도는 코드나 메모리만 다루는 짧은 코드는 바꾸지 않아도 됩니다.

같은 폴더의 `Pin.java`에서 `pinned()`를 아래처럼 바꿉니다. 맨 위 필드 줄 아래에는 `static final ReentrantLock OUTER = new ReentrantLock();`을 더합니다.

```java
    static void pinned() {
        OUTER.lock();
        try {
            LOCK.lock();
            LOCK.unlock();
        } finally {
            OUTER.unlock();
        }
    }
```

같은 폴더에서 다시 컴파일하고 실행합니다. 이번에는 `pinned`가 carrier에서 내려오므로 `free`가 잠금을 받고 끝납니다. 아래는 JEP 444의 설명에 따라 예상한 출력입니다.

```console
$ javac Pin.java
$ java -Djdk.virtualThreadScheduler.parallelism=1 Pin
free 끝남: true
pinned 끝남: true
```

```compare
title: 고정된 채 기다리는지에 따라
panels:
  - t: JDK 21의 synchronized
    tone: red
    steps:
      - 모니터 안에서 lock() | carrier째로 잠듦
      - 잠금 차례가 온 VT | 탈 carrier가 없음
    note: 둘 다 끝나지 않습니다.
  - t: ReentrantLock 또는 JDK 24 이상
    tone: green
    steps:
      - 안쪽에서 lock() | carrier에서 내려옴
      - 잠금 차례가 온 VT | 빈 carrier에 올라 진행
    note: 차례대로 잠금을 받고 끝납니다.
```

라이브러리 안의 `synchronized`처럼 직접 고칠 수 없는 코드도 있습니다. 이때는 JDK를 24 이상으로 올립니다. [JEP 491](https://openjdk.org/jeps/491)부터는 `synchronized` 안에서 기다려도 carrier를 놓습니다. 처음의 `Pin.java`를 JDK 25에서 실행하면 두 줄 모두 `true`가 나와야 합니다. JDK 24부터 `jdk.tracePinnedThreads`는 아무 효과가 없습니다.

JDK를 바로 올릴 수 없다면 그 실행기만 플랫폼 스레드로 되돌립니다. Spring Boot라면 `spring.threads.virtual.enabled`를 `false`로 둡니다. 같은 부하를 다시 걸고 서버에서 `ss -Htn state close-wait | wc -l`로 `CLOSE_WAIT` 소켓 수가 늘지 않는지 봅니다.

> [!WARNING]
> JDK 24 이상에서도 고정이 모두 사라지지는 않습니다. JEP 491에 따르면 네이티브 메서드나 외부 함수가 다시 부른 자바 코드가 기다릴 때, 클래스를 불러오거나 초기화하면서 기다릴 때는 여전히 고정됩니다.

실습이 끝나면 같은 셸에서 `cd / && rm -r -- "$work"`로 작업 폴더를 지웁니다. 덤프를 받은 서버에서도 확인을 마친 뒤 `cd / && rm -r -- "$dump"`로 지웁니다.
