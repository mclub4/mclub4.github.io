---
title: "앱 서버를 늘렸더니 왜 새 서버만 DB 접속이 막힐까"
description: "앱 서버를 세 대에서 네 대로 늘릴 때 배포 중에 겹치는 서버와 배치 작업까지 세어 HikariCP 풀 하나에 연결을 몇 개까지 둘지 계산합니다."
category: data
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "기존 서버는 열어 둔 DB 연결을 다시 씁니다. 일반 계정이 접속할 자리가 다 차면 새 서버는 연결을 열 수 없습니다."
  - "`max_connections`에서 두 종류의 예약분을 뺀 값이 일반 계정의 접속 한도입니다. 전체 연결 수가 이 한도에 이르면 PostgreSQL 19는 일반 계정의 새 접속을 거절합니다."
  - "같은 DB 서버에 직접 접속하는 각 커넥션 풀의 최대 연결 수를 더합니다. 배포 중에 동시에 실행되는 서버의 연결과 배치 작업용, 조회용 연결도 포함합니다."
tags: [커넥션 풀, PostgreSQL, HikariCP, max_connections, maximumPoolSize]
needs: [littles-law]
next: [pool-nesting, pool-session]
sources:
  - { t: "PostgreSQL 19 매뉴얼, 서버의 연결 한도와 예약 연결", u: "https://www.postgresql.org/docs/19/runtime-config-connection.html#RUNTIME-CONFIG-CONNECTION-SETTINGS" }
  - { t: "PostgreSQL 19 소스, 일반 계정의 접속을 거절하는 조건과 오류 메시지", u: "https://github.com/postgres/postgres/blob/REL_19_0/src/backend/utils/init/postinit.c#L948-L973" }
  - { t: "HikariCP 7.1.0, minimumIdle과 maximumPoolSize", u: "https://github.com/brettwooldridge/HikariCP/blob/HikariCP-7.1.0/README.md" }
  - { t: "PostgreSQL 19 매뉴얼, psql의 접속 옵션과 CSV 출력", u: "https://www.postgresql.org/docs/19/app-psql.html" }
  - { t: "PostgreSQL 19 매뉴얼, pg_stat_activity에서 접속 계정과 프로세스 종류 확인하기", u: "https://www.postgresql.org/docs/19/monitoring-stats.html#MONITORING-PG-STAT-ACTIVITY-VIEW" }
---

주문 내역을 보여 주는 앱 서버가 세 대 있습니다. 점심시간을 앞두고 한 대를 더 켰습니다. 기존 세 대에서는 주문 내역이 잘 뜨는데 새 서버에서만 데이터베이스(DB) 연결 오류가 납니다.

## 연결 100개를 다 쓰기 전에 막힙니다

