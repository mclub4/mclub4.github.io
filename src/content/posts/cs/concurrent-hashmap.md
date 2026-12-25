---
title: "ConcurrentHashMap의 get은 왜 쓰기 잠금을 기다리지 않을까"
description: "OpenJDK 25 소스를 따라가며 ConcurrentHashMap이 새 노드를 넣는 과정과 get이 쓰기 잠금을 기다리지 않고 값을 읽는 원리를 살펴봅니다."
category: cs
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "Java 8부터 ConcurrentHashMap의 put은 빈칸에 첫 노드를 넣을 때 CAS를 씁니다. 리스트나 트리를 갱신할 때는 칸의 첫 노드를 synchronized로 잠급니다."
  - "get은 리스트를 잠그지 않고 읽습니다. 트리 검색에는 읽기 잠금을 씁니다. 다른 스레드가 쓰기 잠금을 잡고 있거나 기다리면 get은 리스트를 따라갑니다."
  - "다른 스레드가 키를 넣거나 지우는 동안에는 size()가 돌려주는 값이 실제 개수와 다를 수 있습니다. 한 키의 값을 읽고 바꿀 때는 merge나 compute로 한 번에 처리합니다."
tags: [Java, ConcurrentHashMap, CAS, volatile, 동시성, OpenJDK]
needs: [hashmap-inside]
next: [red-black-tree, virtual-thread-pinning]
sources:
  - { t: "OpenJDK jdk-25-ga 소스, ConcurrentHashMap.java", u: "https://github.com/openjdk/jdk/blob/jdk-25-ga/src/java.base/share/classes/java/util/concurrent/ConcurrentHashMap.java" }
  - { t: "Java SE 25 API, ConcurrentHashMap", u: "https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/util/concurrent/ConcurrentHashMap.html" }
  - { t: "Java SE 25 API, ConcurrentSkipListMap의 null 금지 이유", u: "https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/util/concurrent/ConcurrentSkipListMap.html" }
  - { t: "Java SE 25 API, ExecutorService.close()", u: "https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/util/concurrent/ExecutorService.html#close()" }
---

웹 서버의 스레드 수십 개가 `ConcurrentHashMap`에 서버별 요청 수를 기록합니다. 대시보드 스레드는 1초마다 `get`으로 요청 수를 읽습니다. `get`은 쓰기 잠금을 기다리지 않는데도 어떻게 초기화가 끝난 노드만 읽을까요?

`ConcurrentHashMap`도 [HashMap](/posts/hashmap-inside/)처럼 각 칸에 노드를 리스트나 트리로 묶어 둡니다. 칸을 고를 때 쓰는 `spread()`는 `HashMap`의 `hash()`와 같은 XOR 연산을 합니다. 그런 다음 부호 비트를 0으로 만듭니다.

