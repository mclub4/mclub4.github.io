---
title: "복구해 보지 않은 백업은 믿을 수 없다"
description: "주문 내역을 새 서버에 되살려 보면 몇 시까지 주문이 남았는지, 주문을 다시 받기까지 얼마나 걸리는지 알 수 있습니다."
category: sre
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "백업 파일이 있어도 비어 있을 수 있습니다. 달마다 새 서버에 복구해서 백업할 때와 건수가 같은지 확인합니다."
  - "마지막으로 남은 주문 시각과 다시 주문을 받기까지 걸린 시간을 따로 기록합니다."
  - "백업 작업이 아예 시작되지 않아도 알 수 있게 마지막 성공 시각을 따로 감시합니다."
tags: [백업, 복구, RPO, RTO, pg_dump, 3-2-1]
needs: [raid-not-backup]
next: [etcd-quorum, postmortem]
sources:
  - { t: "GitLab의 사고 당시 기록", u: "https://about.gitlab.com/blog/gitlab-dot-com-database-incident/" }
  - { t: "GitLab의 2017년 1월 31일 데이터베이스 장애 보고서", u: "https://about.gitlab.com/blog/postmortem-of-database-outage-of-january-31/" }
  - { t: "AWS의 복구 목표 설명", u: "https://docs.aws.amazon.com/wellarchitected/latest/reliability-pillar/disaster-recovery-dr-objectives.html" }
  - { t: "CISA의 3-2-1 백업 규칙", u: "https://www.cisa.gov/sites/default/files/publications/data_backup_options.pdf" }
  - { t: "PostgreSQL 매뉴얼의 pg_dump와 pg_restore 예제", u: "https://www.postgresql.org/docs/18/app-pgdump.html#APP-PGDUMP-EXAMPLES" }
---

어제 주문한 손님이 배송지를 바꿔 달라고 합니다. 그런데 주문 목록을 열어 보니 어제 주문이 한 건도 없습니다. 다행히 오늘 새벽에 만든 백업 파일이 있습니다. 이 파일에 어제 주문이 들어 있는지는 어떻게 알 수 있을까요?

## 명령이 실패해도 파일은 생깁니다

`false`는 아무것도 출력하지 않고 늘 실패하는 명령입니다. 백업 명령 자리에 잠깐 넣어 봅니다.

```console
$ false > orders.dump
$ echo $?
1
$ wc -c orders.dump
0 orders.dump
```

`1`은 앞 명령이 실패했다는 뜻입니다. 그 아래 `0`은 파일 크기가 0바이트라는 뜻입니다. 명령을 해석하는 프로그램을 셸이라고 합니다. 셸은 `>`를 보면 출력을 담을 파일부터 열고 나서 명령을 실행합니다. 그래서 파일 이름과 날짜만 보면 오늘도 백업이 끝난 줄 알기 쉽습니다.

> [!WARNING]
> 매일 같은 이름으로 `>`를 쓰면 명령을 시작하기도 전에 어제 파일을 비웁니다. 새 파일에 쓰고 복구를 확인할 때까지 이전 사본을 남겨 둡니다.

## GitLab은 왜 여섯 시간 전으로 돌아갔을까

2017년 1월 31일, GitLab에서 데이터베이스(DB) 복제가 멈췄습니다. 담당자는 복제를 다시 시작하려고 사본을 지우려 했습니다. 그런데 삭제 명령을 실행한 곳은 원본이 있는 운영 서버였습니다. 삭제를 멈췄을 때 약 300GB 가운데 4.5GB 정도만 남았습니다.

당시 기록에는 백업과 복제 방법이 다섯 가지나 나옵니다. 막상 복구하려니 설정을 안 해 뒀거나 제대로 돌지 않았습니다. 매일 백업을 올리기로 한 저장소도 비어 있었습니다.

PostgreSQL에서 DB를 파일로 빼내는 명령이 `pg_dump`입니다. 서버는 9.6인데 백업을 맡은 컴퓨터에서는 9.2용 명령을 썼습니다. 구버전 도구가 새 버전의 DB를 읽지 못해 매번 멈췄습니다. 오류를 알리는 메일마저 받는 쪽에서 거부했습니다.

