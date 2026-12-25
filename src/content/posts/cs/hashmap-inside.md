---
title: "HashMap의 한 칸에 키가 여덟 개 넘게 모이면"
description: "OpenJDK 25 소스에서 HashMap이 칸을 고르는 방법과 한 칸에 키가 몰릴 때 red-black tree를 만드는 조건을 살펴봅니다."
category: cs
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "OpenJDK 25의 HashMap은 hashCode의 상위 16비트를 하위 16비트에 XOR로 섞어 칸을 고릅니다. 기본 설정에서는 키 수가 칸 수의 0.75배를 넘으면 표를 두 배로 늘립니다."
  - "put으로 한 칸의 리스트에 아홉 번째 이후의 키를 넣을 때마다 표 크기를 확인합니다. 64칸 미만이면 표를 두 배로 늘리고, 64칸 이상이면 그 리스트를 red-black tree로 바꿉니다."
  - "해시 값이 같고 compareTo로도 순서를 정할 수 없으면 최악의 경우 트리의 노드를 전부 확인합니다. 해시 값이 고르게 퍼지도록 hashCode를 구현합니다."
tags: [Java, HashMap, hashCode, 해시 충돌, red-black tree, OpenJDK]
needs: [map-choice]
next: [concurrent-hashmap, red-black-tree]
sources:
  - { t: "OpenJDK jdk-25-ga 소스, HashMap.java", u: "https://github.com/openjdk/jdk/blob/jdk-25-ga/src/java.base/share/classes/java/util/HashMap.java" }
  - { t: "Java SE 25 API, HashMap", u: "https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/util/HashMap.html" }
  - { t: "JEP 180, 충돌이 많은 HashMap 칸을 균형 트리로", u: "https://openjdk.org/jeps/180" }
  - { t: "Java SE 25 API, Objects.hash", u: "https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/util/Objects.html#hash(java.lang.Object...)" }
---

서버 이름과 랙 번호를 담은 `Host` 레코드를 `HashMap`의 키로 씁니다. 그런데 `hashCode()`가 랙 번호만 돌려줍니다. 같은 랙에 있는 서버 20대는 이름이 달라도 해시 값이 같습니다. 키 20개는 어느 칸에 들어갈까요?

