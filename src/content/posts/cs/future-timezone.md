---
title: "시간대 규칙이 바뀌면 예약 시각은 왜 한 시간 밀릴까"
description: "PostgreSQL timestamptz에 저장한 밴쿠버의 11월 예약이 tzdata 갱신 뒤 한 시간 늦게 보이는 이유를 확인하고, 현지 시각과 시간대 이름을 새 칸에 담아 고칩니다."
category: cs
level: 2
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "PostgreSQL의 `timestamptz`는 저장하는 순간의 시간대 규칙으로 UTC를 계산하고 UTC만 남깁니다. 나중에 규칙이 바뀌면 같은 UTC가 다른 현지 시각으로 읽힙니다."
  - "브리티시컬럼비아는 2026년 11월 1일에 시계를 돌리지 않고 UTC-7을 유지합니다. tz 2026b 이전 규칙으로 저장한 일정 가운데 옛 규칙의 겨울(UTC-8)에 들던 것만 한 시간 늦게 보입니다."
  - "미래 일정은 현지 시각과 IANA 시간대 이름으로 저장하고, UTC는 그 둘로 다시 계산합니다. tzdata는 DB, OS, 언어 런타임에서 함께 갱신합니다."
tags: [PostgreSQL, timestamptz, 시간대, tzdata, AT TIME ZONE, 예약]
needs: [clocks]
next: [int-key-overflow, pitr-window]
sources:
  - { t: "Crunchy Data, British Columbia, Time Zones, and Postgres (2026-06-16)", u: "https://www.crunchydata.com/blog/british-columbia-and-time-zone-changes" }
  - { t: "B.C. 정부 발표, Adopting permanent daylight saving time (2026-03-02)", u: "https://news.gov.bc.ca/releases/2026AG0013-000209" }
  - { t: "IANA, Time Zone Database 2026b 릴리스 노트 (2026-04-22)", u: "https://www.iana.org/time-zones/releases/2026b" }
  - { t: "PostgreSQL 19 매뉴얼, 날짜와 시각 입력, 시간대", u: "https://www.postgresql.org/docs/19/datatype-datetime.html" }
  - { t: "PostgreSQL 19 매뉴얼, AT TIME ZONE", u: "https://www.postgresql.org/docs/19/functions-datetime.html#FUNCTIONS-DATETIME-ZONECONVERT" }
---

밴쿠버의 한 병원이 봄에 진료 예약을 받았습니다. 환자는 2026년 11월 10일 오전 10시를 골랐습니다. 그런데 11월에 나간 알림 문자에는 오전 11시라고 적혀 있습니다. 예약을 고친 사람은 없습니다.

Crunchy Data의 블로그가 다룬 사례입니다. 이 글을 읽으면 내 DB와 서버가 어느 시간대 규칙을 쓰는지 확인하고, 미래 일정을 규칙이 바뀌어도 어긋나지 않게 저장할 수 있습니다.

## 11월 10일 오전 10시가 11시로 보입니다

