---
title: "복구해 보지 않은 백업은 믿을 수 없다"
description: "주문 내역을 새 서버에 되살려 보면 몇 시까지 주문이 남았는지, 주문을 다시 받기까지 얼마나 걸리는지 알 수 있습니다."
category: sre
level: 1
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "백업 파일이 비어 있을 수 있으니 새 서버에 복구한 뒤 주문 번호로 배송지까지 확인합니다."
  - "몇 시까지의 주문을 살렸는지, 장애 후 다시 주문을 받기까지 얼마나 걸렸는지 따로 기록합니다."
  - "백업 작업이 아예 시작되지 않아도 알 수 있게 마지막 성공 시각을 감시합니다."
tags: [백업, 복구, RPO, RTO, pg_dump, 3-2-1]
needs: [raid-not-backup]
next: [etcd-quorum, postmortem, snapshot-growth, dr-tiers]
sources:
  - { t: "GitLab의 2017년 1월 31일 데이터베이스 장애 보고서", u: "https://about.gitlab.com/blog/postmortem-of-database-outage-of-january-31/" }
  - { t: "AWS의 복구 목표 설명", u: "https://docs.aws.amazon.com/wellarchitected/latest/reliability-pillar/disaster-recovery-dr-objectives.html" }
  - { t: "CISA의 3-2-1 백업 규칙", u: "https://www.cisa.gov/sites/default/files/publications/data_backup_options.pdf#page=1" }
  - { t: "PostgreSQL 19 매뉴얼, pg_dump의 스냅샷과 백업 형식", u: "https://www.postgresql.org/docs/19/app-pgdump.html#PG-DUMP-OPTIONS" }
  - { t: "PostgreSQL 19 매뉴얼, pg_restore의 오류 처리", u: "https://www.postgresql.org/docs/19/app-pgrestore.html" }
  - { t: "node_exporter v1.13.1 README, textfile 수집기", u: "https://github.com/prometheus/node_exporter/blob/v1.13.1/README.md#textfile-collector" }
---

어제 주문한 손님이 배송지를 바꿔 달라고 합니다. 그런데 주문 목록을 열어 보니 어제 주문이 한 건도 없습니다. 다행히 오늘 새벽에 만든 백업 파일이 있습니다. 이 파일에 어제 주문이 들어 있는지는 어떻게 알 수 있을까요?

## 명령이 실패해도 파일은 생깁니다

> [!WARNING]
> Bash는 명령을 해석하는 프로그램입니다. 기본 설정에서 `>`로 기존 파일에 쓰면 명령을 실행하기 전에 파일부터 비웁니다. 새 파일에 백업하고 복구를 확인할 때까지 이전 사본을 남겨 둡니다.

내 PC의 Bash에서 `mktemp -d`로 빈 폴더를 만들고, 백업 명령 대신 아무것도 출력하지 않고 실패하는 `false`를 실행합니다. `mktemp`나 `cd`가 오류를 내면 여기서 멈춥니다.

```console
$ work=$(mktemp -d) && cd "$work" && false > orders.dump
$ echo $?
1
$ wc -c orders.dump
0 orders.dump
```

`1`은 앞 명령이 실패했다는 뜻인데, Bash가 출력을 담을 파일부터 만들어서 0바이트 파일이 남았습니다. 파일 이름과 날짜만 보면 백업이 끝난 줄 알기 쉽습니다.

## GitLab은 왜 여섯 시간 전으로 돌아갔을까

2017년 1월 31일, GitLab에서 데이터베이스(DB) 복제가 멈췄습니다. 담당자는 복제를 다시 시작하려고 사본 폴더를 지운다는 것이 원본이 있는 운영 서버에서 삭제 명령을 실행했습니다. 매일 백업을 올리기로 한 저장소도 비어 있었습니다.

PostgreSQL에서 DB를 파일로 빼내는 명령이 `pg_dump`입니다. 백업용 컴퓨터의 `pg_dump`는 9.2라서 9.6 서버를 백업할 수 없었습니다. 오류를 알리는 메일마저 받는 쪽에서 거부했습니다.