DB 서버 로그에는 다음 문구가 `FATAL` 수준으로 남습니다. PostgreSQL 19의 [접속 처리 코드](https://github.com/postgres/postgres/blob/REL_19_0/src/backend/utils/init/postinit.c#L948-L973)에서 이 문구를 확인할 수 있습니다.

```text
remaining connection slots are reserved for roles with the SUPERUSER attribute
```

앱 쪽에서는 이 문구가 바로 찍히지 않습니다. HikariCP 7.1.0은 풀을 채우다 실패한 연결을 [`DEBUG` 수준으로만 남깁니다](https://github.com/brettwooldridge/HikariCP/blob/HikariCP-7.1.0/src/main/java/com/zaxxer/hikari/pool/HikariPool.java#L508-L517). 요청이 `connectionTimeout`(기본 30초) 동안 연결을 받지 못하면 `Connection is not available, request timed out after ...` 예외가 납니다. 위 문구는 [그 예외의 원인(cause)](https://github.com/brettwooldridge/HikariCP/blob/HikariCP-7.1.0/src/main/java/com/zaxxer/hikari/pool/HikariPool.java#L704-L720)으로 붙어 나옵니다.

남은 자리는 최고 관리자만 쓸 수 있다는 뜻입니다. DB가 새 접속을 거절해도 이미 맺은 연결은 그대로 둡니다. 그래서 기존 서버는 그 연결로 주문 내역을 계속 읽을 수 있습니다.

다만 HikariCP는 [`maxLifetime`(기본 30분)](https://github.com/brettwooldridge/HikariCP/blob/HikariCP-7.1.0/README.md?plain=1#L217-L224)이 지나면 기존 연결을 닫고 새 연결을 엽니다. 이때 DB에 빈자리가 없으면 기존 서버도 새 연결을 열지 못해 같은 접속 오류를 받습니다.

DB 서버가 몇 자리를 남겨 두는지 확인해 봅니다. 접속이 막힌 뒤에는 조회용 계정도 들어가지 못할 수 있습니다. 같은 상황을 시험 서버에서 다시 만들어 봅니다. 앱 서버를 늘리기 전에 조회용 연결을 하나 열어 둡니다.

PostgreSQL 19 시험 서버와 접속 도구인 `psql` 19를 씁니다. 예시 주소와 DB 이름, 계정은 시험 서버에 맞게 바꿉니다. 조회 계정 `monitor`에는 다른 계정의 접속 정보도 볼 수 있는 `pg_read_all_stats` 권한이 있습니다.

내 PC의 터미널에서 접속해 [`SHOW`](https://www.postgresql.org/docs/19/sql-show.html)로 현재 설정을 읽습니다. `postgres=>` 뒤에는 SQL 문장을 입력합니다. 아래는 PostgreSQL 매뉴얼의 설정값과 `psql`의 CSV 출력 형식을 따른 예입니다.

```console
$ psql -Xq --csv -h db.example.com -U monitor -d postgres
postgres=> SHOW max_connections;
max_connections
100
postgres=> SHOW superuser_reserved_connections;
superuser_reserved_connections
3
postgres=> SHOW reserved_connections;
reserved_connections
0
```

`max_connections`는 DB 서버 한 대가 동시에 받을 수 있는 연결 수입니다. 기본값은 보통 100이지만 서버를 처음 만들 때 운영체제 설정에 따라 더 작아질 수 있습니다.

`superuser_reserved_connections`는 최고 관리자만 쓸 수 있도록 남겨 두는 연결 수입니다. 기본값은 3입니다.

[PostgreSQL 16부터](https://www.postgresql.org/docs/16/release-16.html)는 `reserved_connections`로 자리를 더 남겨 둘 수 있습니다. 이 자리는 `pg_use_reserved_connections` 권한이 있는 계정도 씁니다. 여기서는 기본값인 0이므로 추가로 빼는 수는 없습니다.

여기서는 두 권한이 모두 없는 계정을 일반 계정이라고 합니다. 위 설정에서 **전체 연결 수가 `100 - 3 - 0 = 97`개에 이르면** PostgreSQL 19는 일반 계정의 새 접속을 거절합니다.

## 한 대를 늘리면 연결이 몇 개 더 필요할까

여기서는 앱 서버 한 대에서 같은 프로그램을 두 번 띄웁니다. 이렇게 실행 중인 프로그램 하나하나를 프로세스라고 합니다. 두 프로세스는 각자 DB 연결을 모아 두고 요청마다 빌려줍니다. 이 연결 묶음이 커넥션 풀입니다.

두 풀은 같은 PostgreSQL 서버에 직접 접속합니다. 풀을 관리하는 자바 라이브러리로 HikariCP 7.1.0을 씁니다. `maximumPoolSize`는 **풀 하나가 열어 둘 수 있는 연결 수의 상한**입니다. 요청이 빌려 간 연결과 풀에 돌려준 연결을 합쳐 기본 10개입니다.

풀에서 쉬는 연결을 몇 개나 유지할지 정하는 값이 `minimumIdle`입니다. 따로 지정하지 않으면 `maximumPoolSize`와 같습니다. 그래서 새 서버는 첫 요청이 오기 전에도 연결을 `2 × 10 = 20`개까지 열려고 합니다.

마침 주문을 모아 한꺼번에 정산하는 배치 작업 두 개도 실행 중입니다. 작업마다 풀 하나에 연결을 10개씩 열어 둡니다. 앱 계정 `app`과 배치 계정 `batch`, 조회 계정 `monitor`는 모두 일반 계정입니다.

기존 앱이 `3 × 2 × 10 = 60`개, 배치가 `2 × 10 = 20`개를 열었습니다. 앞에서 열어 둔 조회용 연결까지 81개입니다. 다른 접속이 없다면 새 서버가 열 수 있는 연결은 `97 - 81 = 16`개뿐입니다.

새 서버가 17번째 연결을 시도하면 앞의 오류가 납니다. 이때 내 PC에서 열어 둔 `psql`로 계정별 연결 수를 셉니다. `postgres->`는 SQL 문장이 다음 줄로 이어진다는 표시입니다. 출력은 [`pg_stat_activity`](https://www.postgresql.org/docs/19/monitoring-stats.html#MONITORING-PG-STAT-ACTIVITY-VIEW) 매뉴얼과 `psql`의 CSV 형식을 따른 계산 예시입니다.

```console
postgres=> SELECT usename, count(*) AS connections
postgres-> FROM pg_stat_activity
postgres-> WHERE backend_type = 'client backend'
postgres-> GROUP BY usename ORDER BY count(*) DESC;
usename,connections
app,76
batch,20
monitor,1
```

`client backend`는 클라이언트 접속을 맡은 DB 쪽 프로세스입니다. 다음 명령을 기다리는 연결도 한 개로 셉니다. `app`의 76개는 기존 세 대의 60개에 새 서버의 16개를 더한 값입니다.

## 배포 중에 한 대가 더 뜹니다

앞으로 앱 서버를 네 대로 운영할 계획입니다. 배포할 때는 새 버전 한 대가 준비되면 이전 버전 한 대를 내린다고 해 봅니다. 이전 서버가 새 요청을 받지 않아도 풀을 닫기 전까지는 연결을 셉니다. 한 번에 한 대만 겹치면 앱 서버 다섯 대의 풀을 합쳐 `(4 + 1) × 2 = 10`개입니다.

```bars
title: 같은 DB 서버에 직접 접속하는 풀을 다 채우려면
desc: 앱 한 대에 풀 2개, 풀마다 상한 10개입니다. 배치 20개와 조회용 1개를 더합니다.
rows:
  - { t: 앱 3대 + 배치 + 조회, v: 81, label: 합계 최대 81개, tone: blue }
  - { t: 일반 계정 한도, v: 97, label: 97개, tone: ink }
  - { t: 앱 4대 + 배치 + 조회, v: 101, label: 합계 최대 101개, tone: orange }
  - { t: 배포 중 5대 + 배치 + 조회, v: 121, label: 합계 최대 121개, tone: red }
foot: 일반 계정만 접속하고 전체 100개 중 3개를 예약한 경우입니다. 97개를 넘는 만큼은 열 수 없습니다.
```

다섯 대일 때 풀을 다 채우려면 `10 × 10 + 20 + 1 = 121`개가 필요합니다. 상한을 더한 값이 97을 넘었다고 곧바로 오류가 나지는 않습니다. DB는 실제로 열린 연결을 셉니다. [요청이 평균 몇 개를 빌려 쓰는지](/posts/littles-law/)만 보면 풀에서 쉬는 연결을 놓칩니다.

## 풀 하나에 몇 개까지 둘 수 있을까

일반 계정 한도에서 배치와 조회용 연결을 먼저 뺍니다. 앱에 쓸 수 있는 연결은 `97 - 20 - 1 = 76`개입니다. 풀 10개에 똑같이 나누면 하나에 7개씩 돌아갑니다. 8개씩 두면 80개가 필요합니다.

네 번째 서버를 추가하기 전에 기존 세 대부터 풀 크기를 줄여 봅니다. 시험용 앱이 `hikari.properties`를 읽는다면 이 파일에 `maximumPoolSize=7`을 지정합니다. 기존 접속 설정은 그대로 두고 `minimumIdle`은 계속 기본값을 씁니다.

첫 교체 때는 기존 세 대가 60개를 열어 둔 채 새 한 대가 `2 × 7 = 14`개를 엽니다. 배치와 조회용까지 `60 + 14 + 20 + 1 = 95`개입니다.

세 대를 다 바꾼 뒤 네 대로 늘립니다. 다음 배포에서 다섯 대가 잠시 겹치면 앱은 최대 `5 × 2 × 7 = 70`개를 엽니다. 내 PC의 같은 `psql`에서 앞의 쿼리로 다시 셉니다. 아래는 앱과 배치의 풀이 다 찼을 때를 가정한 `psql` 매뉴얼의 CSV 형식 예시입니다.

```console
postgres=> SELECT usename, count(*) AS connections
postgres-> FROM pg_stat_activity
postgres-> WHERE backend_type = 'client backend'
postgres-> GROUP BY usename ORDER BY count(*) DESC;
usename,connections
app,70
batch,20
monitor,1
```

다섯 대가 함께 떠 있어도 `70 + 20 + 1 = 91`개라서 6개가 남습니다. 이때 새 서버로 주문 내역을 조회해 결과가 돌아오는지 확인합니다. 풀을 줄인 뒤 요청이 연결을 기다리느라 늦어지지 않았는지도 같은 요청량에서 비교합니다.
