---
title: "내일 만료될 Redis 키가 왜 벌써 사라졌을까"
description: "오늘 밤 만료될 접시 정보는 남고 내일 만료될 머그잔 정보가 먼저 사라진 이유를 Redis의 메모리 정책과 삭제 통계로 짚어 봅니다."
category: data
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "Redis가 계산한 메모리 사용량이 한도(`maxmemory`)를 넘으면 정책에 따라 만료 전에도 키를 지울 수 있습니다."
  - "Redis 8.12에서 `allkeys-lru`는 전체 키를, `volatile-lru`는 만료 시각이 있는 키만 퇴출 후보로 삼습니다."
  - "`INFO stats`에서 `expired_keys`는 만료로 지운 키 수입니다. `evicted_keys`는 메모리 한도 때문에 지운 키 수입니다."
tags: [Redis, TTL, maxmemory, eviction, LRU, LFU]
needs: [redis-expiry, redis-encoding, free-memory]
next: [cache-stale-fill]
sources:
  - { t: "Redis 공식 문서, 메모리 한도와 키를 고르는 정책", u: "https://redis.io/docs/latest/develop/reference/eviction/" }
  - { t: "Redis INFO, 메모리 설정과 만료·퇴출 통계", u: "https://redis.io/docs/latest/commands/info/" }
  - { t: "Redis 8.12.2 소스, 메모리 사용량 계산과 퇴출 후보 선정", u: "https://github.com/redis/redis/blob/8.12.2/src/evict.c" }
  - { t: "Redis 8.12.2 소스, INFO 출력과 통계 초기화", u: "https://github.com/redis/redis/blob/8.12.2/src/server.c" }
  - { t: "Redis 공식 문서, 메모리 한도를 넘었을 때의 OOM 오류", u: "https://redis.io/docs/latest/develop/reference/errors/common/oom/" }
---

쇼핑몰에서 상품 페이지를 빨리 띄우려고 상품 정보를 Redis에 복사해 둡니다. 이렇게 저장한 사본을 캐시라고 합니다. 머그잔 정보는 내일 만료되도록 저장했는데 오늘 오후에 벌써 캐시에서 사라졌습니다. 정작 오늘 밤에 만료될 접시 정보는 그대로 있습니다.

## Redis에 메모리 한도가 있는지 봅니다

Redis에서 상품 정보를 찾을 때 쓰는 이름이 키입니다. 키가 [만료되기까지 남은 시간](/posts/redis-expiry/)을 TTL이라고 합니다. TTL이 길어도 Redis는 새 데이터를 담을 자리가 필요하면 키를 지울 수 있습니다. 이렇게 메모리를 확보하려고 키를 지우는 일을 **퇴출(eviction)**이라고 합니다.