마침 사고 약 여섯 시간 전에 한 담당자가 운영 DB의 LVM 스냅샷을 떠 뒀습니다. 스테이징 DB를 최신으로 맞춰 부하 시험을 하려던 것입니다. 스냅샷은 특정 시점의 상태를 담은 사본입니다. GitLab은 이 사본으로 DB를 복구했습니다. 그 뒤에 생긴 프로젝트, 이슈, 댓글, 사용자 계정 같은 DB 변경 내용은 살리지 못했습니다.

## 얼마나 잃었고 얼마나 걸렸을까

쇼핑몰에서 낮 12시에 주문 화면이 멈췄다고 해 봅니다. 오전 11시까지의 주문을 살렸고 오후 2시부터 다시 주문을 받았습니다.

```spans
title: 낮 12시에 주문이 멈춘 쇼핑몰
axis: { from: 10, to: 15, step: 1, unit: 시 }
rows:
  - t: 사라진 주문
    bars: [{ from: 11, to: 12, t: 1시간, tone: orange }]
  - t: 주문 중단
    bars: [{ from: 12, to: 14, t: 2시간, tone: red }]
```

데이터 손실과 서비스 중단의 한도를 따로 정합니다.

- **RPO**는 데이터를 최대 몇 분 또는 몇 시간 분량까지 잃어도 되는지 정한 값입니다.
- **RTO**는 서비스가 멈춘 뒤 얼마 안에 다시 열어야 하는지 정한 값입니다.

RPO가 15분이고 RTO가 3시간이라고 해 봅니다. 두 시간 만에 문을 열었으니 RTO는 지켰습니다. 하지만 한 시간 분량의 주문을 잃어 RPO는 45분 넘겼습니다.

## 사본을 어디에 둘까

원본까지 세 벌을 두고, 저장 매체는 두 종류를 씁니다. 그중 한 벌은 다른 장소에 둡니다. 이게 **3-2-1 규칙**입니다.

```tree
title: 주문 내역 세 벌을 나눠 둔 예
root:
  t: 주문 내역
  children:
    - t: 전산실
      children:
        - { t: 운영 서버, d: 원본 · SSD, tone: blue }
        - { t: 백업 서버, d: 사본 · 하드 디스크 }
    - t: 다른 지역
      children:
        - { t: 외부 저장소, d: 사본 · 삭제 잠금, tone: green }
```

장소를 나눠도 한 계정으로 세 벌을 다 지울 수 있으면 실수 한 번에 모두 사라집니다. 외부 사본에는 보관 기한이 끝날 때까지 관리자도 지울 수 없게 잠금을 겁니다.

## 달마다 새 서버에 주문을 되살려 봅니다

도커로 컨테이너 두 개를 만듭니다. 컨테이너는 프로그램을 따로 실행하는 공간입니다. 양쪽에 PostgreSQL 19와 빈 DB `shop`을 준비합니다. 원본에만 주문 두 건을 넣습니다.

도커를 켠 내 PC의 Bash에서 아래를 한 번에 실행합니다. `docker exec`는 컨테이너 안에서 명령을 실행합니다. `--network none`으로 외부 연결을 막고 연습용 비밀번호만 씁니다.

```bash
(
  set -e
  work=$(mktemp -d) || exit 1
  cd "$work" || exit 1

  start_shop() {
    docker run -d --rm --network none -e POSTGRES_DB=shop \
      -e POSTGRES_PASSWORD=example postgres:19
  }
  db=$(start_shop)
  trap 'docker stop "$db" >/dev/null' EXIT
  drill=$(start_shop)
  trap 'docker stop "$db" "$drill" >/dev/null' EXIT

  for id in "$db" "$drill"; do
    SECONDS=0
    until docker exec "$id" pg_isready -q -h localhost -U postgres -d shop; do
      if (( SECONDS >= 60 )); then
        echo 'DB가 아직 접속을 받지 않습니다.' >&2
        exit 1
      fi
      sleep 1
    done
  done

  docker exec -i "$db" psql -U postgres -d shop -q -v ON_ERROR_STOP=on <<'SQL'
CREATE TABLE orders (id integer PRIMARY KEY, city text);
INSERT INTO orders VALUES (101, '서울'), (102, '부산');
SQL

  check_orders() {
    docker exec "$1" psql -U postgres -d shop -At -c \
      'SELECT count(*), (SELECT city FROM orders WHERE id = 102) FROM orders'
  }
  check_orders "$db"
  docker exec "$db" pg_dump -U postgres -Fc shop > shop.dump
  docker exec -i "$drill" pg_restore -U postgres -d shop \
    --exit-on-error --single-transaction < shop.dump
  check_orders "$drill"
)
```

