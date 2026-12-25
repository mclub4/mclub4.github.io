---
title: "HashMap, ConcurrentHashMap, TreeMap은 언제 쓸까"
description: "자바 Map을 고르는 세 가지 기준인 동시 접근, 키 순서, null 키 허용 여부를 Java SE 25 API 문서로 확인합니다."
category: cs
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "한 스레드에서 쓸 Map은 키 순서에 따라 고릅니다. 순서가 중요하지 않으면 HashMap, 키를 정렬하려면 TreeMap, 넣은 순서대로 보려면 LinkedHashMap을 씁니다."
  - "HashMap과 LinkedHashMap은 null 키를 받습니다. TreeMap에서 null 키를 쓰려면 null도 비교할 수 있는 Comparator를 지정해야 합니다."
  - "여러 스레드가 동시에 읽고 쓰는 경우, 키 순서가 필요 없으면 ConcurrentHashMap을 씁니다. 조회는 대개 기다리지 않으며 null 키와 null 값은 받지 않습니다."
  - "Collections.synchronizedMap의 get과 put은 같은 잠금을 쓰지만 두 호출 사이에 다른 스레드가 끼어들 수 있습니다. 반복자로 항목을 읽을 때는 직접 잠가야 합니다."
tags: [Java, HashMap, ConcurrentHashMap, TreeMap, 자료 구조, 스레드]
needs: []
next: [hashmap-inside, concurrent-hashmap, red-black-tree]
sources:
  - { t: "Java SE 25 API, HashMap", u: "https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/util/HashMap.html" }
  - { t: "Java SE 25 API, TreeMap", u: "https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/util/TreeMap.html" }
  - { t: "Java SE 25 API, ConcurrentHashMap", u: "https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/util/concurrent/ConcurrentHashMap.html" }
  - { t: "Java SE 25 API, Collections.synchronizedMap", u: "https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/util/Collections.html#synchronizedMap(java.util.Map)" }
  - { t: "OpenJDK jdk-25-ga 소스, SynchronizedMap", u: "https://github.com/openjdk/jdk/blob/jdk-25-ga/src/java.base/share/classes/java/util/Collections.java#L2947-L3093" }
---

자바로 만든 점검 도구가 서버별 문제 수를 `HashMap`에 저장합니다. 서버 이름이 키이고 문제 수가 값입니다. 이제 여러 스레드로 서버를 동시에 점검하고 결과를 이름순으로 출력하려고 합니다. 스레드는 프로그램 안에서 작업을 실행하는 단위입니다. 지금의 `HashMap`을 그대로 써도 될까요?

## Map을 고르는 세 가지 기준

자바의 `Map`은 키 하나에 값 하나를 연결하는 인터페이스입니다. `put`으로 값을 저장하고 `get`으로 꺼냅니다.

먼저 한 스레드가 Map을 바꿀 때 다른 스레드도 접근하는지 봅니다. 그다음 키를 어떤 순서로 읽을지, `null`도 키로 쓸지 정합니다. `null`은 어떤 객체도 가리키지 않는다는 뜻입니다.

```tree
title: 자바 Map을 고르는 순서
root:
  t: Map 고르기
  tone: ink
  children:
    - t: 변경 중에도 다른 스레드가 접근
      tone: blue
      children:
        - { t: ConcurrentSkipListMap, d: 키 순서가 필요할 때 }
        - { t: ConcurrentHashMap, d: 순서가 필요 없을 때, tone: blue }
    - t: 한 스레드만 사용
      children:
        - { t: TreeMap, d: 키 순서 }
        - { t: LinkedHashMap, d: 넣은 순서 }
        - { t: HashMap, d: 순서 필요 없음, tone: green }
foot: HashMap과 LinkedHashMap은 null 키를 받습니다. TreeMap은 null을 받는 Comparator를 줄 때만 됩니다. 두 동시성 Map은 null 키를 받지 않습니다.
```

