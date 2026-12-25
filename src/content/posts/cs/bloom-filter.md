---
title: "없는 키는 디스크를 읽지 않고 어떻게 알까"
description: "Bloom filter가 비트 배열과 해시 몇 개로 없는 키를 걸러 내는 과정을 16비트 예로 따라가고, 키당 비트 수와 거짓 양성 확률을 계산합니다."
category: cs
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "Bloom filter는 키를 넣을 때 해시 k개가 가리키는 비트를 1로 켭니다. 조회할 키의 비트 중 하나라도 0이면 그 키는 확실히 없고, 모두 1이면 있을 수도 있습니다."
  - "키 n개를 m비트에 넣으면 거짓 양성 확률은 약 (1 − e^(−kn/m))^k입니다. 해시 개수를 알맞게 고르면 키당 9.6비트에서 1%이고, 4.8비트를 더할 때마다 10분의 1로 줄어듭니다."
  - "RocksDB(필터를 설정한 경우)와 Cassandra는 디스크 파일마다 필터를 메모리에 두고, 필터가 없다고 답한 파일은 읽지 않습니다. 기본 Bloom filter에서는 키를 지울 수 없습니다."
tags: [Bloom filter, 거짓 양성, 해시, RocksDB, Cassandra, SSTable]
needs: [hashmap-inside, btree-index]
next: [cache-stampede, redis-encoding]
sources:
  - { t: "Bloom, Space/Time Trade-offs in Hash Coding with Allowable Errors (CACM, 1970)", u: "https://doi.org/10.1145/362686.362692" }
  - { t: "Fan 외, Summary Cache 4.2절, Bloom filter의 수학과 카운터", u: "https://pages.cs.wisc.edu/~cao/papers/summary-cache/node8.html" }
  - { t: "RocksDB v11.14.0 소스, 거짓 양성 공식과 해시 개수", u: "https://github.com/facebook/rocksdb/blob/v11.14.0/util/bloom_impl.h" }
  - { t: "RocksDB 위키, Bloom filter", u: "https://github.com/facebook/rocksdb/wiki/RocksDB-Bloom-Filter" }
  - { t: "Cassandra 5.0 문서, Bloom filter", u: "https://cassandra.apache.org/doc/5.0/cassandra/managing/operating/bloom_filters.html" }
---

RocksDB와 Cassandra는 쓰기를 메모리에 모았다가 정렬한 파일로 디스크에 내려 둡니다. 한번 쓴 파일은 고치지 않으니 파일이 여러 개 쌓입니다. 파일이 열 개면 없는 키를 찾을 때 열 개를 다 뒤져야 할 것 같습니다. 그런데 두 저장소는 대부분의 파일을 읽지 않고 ‘없음’이라고 답합니다.

이 정렬된 파일을 RocksDB는 SST 파일, Cassandra는 SSTable이라고 부릅니다. [B-tree 인덱스](/posts/btree-index/)가 잎까지 내려가 봐야 키가 없다는 걸 알듯, 파일 안의 인덱스로 자리를 찾아도 그 자리를 디스크에서 읽어야 확인됩니다. 두 저장소는 파일마다 작은 Bloom filter를 메모리에 두고 먼저 물어봅니다.

## 16비트짜리 필터를 손으로 따라갑니다

Bloom filter는 Burton Bloom이 1970년 논문에서 내놓은 자료 구조입니다. 처음에는 모두 0인 비트 배열 하나와 해시 함수 여러 개로 이뤄집니다. 각 해시 함수는 키를 받아 배열의 칸 번호 하나를 돌려줍니다. [HashMap](/posts/hashmap-inside/)처럼 해시 값으로 칸을 고르지만, 칸에 키를 저장하지 않고 비트 하나만 1로 켭니다.

비트 16개(m = 16)에 해시 함수 3개(k = 3)를 씁니다. 아래 해시 값은 설명을 위해 정한 값입니다.

- `user:1`을 넣으면 해시가 1, 6, 11번 칸을 가리켜 세 비트를 켭니다.
- `user:2`를 넣으면 4, 6, 14번 칸을 켭니다. 6번은 이미 1이라 그대로입니다.

조회할 때도 같은 해시 세 개를 계산하고 그 칸의 비트를 봅니다.

```bits
title: 키 두 개를 넣은 16비트 필터에 두 키를 물어보면
desc: 위 줄은 칸 번호입니다. 1로 켜진 칸은 1, 4, 6, 11, 14번 다섯 개입니다.
rows:
  - label: 칸 번호
    cells: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]
  - label: "user:3 → 1, 4, 9번. 9번이 0이라 확실히 없음"
    cells: [0, { v: 1, tone: green }, 0, 0, { v: 1, tone: green }, 0, 1, 0, 0, { v: 0, tone: red }, 0, 1, 0, 0, 1, 0]
  - label: "user:4 → 4, 11, 14번. 모두 1이라 있을 수도 있음"
    cells: [0, 1, 0, 0, { v: 1, tone: orange }, 0, 1, 0, 0, 0, 0, { v: 1, tone: orange }, 0, 0, { v: 1, tone: orange }, 0]
```