`pg_isready`로 두 서버가 접속을 받는지 확인한 뒤 `pg_dump -Fc`로 내 PC의 새 폴더에 백업 파일을 만듭니다. `docker exec -i`로 파일 내용을 두 번째 컨테이너의 복구 도구 `pg_restore`에 넘깁니다.

`check_orders`는 `psql`로 주문 건수와 102번 주문의 배송지를 조회합니다. [`-At`](https://www.postgresql.org/docs/19/app-psql.html)를 쓰면 머리글을 빼고 값 사이에 `|`를 넣습니다. 아래는 `-At` 형식대로 적은 예상 출력으로, 첫 줄이 원본 DB, 둘째 줄이 복구한 DB입니다.

```text
2|부산
2|부산
```

양쪽 모두 주문은 두 건이고 102번 배송지는 부산입니다.

`pg_restore`는 기본적으로 SQL 오류가 나도 계속 진행합니다. 여기서는 `--exit-on-error`로 오류가 나면 바로 멈춥니다. `--single-transaction`을 함께 써서 그때까지 복구한 내용도 되돌립니다.

백업이나 복구가 실패하면 `set -e` 때문에 다음 단계로 넘어가지 않습니다. 연습용 컨테이너는 성공하든 실패하든 끝나면 지워지므로, 다시 실행하면 빈 DB로 시작합니다.

`pg_dump`는 백업을 시작한 시점의 데이터만 담아서, 백업 중에 들어온 주문은 빠집니다.

매달 새 서버에 복구할 때는 가상의 장애 시점부터 시간을 잽니다. 서버를 준비하고 저장소에서 최신 백업을 내려받습니다. 몇 시까지 주문을 살렸는지 확인하고 시험용 쇼핑몰에서 주문을 한 건 넣습니다. 그 주문이 내역에 보일 때까지 걸린 시간을 기록합니다.

## 마지막 백업은 언제 성공했을까

예약한 작업이 시작되지 않으면 실패 메일도 오지 않습니다. 그래서 성공 기록이 끊긴 것을 감시 프로그램이 알아채게 합니다. 지표를 모아 알림을 보내는 Prometheus와, 서버 상태를 지표로 내보내는 node_exporter를 쓰는 예입니다.

백업 서버의 node_exporter를 `--collector.textfile.directory=/var/lib/node_exporter/textfile`로 띄우면 이 폴더의 `*.prom` 파일도 지표로 내보냅니다. 백업 스크립트는 저장소에 올리기까지 성공한 뒤 마지막에 아래 줄을 실행합니다. 지표 이름은 이 글에서 정한 예시입니다.

```bash
dir=/var/lib/node_exporter/textfile
echo "backup_last_success_timestamp_seconds $(date +%s)" > "$dir/backup.prom.$$"
mv "$dir/backup.prom.$$" "$dir/backup.prom"
```

임시 이름으로 쓴 뒤 `mv`로 바꿔 반쯤 쓴 파일이 읽히지 않게 합니다. `date +%s`는 지금 시각을 초 단위 숫자로 찍습니다.

하루 한 번 백업한다면 마지막 성공 뒤 26시간(두 시간 여유)이 지나면 알리는 식을 알림 규칙에 넣습니다.

```promql
time() - backup_last_success_timestamp_seconds > 26 * 3600
```

지표가 없으면 이 식은 빈 결과입니다. node_exporter가 꺼진 경우도 잡으려면 `absent(backup_last_success_timestamp_seconds)` 알림을 더 둡니다.