## 키 순서와 null 처리를 확인합니다

JDK 25를 설치한 PC에서 Bash를 엽니다. 빈 작업 폴더를 만들고 그 안으로 이동합니다.

```bash
work=$(mktemp -d) && cd "$work"
```

아래 코드를 `Main.java`로 저장합니다.

```java
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;

public class Main {
    public static void main(String[] args) {
        Map<String, Integer> tree = new TreeMap<>();
        tree.put("web-02", 3);
        tree.put("db-01", 0);
        tree.put("app-03", 1);
        System.out.println(tree);

        Map<String, Integer> hash = new HashMap<>();
        hash.put(null, 2);
        System.out.println(hash.get(null));

        Map<String, Integer> chm = new ConcurrentHashMap<>();
        chm.put("web-02", null);
    }
}
```

JDK 11부터는 컴파일 명령 없이 소스 파일 하나를 바로 실행할 수 있습니다. 같은 폴더에서 실행합니다. 아래는 Java SE 25 API 문서와 OpenJDK 25 소스에 따른 예상 출력입니다.

```console
$ java Main.java
{app-03=1, db-01=0, web-02=3}
2
Exception in thread "main" java.lang.NullPointerException
...
```

`TreeMap`은 기본적으로 문자열 키를 사전순으로 정렬합니다. 마지막에 넣은 `app-03`이 첫 줄 맨 앞에 나옵니다.

둘째 줄의 `2`는 `HashMap`에서 `null` 키로 꺼낸 값입니다.

`ConcurrentHashMap`은 키와 값 모두 `null`을 허용하지 않습니다. 그래서 `put`에 `null` 값을 넘기면 `NullPointerException`이 발생합니다.

## 다섯 가지 Map을 비교합니다

해시 값은 키에서 계산한 정수입니다. 해시 표는 이 값으로 저장할 칸을 고릅니다. 같은 칸에 여러 키가 들어가면 키를 비교해 값을 찾습니다.

상수 시간은 키가 늘어도 연산 시간이 거의 일정하다는 뜻입니다. `log(n)`은 연산 시간이 키 개수 `n`의 로그에 비례한다는 뜻입니다.

| Map | 동시 읽기·쓰기 | 순회 순서 | `null` 키 | `get`과 `put` |
| --- | --- | --- | --- | --- |
| `HashMap` | 직접 동기화 | 보장하지 않음 | 받음 | 해시가 고르게 퍼지면 상수 시간 |
| `LinkedHashMap` | 직접 동기화 | 기본은 넣은 순서 | 받음 | 해시가 고르게 퍼지면 상수 시간 |
| `TreeMap` | 직접 동기화 | 키 순서 | 기본 정렬에서는 못 받음 | `log(n)` 보장 |
| `ConcurrentHashMap` | 그대로 씀 | 정해진 순서 없음 | 못 받음 | 해시 표, 조회는 대개 기다리지 않음 |
| `ConcurrentSkipListMap` | 그대로 씀 | 키 순서 | 못 받음 | 평균 `log(n)` |

`TreeMap`은 균형을 유지하는 [red-black tree](/posts/red-black-tree/)로 키를 정렬합니다. `null` 키를 쓰려면 `null`도 비교할 수 있는 `Comparator`로 정렬 규칙을 지정합니다.

동기화는 여러 스레드의 데이터 접근 순서를 조정하는 일입니다. 표의 첫 세 Map에서는 한 스레드가 항목을 추가하거나 지우는 동안 다른 스레드가 읽기만 해도 동기화가 필요합니다.

## synchronizedMap은 읽을 때도 잠급니다

`Collections.synchronizedMap`으로 기존 Map을 감쌉니다. 이후에는 모든 스레드가 이렇게 감싼 Map만 써야 합니다.

OpenJDK 25에서 이 Map의 `get`, `put`, `merge`는 같은 잠금을 씁니다. 한 스레드가 `get`으로 값을 읽는 동안 다른 스레드의 `get`도 기다립니다.