아래 설명은 OpenJDK 25(태그 `jdk-25-ga`)의 [`ConcurrentHashMap.java`](https://github.com/openjdk/jdk/blob/jdk-25-ga/src/java.base/share/classes/java/util/concurrent/ConcurrentHashMap.java)를 기준으로 합니다.

## 빈칸에는 CAS로 첫 노드를 넣습니다

[Java 7](https://github.com/openjdk/jdk7u/blob/jdk7u99-b00/jdk/src/share/classes/java/util/concurrent/ConcurrentHashMap.java)에서는 표를 여러 구역(`Segment`)으로 나누고 구역마다 `ReentrantLock`을 뒀습니다. Java 8부터는 잠금 단위가 한 칸으로 바뀌었습니다. 지금은 이전 버전과의 직렬화 호환성을 위해 `Segment` 클래스만 남아 있습니다.

다음은 `put`이 호출하는 [`putVal()`](https://github.com/openjdk/jdk/blob/jdk-25-ga/src/java.base/share/classes/java/util/concurrent/ConcurrentHashMap.java#L1022-L1089)의 일부입니다.

```java
else if ((f = tabAt(tab, i = (n - 1) & hash)) == null) {
    if (casTabAt(tab, i, null, new Node<K,V>(hash, key, value)))
        break;                   // no lock when adding to empty bin
}
else if ((fh = f.hash) == MOVED)
    tab = helpTransfer(tab, f);
...
else {
    synchronized (f) {
        if (tabAt(tab, i) == f) {
            // 리스트나 트리에서 키를 찾아 값을 바꾸거나 끝에 붙임
        }
    }
}
```

CAS(compare-and-set)는 현재 값이 예상과 같을 때만 새 값을 씁니다. 비교와 쓰기 사이에 다른 스레드가 끼어들 수 없는 **원자적 연산**입니다. 여기서 `casTabAt()`은 칸이 여전히 `null`일 때만 새 노드를 넣습니다.

두 스레드가 같은 빈칸에 CAS를 시도하면 먼저 노드를 넣은 쪽이 성공합니다. 실패한 쪽은 반복문 처음으로 돌아가 칸을 다시 읽습니다.

칸에 리스트나 트리가 있으면 `synchronized (f)`로 첫 노드 `f`를 잠급니다. 칸마다 잠금 객체를 따로 두지 않아 메모리를 아낍니다. 잠금을 얻은 뒤에는 `f`가 여전히 첫 노드인지 확인합니다. 기다리는 사이에 다른 스레드가 `f`를 지우거나 새 표로 옮겼을 수 있습니다.

```seq
title: 같은 빈 칸에 두 스레드가 동시에 넣을 때
actors: [스레드 A, 칸 5, 스레드 B, 읽는 스레드]
msgs:
  - { from: 스레드 A, to: 칸 5, t: "CAS null → 노드 a", tone: green }
  - { from: 스레드 B, to: 칸 5, t: "CAS null → 노드 b", tone: red }
  - { note: 이미 a가 있어 실패, at: 스레드 B, tone: orange }
  - { from: 스레드 B, to: 칸 5, t: "synchronized(a)", d: 첫 노드가 a인지 다시 확인 }
  - { note: a.next에 b를 붙임, at: 스레드 B, tone: blue }
  - { from: 읽는 스레드, to: 칸 5, t: get, d: 잠금 없이 a와 a.next를 읽음 }
```

두 스레드가 서로 다른 칸을 갱신할 때는 동시에 작업할 수 있습니다. 소스 주석에 따르면 해시값이 고르게 퍼지면 노드가 0개나 1개인 칸이 가장 많습니다. 새 키는 대개 빈칸에 들어갑니다.

## get은 리스트를 잠그지 않고 읽습니다

[`get()`](https://github.com/openjdk/jdk/blob/jdk-25-ga/src/java.base/share/classes/java/util/concurrent/ConcurrentHashMap.java#L946-L964)에는 `synchronized`가 없습니다. `tabAt()`이 `Unsafe.getReferenceAcquire()`로 첫 노드를 읽습니다. 노드의 `hash`와 `key`는 `final`이라 한 번 정하면 바꿀 수 없습니다. 값 `val`과 다음 노드를 가리키는 `next`는 `volatile` 필드입니다.

그림에서 A는 `key`와 `val`을 채운 뒤 CAS로 노드 `a`를 칸에 넣습니다. `get`은 이 칸을 **acquire** 방식으로 읽습니다. CAS나 **release** 쓰기로 넣은 노드를 이렇게 읽으면 미리 채워 둔 필드 값도 보입니다. release 쓰기는 그 앞의 쓰기가 모두 끝난 뒤에 보이게 하는 쓰기이고, acquire 읽기는 그 뒤의 읽기가 앞으로 당겨지지 않게 하는 읽기입니다.

스레드 B는 `volatile` 필드인 `a.next`에 노드 `b`를 연결합니다. `get`이 `a.next`에서 `b`를 읽으면 B가 미리 채운 값도 보입니다. 기존 값을 바꾸는 `e.val = value`도 `volatile` 쓰기입니다.

자바 메모리 모델에서는 앞선 쓰기의 결과가 뒤의 읽기에 보이도록 보장하는 관계를 **happens-before**라고 합니다. API 문서도 한 키의 갱신과 그 값을 읽은 `get` 사이에 이 관계를 보장합니다.

조회는 시작할 때 이미 **끝난** 쓰기의 결과를 보여 줍니다. 조회와 갱신이 겹치면 새 값이 보일 수도 있습니다. `putAll`이나 `clear`를 실행하는 중에는 일부 키만 바뀐 상태가 보일 수 있습니다.

## 트리를 검색할 때는 읽기 잠금을 씁니다

`spread()`가 부호 비트를 지우므로 일반 노드의 해시값은 음수가 될 수 없습니다. 첫 노드의 해시값이 음수면 `get`은 그 노드에 검색을 맡깁니다.

표를 늘릴 때는 한 칸의 노드를 다 옮기고 나서 원래 자리에 `ForwardingNode`를 둡니다. 해시값은 `MOVED`(-1)입니다. `get`은 이 노드가 가리키는 새 표에서 키를 찾습니다. `put`은 `helpTransfer()`로 남은 작업을 도울 수 있습니다.

트리로 바뀐 칸의 첫 노드는 해시값이 -2인 `TreeBin`입니다. [`TreeBin.find()`](https://github.com/openjdk/jdk/blob/jdk-25-ga/src/java.base/share/classes/java/util/concurrent/ConcurrentHashMap.java#L2904-L2931)는 CAS로 `lockState`에 `READER`를 더해 읽기 잠금을 얻습니다. 트리 검색을 마치면 `READER`를 빼서 잠금을 풉니다.

다른 스레드가 쓰기 잠금을 잡고 있거나(`WRITER`) 기다리는 중이면(`WAITER`) `get`은 기다리지 않습니다. 대신 `next`를 따라 노드를 하나씩 확인합니다.

## size()가 실제 개수와 다를 때

`putVal()`은 새 노드를 넣고 나서 `addCount()`로 개수를 늘립니다. 첫 노드를 잠갔다면 잠금부터 풉니다. 그사이에 `get`으로 새 값을 읽어도 `size()`는 아직 그대로일 수 있습니다.

처음에는 `baseCount` 하나로 개수를 셉니다. 동시에 더하다가 CAS에 실패하면 `CounterCell` 배열에 나눠 더할 수 있습니다. 각 스레드는 `ThreadLocalRandom.getProbe()`의 반환값으로 배열의 칸을 고릅니다. `LongAdder`도 같은 방식으로 합계를 관리합니다.

[`size()`](https://github.com/openjdk/jdk/blob/jdk-25-ga/src/java.base/share/classes/java/util/concurrent/ConcurrentHashMap.java#L921-L926)는 [`sumCount()`](https://github.com/openjdk/jdk/blob/jdk-25-ga/src/java.base/share/classes/java/util/concurrent/ConcurrentHashMap.java#L2586-L2595)로 `baseCount`와 각 셀의 값을 잠그지 않고 더합니다. 합계를 구하는 동안에도 다른 스레드가 카운터를 바꿀 수 있습니다.

맵을 갱신하는 중에는 `size()`, `isEmpty()`, `containsValue()`를 모니터링이나 추정에만 쓰는 편이 좋습니다. `if (map.size() < 1000) map.put(k, v)`로는 1,000개 한도를 지킬 수 없습니다. 크기를 확인한 직후 다른 스레드가 먼저 키를 넣을 수 있기 때문입니다.

`size()`가 반환할 수 있는 최댓값은 `Integer.MAX_VALUE`입니다. 키 개수가 이보다 많을 수 있다면 `long`을 반환하는 `mappingCount()`를 씁니다. 이 값도 키를 넣거나 지우는 동안에는 추정치입니다.

## null을 받지 않는 이유

`ConcurrentHashMap`은 키와 값에 `null`을 허용하지 않습니다. `get`이 `null`을 반환하면 조회 시점에 그 키가 없었다는 뜻입니다.

값으로 `null`을 허용하면 키가 없는지, 값이 `null`인지 구별할 수 없습니다. `containsKey`로 다시 확인해도 두 호출 사이에 다른 스레드가 키를 넣거나 지울 수 있습니다. [`ConcurrentSkipListMap` 문서](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/util/concurrent/ConcurrentSkipListMap.html)도 같은 이유로 `null`을 금지한다고 설명합니다.

## 요청 수는 merge 한 번으로 늘립니다

웹 서버에서 `get`으로 요청 수를 읽고 1을 더해 `put`으로 저장하면 어떻게 될까요? 각 호출은 안전하지만 두 호출을 합친 동작은 원자적이지 않습니다. 그사이에 다른 스레드가 같은 값을 읽으면 요청 한 건이 집계에서 빠질 수 있습니다.

```compare
title: 3에서 두 스레드가 동시에 1씩 더할 때
panels:
  - t: get 다음 put
    tone: red
    steps:
      - A가 get | 3을 읽음
      - B가 get | 3을 읽음
      - A와 B가 put | 둘 다 4를 씀
    note: 결과 4, 한 번이 사라짐
  - t: merge
    tone: green
    steps:
      - A가 merge | 칸을 잠그고 3 + 1
      - B가 merge | A가 끝난 뒤 4 + 1
    note: 결과 5
```

[`merge()`](https://github.com/openjdk/jdk/blob/jdk-25-ga/src/java.base/share/classes/java/util/concurrent/ConcurrentHashMap.java#L2022-L2130)는 키가 없으면 주어진 값을 그대로 넣습니다. 키가 있으면 칸의 첫 노드를 잠근 채 함수로 새 값을 계산합니다.

`compute()`는 키가 없어도 함수를 실행합니다. `computeIfAbsent()`는 키가 없을 때만 실행합니다. 칸이 비었으면 두 메서드는 임시 노드 `ReservationNode`를 먼저 잠급니다. 이 노드를 CAS로 칸에 넣는 데 성공하면 잠근 채로 함수를 실행합니다. 세 메서드 모두 호출 전체가 원자적입니다.

JDK 25가 설치된 내 PC의 터미널에서 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work"
```

다음 코드를 `Counter.java`로 저장합니다. 스레드 4개로 구성한 풀에 작업 4개를 맡깁니다. 각 작업은 같은 키에 10만 번씩 1을 더합니다.

Java 19부터는 `ExecutorService`를 `try` 괄호 안에 선언할 수 있습니다. 블록을 벗어나면 자바가 `close()`를 호출해 네 작업이 끝날 때까지 기다립니다.

```java
import java.util.concurrent.*;

public class Counter {
    public static void main(String[] args) {
        ConcurrentHashMap<String, Integer> counts = new ConcurrentHashMap<>();
        try (ExecutorService pool = Executors.newFixedThreadPool(4)) {
            for (int t = 0; t < 4; t++) {
                pool.submit(() -> {
                    for (int i = 0; i < 100_000; i++) {
                        counts.merge("web-01", 1, Integer::sum);
                    }
                });
            }
        }
        System.out.println(counts.get("web-01"));
    }
}
```

같은 폴더에서 실행합니다. 네 작업이 정상적으로 끝나면 요청 수는 4 × 100,000입니다. 아래는 `merge`와 `close`의 API 문서에 따라 계산한 예상 출력입니다.

```console
$ java Counter.java
400000
```

`merge` 한 줄을 두 줄로 바꿔 봅니다. 먼저 `Integer old = counts.get("web-01");`로 값을 읽습니다. 다음 줄에는 `counts.put("web-01", old == null ? 1 : old + 1);`을 씁니다. 그림처럼 한 번 더한 값이 사라지면 결과가 400000보다 작아질 수 있습니다.

> [!WARNING]
> `compute`나 `merge`에 넘긴 함수가 오래 걸리면 같은 칸을 갱신하려는 다른 스레드도 기다릴 수 있습니다. 함수는 짧게 작성하고 함수 안에서 같은 맵을 수정하지 않습니다. `compute`는 재귀 호출로 갱신이 끝나지 않는 상황을 감지하면 `IllegalStateException`을 던집니다.

한 키에 쓰기가 몰리면 잠금을 기다리는 시간이 길어질 수 있습니다. API 문서에 나온 예처럼 `LongAdder`로 요청 수를 셀 수도 있습니다. `computeIfAbsent(key, k -> new LongAdder()).increment()`를 호출할 때마다 1씩 더합니다.

첫 노드에 찾는 키가 있으면 `computeIfAbsent`는 [잠그지 않고](https://github.com/openjdk/jdk/blob/jdk-25-ga/src/java.base/share/classes/java/util/concurrent/ConcurrentHashMap.java#L1736-L1739) 기존 `LongAdder`를 돌려줍니다. 한 카운터에 갱신이 몰리면 `LongAdder`는 여러 셀에 나눠 더할 수 있습니다.