마침 사고 약 여섯 시간 전에 성능 시험을 하려고 운영 DB의 스냅샷을 떠 뒀습니다. 스냅샷은 그 시점의 디스크 상태를 보관한 사본입니다. GitLab은 이 사본으로 DB를 복구했습니다. 사본을 뜬 뒤부터 장애가 나기 전까지 달린 댓글은 복구하지 못했습니다.

## 얼마나 잃었고 얼마나 걸렸을까

쇼핑몰로 돌아가 봅니다. 낮 12시에 주문 화면이 멈췄다고 해 봅니다. 오전 11시까지의 주문을 살렸고 오후 2시부터 다시 주문을 받았습니다.

```spans
title: 낮 12시에 주문이 멈춘 쇼핑몰
axis: { from: 10, to: 15, step: 1, unit: 시 }
rows:
  - t: 사라진 주문
    bars: [{ from: 11, to: 12, t: 1시간, tone: orange }]
  - t: 주문 중단
    bars: [{ from: 12, to: 14, t: 2시간, tone: red }]
```

잃어버린 주문은 장애 전 한 시간 분량입니다. 손님이 주문을 못 한 시간은 장애가 난 뒤 두 시간입니다. 어디까지 감당할 수 있을지 미리 따로 정합니다.

- **RPO**는 데이터를 최대 몇 분 또는 몇 시간 분량까지 잃어도 되는지 정한 값입니다.
- **RTO**는 서비스가 멈춘 뒤 얼마 안에 다시 열어야 하는지 정한 값입니다.

RPO가 15분이고 RTO가 3시간이라면 문은 제때 열었습니다. 하지만 주문 내역은 목표보다 45분 더 잃었습니다. 복구 작업을 아무리 서둘러도 오전 11시 사본에 11시 반 주문이 생기지는 않습니다.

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

도커에서 연습하려면 PostgreSQL을 실행 중인 컨테이너 두 개를 준비합니다. 컨테이너는 프로그램을 따로 실행하는 공간입니다. `db`에는 연습용 DB `shop`이 있습니다. 주문은 `orders`라는 표에 담겨 있습니다. 복구할 곳인 `drill`에는 아직 `shop`이 없습니다.

```bash
(
  set -e
  docker exec db pg_dump -U postgres -Fc shop > shop.dump
  docker exec drill createdb -U postgres shop
  docker exec -i drill pg_restore -U postgres -d shop < shop.dump
)
```

`set -e`는 괄호 안에서 명령이 실패하면 다음 줄로 넘어가지 않게 합니다. `-Fc`는 복구 도구인 `pg_restore`가 읽을 형식으로 저장하라는 뜻입니다. `createdb`로 빈 DB를 만든 뒤 `-i`로 파일 내용을 컨테이너 안에 넘깁니다.

연습 중에는 새 주문을 넣지 않습니다. DB에 명령을 보내는 `psql`로 양쪽 주문 건수를 세어 봅니다.

```bash
docker exec db psql -U postgres -d shop -c 'SELECT count(*) FROM orders'
docker exec drill psql -U postgres -d shop -c 'SELECT count(*) FROM orders'
```

운영 DB에는 복구 연습 중에도 주문이 쌓입니다. 그래서 새 서버의 건수를 **백업 시점에 기록한 건수**와 맞춰 봅니다. 건수가 같아도 주문이 뒤바뀌었을 수 있습니다. 시험용 쇼핑몰에서 마지막 주문 번호로 배송지까지 찾아봅니다.

달마다 하는 연습에서는 장애가 났다고 가정한 순간부터 시간을 잽니다. 새 서버를 준비하고 저장소에서 최신 백업을 내려받습니다. 주문을 살린 뒤 시험 주문을 한 건 넣어 봅니다. 주문 내역에 그 한 건이 보일 때까지 걸린 시간을 기록합니다.

## 마지막 백업은 언제 성공했을까

예약한 작업이 아예 시작되지 않으면 실패 메일을 보낼 기회도 없습니다. 백업 파일을 저장소에 올리는 데 성공할 때마다 시각을 남깁니다. 별도 프로그램이 그 시각을 주기적으로 읽습니다.

예를 들어 매일 새벽 2시까지 백업을 마치기로 했다면 2시에 오늘 날짜가 찍혔는지 봅니다. 어제 날짜가 그대로거나 기록이 아예 없으면 그때 알림을 보냅니다.
