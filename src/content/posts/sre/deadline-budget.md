---
title: "앱은 3초 만에 포기했는데 서버는 왜 DB를 30초나 기다릴까"
description: "재고 조회 한 건을 따라가며 다음 서버에 넘길 시간을 계산하고, Go에서 요청을 취소하면 어디까지 신호가 가는지 확인합니다."
category: sre
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "앱의 마감 시각과 취소 신호가 전달되지 않으면 재고 서버는 앱이 포기한 뒤에도 자신이 정한 30초까지 DB 응답을 기다릴 수 있습니다."
  - "요청 전체의 마감 시각을 한 번 정하고, 다음 호출에는 남은 시간과 그 호출의 제한 시간 중 짧은 쪽을 줍니다."
  - "앱에서 요청을 취소했을 때 실행 중인 조회도 멈추려면 DB 드라이버와 DB가 취소를 지원해야 합니다."
tags: [타임아웃, deadline, gRPC, Go context, 쿼리 취소]
needs: [url-to-page]
next: [retry-storm, proxy-status]
sources:
  - { t: "Google SRE 책, 마감 시각과 취소 신호 전달", u: "https://sre.google/sre-book/addressing-cascading-failures/" }
  - { t: "gRPC, 호출 마감 시각과 남은 시간 계산", u: "https://grpc.io/docs/guides/deadlines/" }
  - { t: "gRPC, 호출 취소와 서버가 맡은 작업", u: "https://grpc.io/docs/guides/cancellation/" }
  - { t: "Go context, 마감 시각과 취소 신호를 이어받는 조건", u: "https://pkg.go.dev/context" }
  - { t: "Go database/sql, QueryContext와 드라이버의 취소 지원", u: "https://pkg.go.dev/database/sql" }
---

사려는 운동화가 근처 매장에 남아 있는지 앱에서 확인합니다. 3초 뒤에 ‘재고를 불러오지 못했습니다’라는 안내가 뜹니다. 벌써 다른 매장을 보고 있는데 서버는 아직 첫 매장의 재고를 조회하고 있습니다.

## 같은 3초를 어디서부터 셀까

앱이 웹 서버에 재고를 묻습니다. 웹 서버는 매장 번호를 찾는 데 1초를 쓰고 재고 서버를 부릅니다. 재고 서버는 상품 번호를 찾는 데 1초를 더 쓰고 데이터베이스(DB)에 남은 수량을 묻습니다.

앱과 웹 서버는 각각 답을 3초까지 기다립니다. 재고 서버는 DB 응답을 30초까지 기다린다고 해 봅니다. 앱이 포기해도 웹 서버에 알리지 않고, 웹 서버도 재고 서버에 알리지 않습니다.

파이썬으로 모의 시계를 만듭니다. `now`는 앱이 요청을 보낸 뒤 흐른 시간입니다. 실제로 기다리는 대신 다음 호출을 준비하는 데 쓴 시간(`delay`)만큼 숫자를 늘립니다.

파이썬 3.6 이상이 설치된 내 리눅스 PC의 Bash에서 빈 작업 폴더를 만들고 파일을 저장합니다.

```bash
work=$(mktemp -d /tmp/deadline.XXXXXXXX) && cd "$work" &&
cat > budget.py <<'PY'
import sys

shared = sys.argv[1] == "shared"
deadline = 3
now = 0
for delay, call, limit in [
    (0, "앱 → 웹 서버", 3),
    (1, "웹 서버 → 재고 서버", 3),
    (1, "재고 서버 → DB", 30),
]:
    now += delay
    wait = limit
    if shared:
        wait = min(limit, deadline - now)
    if wait <= 0:
        print(f"{call}  호출 생략")
        break
    print(f"{call}  {now}초부터 {now + wait}초까지 (최대 {wait}초)")
PY
```

각자 정한 제한 시간(`limit`)을 다 쓰면 언제 대기가 끝나는지 봅니다. 같은 PC의 작업 폴더에서 `separate`로 실행합니다.

```console
$ python3 budget.py separate
앱 → 웹 서버  0초부터 3초까지 (최대 3초)
웹 서버 → 재고 서버  1초부터 4초까지 (최대 3초)
재고 서버 → DB  2초부터 32초까지 (최대 30초)
```

첫 두 줄의 대기 시간은 똑같이 3초입니다. 그런데 웹 서버는 앱보다 1초 늦게 기다리기 시작했습니다. 앱이 포기한 순간에도 웹 서버에는 1초가 남아 있습니다.