해시 값은 키에서 계산한 정수입니다. [Map 고르기](/posts/map-choice/)에서 본 해시 표는 이 값으로 칸을 고릅니다. OpenJDK 25의 [`HashMap.java`](https://github.com/openjdk/jdk/blob/jdk-25-ga/src/java.base/share/classes/java/util/HashMap.java)(태그 `jdk-25-ga`)를 살펴봅니다.

## 해시 값으로 칸 번호를 고릅니다

`HashMap`에서 배열의 한 칸을 버킷(bucket)이라고 합니다. 칸 수 `n`은 2의 거듭제곱이고 기본값은 16입니다. [`hash()`](https://github.com/openjdk/jdk/blob/jdk-25-ga/src/java.base/share/classes/java/util/HashMap.java#L336-L339)는 해시 값을 이렇게 계산합니다.

```java
static final int hash(Object key) {
    int h;
    return (key == null) ? 0 : (h = key.hashCode()) ^ (h >>> 16);
}
```

키가 `null`이면 해시 값은 0입니다. 그 외에는 `hashCode()`의 반환값 `h`를 오른쪽으로 16자리 옮겨 원래 값과 XOR(`^`)합니다. 같은 자리의 비트가 다를 때만 1이 되므로 상위 비트의 차이가 하위 비트에도 나타납니다.

이렇게 섞은 값이 `hash`입니다. 칸 번호를 구하는 식 `(n - 1) & hash`에서 `&`는 양쪽이 모두 1인 비트만 남깁니다. 16칸이면 `n - 1`이 `0b1111`이라 하위 4비트만 남습니다.

`Integer`의 `hashCode()`는 정숫값 그대로입니다. 65,536의 배수인 세 정수는 하위 4비트가 같아서 섞기 전에는 한 칸에 몰립니다.

| 키 | `hashCode()` | 섞기 전 칸 | `h ^ (h >>> 16)` | 섞은 뒤 칸 |
| --- | --- | --- | --- | --- |
| 65536 | `0x10000` | 0 | `0x10001` | 1 |
| 131072 | `0x20000` | 0 | `0x20002` | 2 |
| 196608 | `0x30000` | 0 | `0x30003` | 3 |

`Host` 20개는 `hashCode()`가 같아 비트를 섞어도 한 칸에 몰립니다. 서로 다른 키가 한 칸에 모이는 현상을 해시 충돌이라고 합니다.

## 처음에는 노드를 리스트로 잇습니다

노드(`Node`) 하나에 해시 값과 키, 값을 담습니다. `next`로 다음 노드를 가리켜 연결 리스트를 만듭니다.

`put()`이 호출하는 [`putVal()`](https://github.com/openjdk/jdk/blob/jdk-25-ga/src/java.base/share/classes/java/util/HashMap.java#L632-L673)은 빈칸에 새 노드를 넣습니다. 리스트가 있으면 앞에서부터 키를 찾습니다. 같은 키가 있으면 값만 바꾸고, 없으면 끝에 노드를 붙입니다.

해시 값이 같으면 두 키가 같은 객체인지 먼저 확인합니다. 다른 객체이고 찾는 키가 `null`이 아니면 `equals()`로 비교합니다.

`Host` 8개를 넣고 마지막 키를 찾으려면 노드 8개를 차례로 봐야 합니다. 이때 조회 시간은 리스트 길이에 비례합니다.

## 키가 고르게 퍼지면 언제 표를 늘릴까

기본 설정에서는 `put()`을 처음 호출할 때 배열을 만듭니다. 표를 늘리는 기준값(threshold)은 칸 수에 부하율을 곱한 값입니다. 처음에는 `16 × 0.75 = 12`입니다.

표가 아직 16칸이면 13번째 키를 넣은 직후에 키 수가 기준값을 넘습니다. 이때 [`resize()`](https://github.com/openjdk/jdk/blob/jdk-25-ga/src/java.base/share/classes/java/util/HashMap.java#L684-L756)가 칸 수를 32개로, 기준값을 24로 늘립니다.

칸 수가 두 배로 늘면 비트 하나로 리스트를 나눌 수 있습니다. 16칸에서 32칸으로 늘 때는 `hash & 16`을 계산합니다. 결과가 0이면 노드를 원래 칸에 두고, 16이면 원래 번호에 16을 더한 칸으로 옮깁니다.

```bits
title: 1번 칸에 있던 해시 1과 해시 17이 32칸 표로 옮길 때
rows:
  - label: 해시 17
    cells: [1, 0, 0, 0, 1]
    groups:
      - { n: 1, t: 16의 자리 1, tone: orange }
      - { n: 4, t: 옛 칸 1 → 새 칸 17, tone: blue }
  - label: 해시 1
    cells: [0, 0, 0, 0, 1]
    groups:
      - { n: 1, t: 16의 자리 0, tone: green }
      - { n: 4, t: 옛 칸 1 → 새 칸 1, tone: blue }
```

각 리스트에서 노드의 순서는 그대로입니다. 랙 번호가 7인 `Host`는 해시 값이 모두 7이라 표를 늘려도 7번 칸에 남습니다.

## 아홉 번째 키를 넣으면 바로 트리로 바뀔까

기본 설정으로 `Host`를 하나씩 넣으면 11번째에 트리로 바뀝니다.

Java 8부터 `HashMap`은 키가 몰린 칸에 균형 트리를 씁니다([JEP 180](https://openjdk.org/jeps/180)). `putVal()`은 노드를 붙인 뒤 리스트 길이를 봅니다. 길이가 `TREEIFY_THRESHOLD`(8)를 넘으면 [`treeifyBin()`](https://github.com/openjdk/jdk/blob/jdk-25-ga/src/java.base/share/classes/java/util/HashMap.java#L762-L781)을 호출합니다.

표가 64칸(`MIN_TREEIFY_CAPACITY`) 미만이면 `treeifyBin()`은 표를 두 배로 늘립니다. 해시 값 1과 17처럼 키가 나뉠 수 있기 때문입니다. 64칸 이상이면 노드를 `TreeNode`로 바꿔 red-black tree를 만듭니다. 한쪽 가지가 너무 길어지지 않게 균형을 잡는 트리입니다. 리눅스 커널이 같은 트리를 쓰는 예는 [red-black tree 글](/posts/red-black-tree/)에서 다룹니다.

```flow
title: 해시가 같은 Host를 기본 크기 HashMap에 차례로 넣으면
steps:
  - 1~8번째 | 16칸 표의 한 칸에 리스트로
  - 9번째 | 16칸이 64칸보다 작아 32칸으로 늘림
  - 10번째 | 아직 64칸보다 작아 64칸으로 늘림
  - t: 11번째
    d: 64칸이므로 그 칸을 red-black tree로
    tone: green
  - 12~20번째 | 트리에 넣음
```

표를 늘리며 트리를 나눌 때 노드가 6개(`UNTREEIFY_THRESHOLD`) 이하인 쪽은 리스트로 바꿉니다. `HashMap.remove()`로 지울 때는 트리 모양에 따라 시점이 달라집니다. 소스 주석에 따르면 노드가 2~6개일 때입니다.

`TreeNode`는 일반 노드의 약 두 배 크기입니다. 해시 값이 고르면 트리는 드뭅니다. 소스 주석에서는 기본 부하율 0.75에서 해시 값이 무작위로 퍼진다고 가정합니다. 칸당 평균 0.5개로 잡으면 정확히 8개가 모일 확률은 약 0.00000006입니다.

## 트리에서도 양쪽 가지를 살펴볼 때가 있습니다

찾는 키의 해시 값이 현재 노드의 해시 값보다 작으면 왼쪽, 크면 오른쪽으로 내려갑니다. 같으면 키를 비교합니다.

해시 값은 같고 키가 다르면 두 키의 순서를 봅니다. 두 키가 같은 클래스 `C`에 속하고 `C`가 `Comparable<C>`를 구현하면 `compareTo()`로 비교합니다. 결과가 매번 0이 아니면 한쪽 가지만 따라가므로 트리 높이까지만 내려갑니다.

`Host`는 `Comparable`을 구현하지 않았습니다. 이렇게 비교할 수 없거나 결과가 0이면 [`find()`](https://github.com/openjdk/jdk/blob/jdk-25-ga/src/java.base/share/classes/java/util/HashMap.java#L2018-L2043)는 오른쪽 가지부터 찾습니다. 거기에 없으면 왼쪽도 찾습니다. 최악의 경우 노드 20개를 전부 봅니다.

삽입할 때 순서를 정할 수 없으면 클래스 이름을 비교합니다. 이름도 같으면 `System.identityHashCode()`로 객체의 기본 해시 값을 비교합니다. 조회에는 이 순서를 쓰지 않습니다.

## 서버 이름도 넣어 해시 값을 계산합니다

`Comparable`로는 충돌을 줄일 수 없습니다. `equals()`가 비교하는 이름과 랙 번호를 함께 써 봅니다. 레코드의 기본 `hashCode()`도 모든 구성 요소를 반영합니다. 여기서는 계산식을 보여 주려고 `Objects.hash()`를 씁니다.

JDK 25를 설치한 PC의 터미널에서 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work"
```

다음 코드를 `Rack.java`로 저장합니다. `HashSet`에 해시 값을 중복 없이 모아 몇 종류인지 셉니다.

```java
import java.util.*;

public class Rack {
    record Host(String name, int rack) {
        @Override public int hashCode() { return rack; }
    }

    public static void main(String[] args) {
        Map<Host, String> owners = new HashMap<>();
        Set<Integer> hashes = new HashSet<>();
        for (int i = 1; i <= 20; i++) {
            Host h = new Host(String.format("web-%02d", i), 7);
            owners.put(h, "team-a");
            hashes.add(h.hashCode());
        }
        System.out.println("키 " + owners.size() + "개, hashCode 종류 " + hashes.size() + "개");
    }
}
```

같은 폴더에서 실행합니다. Java SE 25 API 문서에 따른 예상 출력입니다.

```console
$ java Rack.java
키 20개, hashCode 종류 1개
```

`Host`의 `equals()`는 이름과 랙 번호를 모두 비교하므로 키는 20개입니다. 해시 값은 모두 7입니다.

`hashCode()` 안의 `return rack;`만 `return Objects.hash(name, rack);`로 바꿉니다. 이때 [`Objects.hash()`](https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/util/Objects.html#hash(java.lang.Object...))는 `int` 연산으로 `31 × (31 + 이름의 해시 값) + 랙 번호`를 계산합니다.

같은 폴더에서 다시 실행합니다. 아래도 Java SE 25 API 문서에 따른 예상 출력입니다.

```console
$ java Rack.java
키 20개, hashCode 종류 20개
```

`web-01`부터 `web-20`까지는 문자열의 해시 값이 모두 다릅니다. 랙 번호를 함께 넣어 계산한 값도 20가지입니다.

기본 설정에서는 키 수가 16칸의 0.75배인 12를 넘는 13번째 키에서 표가 32칸으로 늘어납니다. 해시 값이 20가지로 나뉘어 키가 여러 칸에 흩어지고, 한 칸에 여덟 개를 넘게 모이지 않으면 트리를 만들지 않습니다.