`user:3`의 9번 칸이 0이라는 건 9번을 가리킨 키를 한 번도 넣지 않았다는 뜻입니다. 그래서 `user:3`은 **확실히 없습니다**. 지우는 일이 없다면 넣은 키를 없다고 답하는 일(거짓 음성)은 생기지 않습니다.

`user:4`는 넣은 적이 없는데 세 칸이 모두 1입니다. 4번과 14번은 `user:2`가, 11번은 `user:1`이 켰습니다. 이렇게 없는 키를 있을 수도 있다고 답하는 것이 거짓 양성(false positive)입니다. 필터는 키를 저장하지 않으므로 정말 넣은 키와 구별하지 못합니다.

## 거짓 양성은 얼마나 생길까

지금 필터에는 16칸 중 5칸이 켜져 있습니다. 새 키의 해시 세 개가 서로 상관없이 아무 칸이나 고른다면, 세 칸이 모두 켜진 칸일 확률은 `(5/16)³ = 125/4096 ≈ 3.1%`입니다.

키를 넣기 전에 미리 계산할 수도 있습니다. 해시 하나가 특정 칸을 고르지 않을 확률은 `1 − 1/m`입니다. 키 n개를 넣으면 해시를 kn번 계산하므로 그 칸이 끝까지 0일 확률은 `(1 − 1/m)^(kn)`이고, 이 값은 `e^(−kn/m)`에 가깝습니다. 조회할 키의 k칸이 모두 1일 확률이 거짓 양성 확률입니다.

```text
p ≈ (1 − e^(−kn/m))^k
```