```spans
title: 앱이 포기한 뒤에도 두 서버가 기다리는 시간
desc: DB가 응답하지 않고 각자 정한 시간만큼 기다리는 경우입니다.
axis: { from: 0, to: 32, step: 4, unit: 초 }
rows:
  - t: 앱
    bars: [{ from: 0, to: 3, tone: blue }]
  - t: 웹 서버
    bars:
      - { from: 1, to: 3, tone: blue }
      - { from: 3, to: 4, tone: red }
  - t: 재고 서버
    bars:
      - { from: 2, to: 3, tone: blue }
      - { from: 3, to: 32, t: 앱이 포기한 뒤 29초, tone: red }
foot: 앱과 웹 서버는 대기를 끝내도 다음 서버에 취소 신호를 보내지 않습니다.
```

앱이 포기한 순간, 재고 서버가 DB에 요청을 보낸 지는 1초밖에 안 됐습니다. 재고 서버가 [DB 연결을 하나 빌려](/posts/littles-law/) 대기가 끝날 때 돌려준다고 해 봅니다. 그러면 **29초 동안 다른 요청은 그 연결을 쓸 수 없습니다.**

## 연결은 금방 됐는데 응답이 늦습니다

정해 둔 시간이 지나 대기를 끝내는 일을 타임아웃(timeout)이라고 합니다. 설정에서 ‘3초’를 찾았다면 어느 구간에 걸린 제한인지부터 봅니다.