여기서는 상품 캐시로 Redis Open Source 8.12 한 대를 씁니다. `INFO`로 서버 정보를 조회합니다. 서버에서 [`redis-cli`](https://redis.io/docs/latest/develop/tools/cli/)로 기본 포트에 접속할 수 있고 `INFO`를 실행할 권한이 있어야 합니다.

Redis 서버의 터미널에서 `grep`으로 `INFO` 출력 중 두 줄만 골라 봅니다. 메모리 한도는 100MiB로, 정책은 `volatile-lru`로 설정했다고 가정합니다. 아래는 [Redis 8.12의 출력 형식](https://github.com/redis/redis/blob/8.12.2/src/server.c#L6950-L6952)을 따른 예시입니다.

```console
$ redis-cli INFO memory | grep -E '^(maxmemory|maxmemory_policy):'
maxmemory:104857600
maxmemory_policy:volatile-lru
```

`maxmemory`는 Redis에 설정한 메모리 한도입니다. 단위가 바이트라서 100MiB가 `100 × 1,024 × 1,024 = 104,857,600`으로 나옵니다. 이 값이 0이면 Redis는 메모리 한도를 따로 두지 않습니다.

오후에 행사 상품 목록을 한꺼번에 저장하면서 Redis가 계산한 사용량이 100MiB를 넘었다고 해 봅니다. [서버에 여유 메모리](/posts/free-memory/)가 있어도 Redis는 둘째 줄의 정책(`maxmemory_policy`)에 따라 지울 키를 고릅니다.

## 만료 시각이 있으면 후보에 듭니다

`volatile-lru`를 두 부분으로 나눠 읽어 봅니다. 앞의 `volatile`은 만료 시각을 정해 둔 키 중에서만 고른다는 뜻입니다. 이 자리에 `allkeys`가 오면 만료 시각이 없는 키도 후보가 됩니다.

뒤의 `lru`는 마지막으로 사용한 지 가장 오래된 키를 우선해서 지운다는 뜻입니다. LRU는 Least Recently Used의 줄임말입니다. 보통은 상품 정보를 [읽기만 해도](https://github.com/redis/redis/blob/8.12.2/src/db.c#L332-L347) 마지막 사용 시각이 바뀝니다. 8.12.2의 [`lrm`으로 끝나는 정책](https://github.com/redis/redis/blob/8.12.2/redis.conf#L1266-L1287)에서는 읽기가 이 시각을 바꾸지 않습니다.

머그잔과 접시 외에 상품 분류표와 행사 목록도 같은 Redis에 들어 있습니다. 분류표와 행사 목록에는 만료 시각을 정하지 않았습니다.

```compare
title: Redis 8.12에서 maxmemory를 넘어 키 하나를 지울 때
desc: 분류표를 읽고 머그잔과 접시를 차례로 조회한 뒤 행사 목록을 저장했습니다.
panels:
  - t: allkeys-lru
    tone: blue
    list:
      - 분류표 · 만료 시각 없음
      - 머그잔 · 내일 만료
      - 접시 · 오늘 밤 만료
      - 행사 목록 · 만료 시각 없음
    note: 네 키 중 분류표를 먼저 지웁니다.
  - t: volatile-lru
    tone: orange
    list:
      - 분류표 · 후보에서 제외
      - 머그잔 · 내일 만료
      - 접시 · 오늘 밤 만료
      - 행사 목록 · 후보에서 제외
    note: 두 상품 중 머그잔을 먼저 지웁니다.
foot: 마지막 사용 시각이 서로 다르고, 각 정책에서 후보에 든 키를 모두 비교한 예입니다.
```

`volatile-lru`에서 만료 시각은 **후보에 넣을지** 정할 때만 씁니다. 접시가 오늘 밤에 만료되더라도 머그잔을 읽은 지 더 오래됐으니 머그잔을 먼저 지웁니다. 처음부터 머그잔의 만료일을 모레로 잡았어도 결과는 같습니다. 만료가 가까운 키부터 지우고 싶다면 `volatile-ttl` 정책을 씁니다.

## 가장 오래 안 쓴 키가 남을 수도 있습니다

전체 키를 사용 순서대로 줄 세워 두려면 메모리가 더 듭니다. 그래서 Redis는 후보 중 일부를 무작위로 뽑아 마지막 사용 시각을 비교합니다. Redis 3.0부터는 앞서 뽑아 둔 후보도 다음 비교에 씁니다.

예를 들어 지난주부터 아무도 찾지 않은 찻잔이 있어도 이번에 뽑히지 않으면 비교에서 빠질 수 있습니다. 이렇게 사용 순서를 어림잡는 방식을 근사 LRU라고 합니다.

Redis 4.0부터는 얼마나 자주 썼는지 따지는 LFU(Least Frequently Used)도 고를 수 있습니다. `allkeys-lfu`와 `volatile-lfu`도 앞부분으로 후보를 정하고 일부만 뽑아 비교합니다.

Redis는 LFU를 쓸 때 키마다 점수를 매겨 사용 빈도를 어림잡습니다. 기본 설정에서는 점수가 높아질수록 다음 조회 때 [점수가 오를 확률](https://github.com/redis/redis/blob/8.12.2/src/evict.c#L290-L319)이 낮아집니다. 오랫동안 쓰지 않은 키는 점수를 깎은 뒤 비교합니다.

오늘 아침부터 머그잔은 여러 번 조회했고 접시는 방금 딱 한 번 조회했다고 해 봅니다. 두 키 중 하나를 지운다면 LRU에서는 방금 읽은 접시가 남습니다. LFU는 점수가 낮은 키를 먼저 지우므로 머그잔의 점수가 더 높으면 머그잔이 남습니다.

## 한도를 넘었는데 지울 키가 없다면

만료 시각이 있는 상품 정보를 다 지워도 분류표와 행사 목록만으로 한도를 넘을 수 있습니다. 둘 다 만료 시각이 없다면 `volatile-lru`로는 더 지울 키가 없습니다.

이때 새 상품을 저장하는 `SET`은 [메모리가 부족하다는 오류(`OOM`)](https://redis.io/docs/latest/develop/reference/errors/common/oom/)를 돌려줍니다. 남은 분류표는 `GET`으로 계속 읽을 수 있습니다. `noeviction`은 처음부터 퇴출을 허용하지 않으므로 한도를 넘으면 같은 쓰기 오류가 납니다.

분류표와 행사 목록도 원본에서 다시 가져올 수 있다면 `allkeys-lru`를 쓸 수 있습니다. 두 키를 퇴출 대상에서 빼려면 지금처럼 만료 시각을 두지 않고 `volatile-lru`를 씁니다. 이때는 분류표와 행사 목록이 커질수록 상품 정보를 담을 공간이 줄어듭니다. Redis 8.12부터는 `allkeys-lru`를 써도 두 키만 퇴출 후보에서 뺄 수 있습니다. Redis 서버의 터미널에서 [`BLESS SET`](https://redis.io/docs/latest/commands/bless-set/)을 키마다 실행합니다. 마지막 인자 `NO-EVICT`는 꼭 넣어야 합니다. 분류표 키가 `demo:categories`라면 `redis-cli BLESS SET demo:categories NO-EVICT`이고, 처음 보호하면 1, 이미 보호한 키면 0을 돌려줍니다. 보호를 풀 때는 `BLESS CLEAR`를 씁니다. 이 명령의 ACL 범주는 `@dangerous`라서 권한이 따로 필요할 수 있습니다.

보호한 키도 `maxmemory`를 차지합니다. [공식 문서](https://redis.io/docs/latest/develop/reference/eviction/)에 따르면 보호한 키 때문에 퇴출로 한도를 맞추지 못하면 사용량이 `maxmemory`의 1.25배를 넘을 때부터 쓰기가 `OOM`으로 실패합니다.

## 만료와 퇴출은 어디에 기록될까

`INFO stats`에서 `expired_keys`는 만료로 지운 키 수이고 `evicted_keys`는 메모리 한도 때문에 지운 키 수입니다. 둘 다 서버 전체의 누적값이라서 상품이 사라진 시간에 얼마나 늘었는지 봅니다.

Redis 서버의 터미널에서 행사 목록을 저장하기 직전에 두 값을 읽습니다. 아직 만료되거나 퇴출된 키가 없다고 가정합니다. 아래는 [Redis 8.12의 통계 출력 형식](https://github.com/redis/redis/blob/8.12.2/src/server.c#L7160-L7165)을 따른 예시입니다.

```console
$ redis-cli INFO stats | grep -E '^(expired_keys|evicted_keys):'
expired_keys:0
evicted_keys:0
```

행사 목록을 저장한 뒤 같은 서버의 터미널에서 다시 확인합니다. 아래는 그사이 만료 없이 키 하나만 퇴출됐을 때 같은 형식을 따른 예시입니다.

```console
$ redis-cli INFO stats | grep -E '^(expired_keys|evicted_keys):'
expired_keys:0
evicted_keys:1
```

두 번 읽는 사이에 Redis를 재시작하거나 [통계를 초기화](https://redis.io/docs/latest/commands/config-resetstat/)하지 않았는지 확인합니다. 누적값이 중간에 0으로 돌아가면 두 값의 차이로 퇴출 건수를 구할 수 없습니다.

두 출력을 보면 `expired_keys`는 그대로이고 `evicted_keys`만 0에서 1로 늘었습니다. 이 서버에서 키 하나가 퇴출됐지만 **어느 키인지는 통계에 나오지 않습니다**.

[키 알림](https://redis.io/docs/latest/develop/pubsub/keyspace-notifications/)은 기본으로 꺼져 있습니다. Redis 서버의 터미널에서 `redis-cli CONFIG GET notify-keyspace-events`로 지금 값을 적어 둔 뒤 `redis-cli CONFIG SET notify-keyspace-events Ee`로 미리 켜 둡니다. 되돌릴 때는 적어 둔 값으로 다시 `CONFIG SET`을 합니다. `E`는 이벤트 이름 채널을, `e`는 퇴출 알림을 뜻하며, 0번 데이터베이스의 알림은 `__keyevent@0__:evicted` 채널로 갑니다. 알림은 보내고 끝이라서 구독하는 쪽 연결이 끊긴 동안의 알림은 다시 받을 수 없습니다. 애플리케이션이 이 알림을 기록해 뒀다면 퇴출된 키의 이름도 확인할 수 있습니다. 행사 목록을 저장한 시각의 `evicted` 기록에서 머그잔 키를 찾습니다.