[Summary Cache 논문](https://pages.cs.wisc.edu/~cao/papers/summary-cache/node8.html)이 이 식을 쓰고, RocksDB 소스의 [`StandardFpRate`](https://github.com/facebook/rocksdb/blob/v11.14.0/util/bloom_impl.h#L32-L36)도 같은 식을 계산합니다. 앞의 예에 넣으면 `e^(−6/16) ≈ 0.687`이라 `(1 − 0.687)³ ≈ 3.1%`로, 켜진 칸을 세어 구한 값과 거의 같습니다.

## 키당 비트 수와 해시 개수를 고릅니다

식에서 m과 n은 `m/n`, 곧 키당 비트 수로만 나옵니다. 키가 열 배 늘면 비트도 열 배 늘려야 같은 확률이 나옵니다.

해시를 적게 쓰면 조회할 때 보는 칸이 적어 쉽게 통과합니다. 많이 쓰면 키마다 켜는 칸이 늘어 배열이 금방 1로 찹니다. 확률이 가장 낮은 해시 개수는 `k = (m/n) × ln 2 ≈ 0.69 × m/n`입니다. 이때 비트의 약 절반이 1이고, 확률은 약 `0.6185^(m/n)`입니다.

키당 10비트라면 `k = 6.9`이니 7개를 씁니다. `(1 − e^(−0.7))⁷ ≈ 0.82%`입니다. 거꾸로 목표 확률 p에서 키당 비트 수를 구하면 `m/n = −ln p ÷ (ln 2)²`입니다. 1%면 `4.605 ÷ 0.4805 ≈ 9.6`비트입니다.

```bars
title: 해시 개수를 알맞게 골랐을 때 키당 비트 수와 거짓 양성 확률
desc: 막대는 로그 눈금입니다. 공식으로 구한 근삿값입니다.
scale: log
rows:
  - { t: 키당 4.8비트, v: 10, label: 약 10%, tone: red }
  - { t: 키당 9.6비트, v: 1, label: 약 1%, tone: orange }
  - { t: 키당 14.4비트, v: 0.1, label: 약 0.1%, tone: green }
foot: "키당 약 4.8비트(ln 10 ÷ (ln 2)²)를 더할 때마다 확률이 10분의 1이 됩니다."
```

키 1억 개를 1%로 걸러 내려면 `9.6 × 10⁸`비트, 약 120MB가 듭니다. 키가 16바이트라면 키만 담아도 1.6GB입니다.

해시마다 메모리의 다른 자리를 읽으니 해시 개수는 조회 속도에도 영향을 줍니다. RocksDB의 새 구현은 키당 10비트에서 해시를 [6개만](https://github.com/facebook/rocksdb/blob/v11.14.0/util/bloom_impl.h#L156-L174) 쓰고 모두 CPU 캐시 줄 하나 안에 놓습니다. 표준 공식으로는 6개가 0.84%로 7개(0.82%)와 거의 같습니다.

## 저장소는 파일마다 필터를 둡니다

RocksDB는 `filter_policy`를 설정하면 [새 SST 파일마다](https://github.com/facebook/rocksdb/wiki/RocksDB-Bloom-Filter) Bloom filter를 넣고, 파일을 열 때 필터를 메모리에 올립니다. 위키의 예는 `NewBloomFilterPolicy(10, false)`, 곧 키당 10비트이고, RocksDB 구현에서는 9.9비트가 1%라고 적습니다. 전체 키로 만든 필터는 키 하나를 찾는 조회에만 쓰이고 범위 조회에는 쓰이지 않습니다.

```seq
title: 파일 세 개에 없는 키를 조회할 때
actors: [조회, 메모리의 필터, 디스크의 파일]
msgs:
  - { from: 조회, to: 메모리의 필터, t: 파일 1에 있나 }
  - { from: 메모리의 필터, to: 조회, t: 확실히 없음, dash: true, tone: green }
  - { from: 조회, to: 메모리의 필터, t: 파일 2에 있나 }
  - { from: 메모리의 필터, to: 조회, t: 있을 수도 있음, dash: true, tone: orange }
  - { from: 조회, to: 디스크의 파일, t: 파일 2를 읽음, tone: orange }
  - { from: 디스크의 파일, to: 조회, t: 없음(거짓 양성), dash: true }
  - { from: 조회, to: 메모리의 필터, t: 파일 3에 있나 }
  - { from: 메모리의 필터, to: 조회, t: 확실히 없음, dash: true, tone: green }
```

Cassandra는 [SSTable마다](https://cassandra.apache.org/doc/5.0/cassandra/managing/operating/bloom_filters.html) 파티션 키로 만든 필터를 JVM 힙 밖의 메모리에 둡니다. 확률은 표 옵션 `bloom_filter_fp_chance`로 정합니다. Cassandra 5.0의 기본값은 LeveledCompactionStrategy를 쓰는 표가 0.1, 나머지가 [0.01](https://github.com/apache/cassandra/blob/cassandra-5.0.9/src/java/org/apache/cassandra/schema/CompactionParams.java#L261-L264)입니다.

실제로 얼마나 틀리는지는 노드에서 `nodetool tablestats <키스페이스>.<표>`로 봅니다. 출력의 [`Bloom filter false ratio`](https://github.com/apache/cassandra/blob/cassandra-5.0.9/src/java/org/apache/cassandra/tools/nodetool/stats/TableStatsPrinter.java#L129-L131) 줄이 거짓 양성 비율이고, `Bloom filter space used` 줄이 필터가 쓰는 공간입니다.

> [!WARNING]
> Cassandra에서 `bloom_filter_fp_chance`를 바꿔도 기존 SSTable의 필터는 그대로입니다. 여러 SSTable을 합쳐 새로 쓰는 compaction이 그 파일을 다시 쓸 때 바뀝니다. `nodetool upgradesstables -a`로 바로 바꾸면 모든 SSTable을 다시 쓰므로 디스크 부하가 적은 시간에 한 노드씩 합니다. Cassandra 5.0의 [계산표](https://github.com/apache/cassandra/blob/cassandra-5.0.9/src/java/org/apache/cassandra/utils/BloomCalculations.java#L43-L66)로는 0.1이 키당 5비트, 0.01이 키당 10비트라 0.1에서 0.01로 낮추면 필터 메모리가 두 배가 됩니다. 공식 문서는 약 세 배라고 적지만, 앞의 식으로도 4.8비트가 9.6비트가 되니 두 배입니다.

## 넣은 키는 지울 수 없습니다

`user:1`을 지우려고 1, 6, 11번 비트를 0으로 되돌리면 6번을 같이 쓰던 `user:2`도 없다고 나옵니다. 거짓 음성이 생기니 기본 Bloom filter에서는 비트를 끌 수 없습니다.

Summary Cache 논문은 칸마다 카운터를 함께 두는 방법을 씁니다. 키를 넣으면 카운터를 1 올리고 지우면 1 내립니다. 논문은 카운터 하나에 4비트면 넘칠 일이 거의 없다고 계산합니다. 대신 카운터에 비트 배열의 네 배 메모리가 듭니다. 이 방식을 counting Bloom filter라고 합니다.

RocksDB와 Cassandra는 카운터를 두지 않습니다. 파일을 고치지 않으니 필터도 파일을 쓸 때 한 번 만들면 됩니다. 키를 지우면 삭제 표시가 새 파일에 쓰이고, compaction이 파일을 다시 쓰며 키를 뺄 때 필터도 새로 만들어집니다.