Go로 HTTP 요청을 보내는 경우를 봅니다. [`Dialer.Timeout`](https://pkg.go.dev/net#Dialer)은 새 연결을 맺는 시간을 제한합니다. 이미 연결을 맺었다면 이 제한은 응답을 기다리는 동안에는 적용되지 않습니다.

[`ResponseHeaderTimeout`](https://pkg.go.dev/net/http#Transport)은 요청을 다 보낸 뒤 응답 머리글이 올 때까지 기다리는 시간입니다. 머리글을 받은 뒤 본문을 읽는 데는 이 제한이 적용되지 않습니다.

앞에서 앱이 정한 3초는 요청 전체에 걸린 제한입니다. Go에서는 [`http.Client.Timeout`](https://pkg.go.dev/net/http#Client)이나 요청에 넘긴 `context.WithTimeout`으로 정합니다. 연결을 맺는 시간도, 응답 본문을 다 읽는 시간도 포함합니다.

낮 12시 정각에 보낸 요청이라면 12시 00분 03초까지만 기다립니다. 이처럼 **기다리기를 끝낼 시각**을 마감 시각(deadline)이라고 합니다.

## DB에 남은 시간은 1초입니다

앱에서 요청을 보낸 순간을 0초로 잡으면 마감은 3초입니다. 웹 서버가 재고 서버를 부를 때는 `3 - 1 = 2`초가 남습니다. 재고 서버가 DB를 부를 때는 `3 - 2 = 1`초만 남습니다.

코드의 `min(limit, deadline - now)`는 호출별 제한 시간과 남은 시간 중 짧은 쪽을 고릅니다. DB에 30초까지 줄 수 있어도 이번에는 1초만 줍니다. 반대로 DB 대기 한도가 0.5초라면 0.5초만 기다립니다. 남은 시간이 0 이하면 호출을 건너뜁니다.

같은 PC의 작업 폴더에서 이번에는 `shared`로 마감 시각을 공유하고 다시 확인합니다.

```console
$ python3 budget.py shared
앱 → 웹 서버  0초부터 3초까지 (최대 3초)
웹 서버 → 재고 서버  1초부터 3초까지 (최대 2초)
재고 서버 → DB  2초부터 3초까지 (최대 1초)
```

마지막 줄에서 재고 서버가 대기를 끝낼 시각이 32초에서 3초로 당겨졌습니다. 다만 3초가 되는 순간에 DB가 답하면 앱까지 전달할 시간이 없습니다. 응답을 만들어 돌려주는 데 0.2초를 남겨 두려면 DB에는 `1 - 0.2 = 0.8`초까지만 줍니다.

## 마감 전에 취소하면 어디까지 전달될까

이번에는 3초가 채 지나기 전에 사용자가 다른 매장을 골랐습니다. 앱은 더 기다릴 필요가 없어 첫 조회를 취소합니다.

다른 서버의 함수를 호출하는 통신 방식 중 하나가 gRPC입니다. gRPC에서는 앱이 호출을 취소하면 서버에 취소 신호를 보냅니다. 정해 둔 마감 시각이 지나면 앱이 따로 취소하지 않아도 gRPC가 호출을 취소합니다.

Go에서는 `Context`에 요청의 마감 시각과 취소 신호를 담습니다. 앱이 웹 서버를 호출할 때도 gRPC를 쓴다고 가정합니다. 웹 서버는 재고 서버를 호출할 때 앱의 요청과 함께 받은 `Context`를 그대로 넘깁니다. 그러면 Go의 gRPC는 마감까지 남은 시간만 계산해 재고 서버에 보냅니다. 도중에 앱이 요청을 취소하면 재고 서버로 보낸 호출도 취소합니다.

중간에 `context.Background()`로 새로 시작하면 어떻게 될까요? 앞에서 정한 마감도 취소 신호도 이어지지 않습니다.

취소 신호만 따로 시험해 봅니다. `WithTimeout`으로 제한 시간이 30초인 `Context`를 두 개 만듭니다. `a`는 `Background()`에서, `b`는 원래 요청을 나타내는 `req`에서 만듭니다.

Go가 설치된 내 리눅스 PC의 Bash에서 새 작업 폴더를 만들고 파일을 저장합니다.

```bash
work=$(mktemp -d /tmp/cancel.XXXXXXXX) && cd "$work" &&
cat > cancel.go <<'GO'
package main

import (
    "context"
    "fmt"
    "time"
)

func main() {
    req, cancel := context.WithCancel(context.Background())
    a, stopA := context.WithTimeout(context.Background(), 30*time.Second)
    defer stopA()
    b, stopB := context.WithTimeout(req, 30*time.Second)
    defer stopB()

    cancel()
    <-b.Done()
    fmt.Println("따로 만든 경우:", a.Err())
    fmt.Println("요청을 이어받은 경우:", b.Err())
}
GO
```

`cancel()`로 원래 요청을 취소합니다. `<-b.Done()`은 `b`가 취소 신호를 받을 때까지 기다립니다. 같은 PC의 작업 폴더에서 두 값에 어떤 오류가 남았는지 봅니다.

```console
$ go run cancel.go
따로 만든 경우: <nil>
요청을 이어받은 경우: context canceled
```

첫 줄의 `<nil>`은 아직 오류가 없다는 뜻입니다. 둘째 줄에만 취소됐다는 표시가 나옵니다. 여기까지 확인한 건 **`b`에 취소 신호가 도착했다는 사실**입니다.

## DB에서도 조회가 끝났을까

서버에서 이미 시작한 일을 멈추려면 그 일을 맡은 코드가 취소 신호를 확인해야 합니다. 재고 서버라면 DB를 호출하는 줄을 봅니다.

Go의 표준 패키지 `database/sql`에서 `db.Query`는 내부적으로 `context.Background()`를 씁니다. 앞에서 본 `a`처럼 요청이 취소돼도 알 수 없습니다.

Go 1.8부터는 `db.QueryContext(ctx, query)`를 쓸 수 있습니다. 첫 번째 자리에 요청에서 받은 `Context`를, 두 번째 자리에 조회문을 넣습니다. Go와 DB 사이에서 통신을 맡은 프로그램을 드라이버라고 합니다. 드라이버가 취소를 지원하지 않으면 이 함수도 실행 중인 조회가 끝날 때까지 기다립니다.

처음에 본 32초는 재고 서버가 기다릴 수 있는 마지막 시각입니다. DB가 언제 일을 멈췄는지는 이 숫자로 알 수 없습니다. 재고 서버 로그에서 취소 신호를 받은 시각을 찾습니다. 그다음 DB 서버 로그에서 같은 조회가 그때 취소됐는지 봅니다.

DB가 PostgreSQL이고 드라이버가 취소를 서버에 전했다면, 서버 로그에 다음 줄이 남습니다. [PostgreSQL 19 소스](https://github.com/postgres/postgres/blob/REL_19_0/src/backend/tcop/postgres.c#L3518-L3545)에 있는 오류 문구입니다.

```text
ERROR:  canceling statement due to user request
```

이 줄의 시각이 재고 서버가 취소 신호를 받은 시각과 가까우면 취소가 DB까지 닿은 것입니다. 이 줄이 없고 [`log_min_duration_statement`](https://www.postgresql.org/docs/19/runtime-config-logging.html)로 남긴 실행 시간 기록에 그 조회가 한참 뒤에 끝났다고 나오면, 취소는 DB에 닿지 않았습니다.

앱이 취소를 놓쳐도 DB가 스스로 멈추게 하려면 서버 쪽 [`statement_timeout`](https://www.postgresql.org/docs/19/runtime-config-client.html#GUC-STATEMENT-TIMEOUT)을 씁니다. 시험 DB 서버에서 재고 서버의 계정 `app`에만 먼저 겁니다. 이 설정은 그 서버의 모든 DB에 적용됩니다. 관리자 계정의 `psql`에서 지금 값을 확인한 뒤 바꿉니다.

```sql
SELECT rolconfig FROM pg_roles WHERE rolname = 'app';
ALTER ROLE app SET statement_timeout = '5s';
```

처음 조회 결과에 `statement_timeout`이 이미 있으면 그 값을 적어 둡니다. 새 값은 `app`이 새로 맺는 연결부터 적용됩니다. 5초를 넘긴 조회는 `ERROR:  canceling statement due to statement timeout`으로 멈춥니다. 되돌릴 때는 `ALTER ROLE app RESET statement_timeout;`을 실행하거나 적어 둔 값으로 다시 `SET` 합니다.