브리티시컬럼비아(B.C.)주 정부는 2026년 3월 2일에 서머타임을 1년 내내 쓰겠다고 [발표](https://news.gov.bc.ca/releases/2026AG0013-000209)했습니다. 3월 8일에 시계를 한 시간 앞당긴 것이 마지막 변경입니다. 원래 시계를 되돌리던 11월 1일에도 UTC보다 7시간 늦은 UTC-7을 그대로 씁니다.

지역별 시간대 규칙을 모은 데이터가 IANA의 tz 데이터베이스입니다. OS 꾸러미 이름을 따라 tzdata라고도 부릅니다. B.C.의 새 규칙은 [2026년 4월 22일에 나온 2026b](https://www.iana.org/time-zones/releases/2026b)에 들어갔습니다. 그 전 판에서 `America/Vancouver`는 11월 1일부터 UTC-8로 돌아갑니다.

```timeline
title: 규칙이 바뀌는 동안 예약 하나에 일어난 일
events:
  - at: 2026년 3월 2일
    t: B.C. 정부 발표
  - at: 2026년 4월 초
    t: 11월 10일 10시 예약 저장
    d: 옛 규칙으로 UTC-8이라 계산해 UTC 18시로 저장
    tone: orange
  - at: 2026년 4월 22일
    t: tz 2026b 공개
  - at: 2026년 11월 1일
    t: 시계를 되돌리지 않음
    d: 새 규칙에서 이날 뒤로도 UTC-7
  - at: 2026년 11월 10일
    t: 알림에 11시로 표시
    d: UTC 18시를 새 규칙으로 읽은 값
    tone: red
```

같은 일을 만들어 봅니다. 내 PC에서 기본 설정으로 실행 중인 PostgreSQL 19 실습 서버를 씁니다. 지금 계정으로 데이터베이스를 만들 수 있어야 합니다. 내 PC의 터미널에서 빈 데이터베이스를 만들고, 성공했을 때만 `psql`로 접속합니다.

```bash
createdb -h localhost tz_lab && psql -h localhost -X -q --csv -d tz_lab
```

`-X`는 시작 설정 파일을 건너뛰고 `-q`는 안내 메시지를 숨깁니다. 아래 SQL은 모두 이 `psql`에서 실행합니다. 출력은 PostgreSQL 19 매뉴얼의 변환 규칙과 tz 2026b 이후 규칙으로 계산한 예시입니다.

먼저 이 접속의 시간대를 밴쿠버로 정하고 예약 테이블을 만듭니다. 실습 서버에는 이미 새 규칙이 있습니다. 그래서 4월의 서버가 옛 규칙으로 붙였을 `-08`을 직접 적어 넣습니다.

```sql
SET timezone = 'America/Vancouver';
CREATE TABLE appointments (id int PRIMARY KEY, starts_at timestamptz NOT NULL);
INSERT INTO appointments VALUES (1, '2026-11-10 10:00-08');
SELECT id, starts_at AT TIME ZONE 'UTC' AS utc, starts_at AS vancouver FROM appointments;
```

```csv
id,utc,vancouver
1,2026-11-10 18:00:00,2026-11-10 11:00:00-07
```

오전 10시에 8시간을 더한 UTC 18시가 저장됐습니다. 이 값을 새 규칙의 UTC-7로 읽으면 18 - 7 = 11시입니다.

## 저장한 것은 UTC 한 시점뿐입니다

[PostgreSQL 19 매뉴얼의 시각 입력 규칙](https://www.postgresql.org/docs/19/datatype-datetime.html#DATATYPE-DATETIME-INPUT-TIME-STAMPS)에 따르면 `timestamptz`는 입력을 UTC로 바꿔 저장합니다. 입력에 적은 시간대나 접속의 `TimeZone`은 남기지 않습니다. 화면에 보일 때마다 그때의 규칙으로 현지 시각을 다시 계산합니다.

[시간대 절](https://www.postgresql.org/docs/19/datatype-datetime.html#DATATYPE-TIMEZONES)은 미래 시각에 대해 지금 아는 최신 규칙이 계속 지켜진다고 가정한다고 적습니다. 그래서 과거 기록과 미래 일정은 같은 칸에 담아도 성격이 다릅니다.

```compare
title: 같은 timestamptz 칸, 다른 성격
panels:
  - t: 과거 기록
    tone: green
    sub: 결제, 로그, 센서 값
    list:
      - 이미 일어난 시점을 적음
      - UTC 값이 곧 사실
      - 규칙이 바뀌어도 시점은 그대로
  - t: 미래 일정
    tone: red
    sub: 진료 예약, 배송, 마감
    list:
      - 사람이 정한 것은 현지 시각
      - UTC 값은 저장할 때의 예측
      - 규칙이 바뀌면 현지 시각이 달라짐
```

어긋나는 일정에는 조건이 있습니다. 옛 규칙은 11월 첫째 일요일부터 3월 둘째 일요일 전까지 UTC-8, 나머지는 UTC-7입니다. 새 규칙은 1년 내내 UTC-7입니다. 옛 규칙의 겨울에 들던 일정만 한 시간 늦게 보이고, 2027년 7월 같은 여름 일정은 그대로입니다.

## 내 서버는 어느 규칙으로 계산할까

같은 `psql`에서 UTC 18시를 밴쿠버 시각으로 바꿔 봅니다. `to_char`의 `TZ`는 시간대 약어를 보여 줍니다. tz 2026b는 새 규칙의 약어를 `MST`로 정했습니다.

```sql
SHOW timezone;
SELECT to_char(timestamptz '2026-11-10 18:00+00', 'HH24:MI TZ') AS vancouver;
```

```csv
TimeZone
America/Vancouver
vancouver
11:00 MST
```

`11:00 MST`면 새 규칙입니다. 2026b 이전 규칙이면 `10:00 PST`가 나옵니다.

PostgreSQL은 소스에 tz 데이터 사본을 넣어 배포합니다. [`REL_19_0` 태그의 사본](https://github.com/postgres/postgres/blob/REL_19_0/src/timezone/data/tzdata.zi)은 2026f입니다. 다만 [`--with-system-tzdata`](https://www.postgresql.org/docs/19/install-make.html)로 빌드하면 OS의 `/usr/share/zoneinfo`를 대신 읽습니다. Debian과 Fedora의 PostgreSQL 꾸러미가 이 옵션을 넣어 `configure`로 빌드됩니다. 이런 꾸러미라면 superuser로 `SELECT setting FROM pg_config WHERE name = 'CONFIGURE';`를 실행해 결과에서 이 옵션을 찾습니다.

이 옵션이 있으면 OS의 tzdata 꾸러미 판이 곧 PostgreSQL의 규칙입니다. Debian 13 서버에서 꾸러미 판과 실제 계산을 함께 봅니다. 판은 [Debian 꾸러미 목록](https://sources.debian.org/src/tzdata/)에 있는 trixie의 값입니다. 둘째 줄은 [coreutils 9.13 `date`의 기본 형식](https://github.com/coreutils/coreutils/blob/v9.13/src/date.c#L728-L738)으로 적은 예시입니다.

```console
$ dpkg-query -W -f='${Version}\n' tzdata
2026f-0+deb13u1
$ LC_ALL=C TZ=America/Vancouver date -d '2026-11-10 18:00 UTC'
Tue Nov 10 11:00:00 MST 2026
```

RHEL과 Fedora에서는 `rpm -q --qf '%{VERSION}\n' tzdata`로 판을 봅니다. 판 이름이 2026b보다 앞서거나 `date`가 `PST`를 보이면 옛 규칙입니다.

앱 쪽 규칙도 따로 봅니다. 앱이 `-08` 같은 오프셋을 붙여 보내면 DB의 규칙과 상관없이 앱의 계산이 저장됩니다. Java는 [JDK 안에 자기 사본](https://github.com/openjdk/jdk25u/blob/jdk-25.0.5-ga/src/java.base/share/data/tzdata/VERSION)이 있어 JDK를 갱신해야 바뀝니다. Python의 [`zoneinfo`](https://docs.python.org/3.15/library/zoneinfo.html)는 시스템 데이터를 먼저 찾고, 없으면 PyPI의 `tzdata` 꾸러미를 씁니다.

> [!WARNING]
> PostgreSQL 매뉴얼에는 tzdata를 갱신한 뒤 재시작하라는 문장이 없습니다. 다만 각 프로세스는 한 번 읽은 시간대 규칙을 메모리에 두고 다시 읽지 않습니다([`pgtz.c`](https://github.com/postgres/postgres/blob/REL_19_0/src/timezone/pgtz.c#L219-L305)). 서버가 시작할 때 읽은 기본 시간대는 새 접속도 `fork`로 그 메모리를 물려받습니다. PostgreSQL 개발자 Tom Lane도 [메일링 리스트](https://www.postgresql.org/message-id/18417.1573003209%40sss.pgh.pa.us)에서 갱신 뒤 재시작하는 것이 가장 확실하다고 답했습니다. OS의 tzdata를 갱신했다면 점검 시간에 PostgreSQL을 재시작한 뒤 위의 `to_char` 조회로 다시 확인합니다.

## 현지 시각과 시간대 이름을 새 칸에 담습니다

사람이 정한 것은 '밴쿠버 시각 11월 10일 10시'입니다. 그래서 시간대가 없는 `timestamp`로 현지 시각을 담고, IANA 시간대 이름을 옆 칸에 둡니다. UTC는 이 둘로 계산한 값을 따로 둡니다. 옛 칸은 지우지 않으므로 새 칸을 지우면 되돌아갑니다.

같은 `psql`에서 세 칸을 더하고 값을 채웁니다. 이 예약은 2026b 전에 저장됐으니 저장 당시의 `-08:00`으로 현지 시각을 되살립니다. 실제 데이터에서는 tzdata를 갱신한 시각과 각 행을 저장한 시각을 견줘 이 처리를 할 행을 고릅니다.

```sql
ALTER TABLE appointments
  ADD COLUMN local_time timestamp,
  ADD COLUMN tz_name text,
  ADD COLUMN starts_at_utc timestamptz;

UPDATE appointments
SET local_time = starts_at AT TIME ZONE INTERVAL '-08:00',
    tz_name = 'America/Vancouver'
WHERE id = 1;

UPDATE appointments
SET starts_at_utc = local_time AT TIME ZONE tz_name
WHERE local_time IS NOT NULL;
```

[`AT TIME ZONE`](https://www.postgresql.org/docs/19/functions-datetime.html#FUNCTIONS-DATETIME-ZONECONVERT)은 방향에 따라 뜻이 바뀝니다. `timestamptz`에 쓰면 그 시간대의 현지 시각을 돌려주고, `timestamp`에 쓰면 그 시간대의 현지 시각으로 보고 UTC 시점을 돌려줍니다. 같은 `psql`에서 결과를 확인합니다.

```sql
SELECT id, local_time, starts_at_utc AT TIME ZONE 'UTC' AS utc, starts_at_utc AS vancouver
FROM appointments;
```

```csv
id,local_time,utc,vancouver
1,2026-11-10 10:00:00,2026-11-10 17:00:00,2026-11-10 10:00:00-07
```

다시 10시가 나오고, UTC는 새 규칙대로 10 + 7 = 17시입니다. 알림 작업과 정렬은 `starts_at_utc`를 쓰고, 예약을 바꾸는 화면은 `local_time`과 `tz_name`만 고칩니다.

tzdata를 갱신할 때마다 PostgreSQL을 재시작한 뒤 `WHERE starts_at_utc > now()`처럼 아직 오지 않은 일정만 골라 `starts_at_utc`를 다시 계산합니다. 이 변환은 [`pg_proc`](https://github.com/postgres/postgres/blob/REL_19_0/src/include/catalog/pg_proc.dat#L6538-L6540)에 `IMMUTABLE`로 등록돼 있습니다. 그래도 결과는 tzdata를 따라 바뀌므로, 이 식으로 인덱스를 만들면 갱신 뒤 인덱스와 실제 값이 어긋납니다.

옮기기를 되돌리려면 같은 `psql`에서 `ALTER TABLE appointments DROP COLUMN local_time, DROP COLUMN tz_name, DROP COLUMN starts_at_utc;`를 실행합니다. 옛 칸 `starts_at`은 처음 그대로입니다. 실습을 마치면 `\q`로 `psql`을 끝내고 내 PC의 터미널에서 실습용 데이터베이스를 지웁니다.

```bash
dropdb -h localhost tz_lab
```