```compare
title: 두 방식은 잠그는 범위가 다릅니다
panels:
  - t: Collections.synchronizedMap
    tone: orange
    list:
      - get, put, merge가 같은 잠금을 씀
      - 반복자 순회는 직접 synchronized로 감쌈
      - 감싼 Map의 null 규칙을 따름
  - t: ConcurrentHashMap
    tone: green
    list:
      - 조회는 대개 기다리지 않음
      - 순회 중 변경 사항은 일부만 보일 수 있음
      - null 키와 null 값을 받지 않음
```

[API 문서](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/util/concurrent/ConcurrentHashMap.html)는 `ConcurrentHashMap`의 조회가 대개 기다리지 않는다고 씁니다. 키가 몰려 트리로 바뀐 칸을 검색할 때는 읽기 잠금을 표시하므로 잠그지 않는다고 단정할 수는 없습니다. 자세한 동작은 [ConcurrentHashMap 글](/posts/concurrent-hashmap/)에서 다룹니다.

감싼 Map을 `m`이라 하면 `m.keySet()`은 키만 보여 주는 뷰입니다. 키를 하나씩 읽는 반복자를 만들 때부터 반복이 끝날 때까지 `synchronized (m)`으로 감쌉니다. 그렇지 않으면 결과를 예측할 수 없습니다.

`ConcurrentHashMap`의 반복자는 순회 중에 값이 바뀌어도 `ConcurrentModificationException`을 던지지 않습니다. 이 예외는 순회하는 동안 다른 코드가 Map을 바꿨다는 것을 알립니다. 변경 사항이 일부만 보여 한 시점의 전체 상태와 다를 수 있습니다.

## 문제 수를 더할 때는 merge를 씁니다

두 방식 모두 `get`과 `put` 사이에 다른 스레드가 끼어들 수 있습니다. 두 스레드가 같은 값을 읽고 각각 1을 더해 저장하면 문제 수는 한 번만 늘어납니다.

`ConcurrentHashMap`의 `merge`는 한 키의 값을 원자적으로 갱신합니다. 값을 읽고 쓰는 사이에 다른 스레드가 같은 키의 값을 바꿀 수 없다는 뜻입니다.

## 점검이 끝나면 이름순으로 출력합니다

보고서는 한 번만 출력하므로 점검 중에는 `ConcurrentHashMap`에 문제 수를 모읍니다. 점검이 끝나면 `TreeMap`으로 옮깁니다.

같은 폴더에 아래 코드를 `Report.java`로 저장합니다. `parallelStream()`을 쓰면 여러 스레드가 서버 목록을 나눠 처리할 수 있습니다.

```java
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;

public class Report {
    public static void main(String[] args) {
        Map<String, Integer> counts = new ConcurrentHashMap<>();
        List<String> found = List.of("web-02", "db-01", "web-02", "app-03");
        found.parallelStream().forEach(host -> counts.merge(host, 1, Integer::sum));
        System.out.println(new TreeMap<>(counts));
    }
}
```

`merge`는 서버 이름이 처음 나오면 1을 저장합니다. 이미 있으면 `Integer::sum`으로 1을 더합니다. `forEach`가 목록을 다 처리한 뒤에 `new TreeMap<>(counts)`로 결과를 복사합니다.

같은 폴더에서 실행합니다. 아래는 Java SE 25 API 문서에 따른 예상 출력입니다.

```console
$ java Report.java
{app-03=1, db-01=1, web-02=2}
```

목록에 두 번 나온 `web-02`의 문제 수는 2입니다. 두 스레드가 동시에 1씩 더해도 두 번 모두 반영됩니다.

점검 중에도 이름순으로 보려면 처음부터 `ConcurrentSkipListMap`을 씁니다. 이때도 읽는 도중에 바뀐 값은 일부만 보일 수 있습니다.
