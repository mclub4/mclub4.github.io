---
title: "DB 포트만 열어 뒀는데 서버까지 뚫린 이유"
description: "PostgreSQL에 로그인한 사람이 어떻게 서버에서 채굴기를 돌릴 수 있는지, 어디서 막을 수 있는지 살펴봅니다."
category: security
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "DB 슈퍼유저나 서버 프로그램 실행 권한을 가진 사용자는 PostgreSQL을 띄운 운영체제 계정으로 명령을 실행할 수 있습니다."
  - "이미 채굴기가 돌고 있다면 서버를 격리하고 증거를 보존한 뒤 계정과 권한 변경 내역을 조사합니다."
  - "인터넷에서 DB 포트로 직접 접속하지 못하게 막고 앱 계정에는 슈퍼유저 권한과 서버 프로그램 실행 권한을 주지 않습니다."
tags: [PostgreSQL, Redis, "5432", COPY, 슈퍼유저, 채굴기]
needs: []
next: [tmp-first, vault-dynamic-secrets]
sources:
  - { t: "PostgreSQL 19 매뉴얼: COPY", u: "https://www.postgresql.org/docs/19/sql-copy.html" }
  - { t: "Aqua: PG_MEM, A Malware Hidden in the Postgres Processes", u: "https://www.aquasec.com/blog/pg_mem-a-malware-hidden-in-the-postgres-processes/" }
  - { t: "CISA 공동 랜섬웨어 대응 지침의 격리와 복구 절차", u: "https://www.cisa.gov/sites/default/files/2025-03/StopRansomware-Guide%20508.pdf#page=26" }
  - { t: "PostgreSQL 19 매뉴얼: SSH 터널", u: "https://www.postgresql.org/docs/19/ssh-tunnels.html" }
  - { t: "PostgreSQL 19 매뉴얼: 역할 상속과 전환", u: "https://www.postgresql.org/docs/19/role-membership.html" }
---

집에서도 개발용 데이터베이스(DB)에 접속하려고 5432번 포트를 인터넷에 열어 뒀습니다. 빈 DB라서 PostgreSQL 관리자 계정 `postgres`의 암호도 그냥 `postgres`로 정했습니다.

그런데 다음 날 보니 누군가 이 서버로 가상화폐를 채굴하고 있습니다. 서버에 로그인할 암호는 따로 뒀는데 어떻게 프로그램을 설치했을까요?

## 암호를 몰라도 DB가 있는지 알 수 있습니다

`pg_isready`로 PostgreSQL이 접속을 받는지 확인합니다. 집 노트북에 PostgreSQL 19 클라이언트 도구와 OpenSSH 클라이언트를 설치합니다. `203.0.113.10`은 직접 관리하는 서버의 공개 주소로 바꿉니다.

집 노트북에서 이미 공개된 DB를 확인합니다. [공식 매뉴얼](https://www.postgresql.org/docs/19/app-pg-isready.html) 형식의 출력 예시입니다.

```console
$ pg_isready -h 203.0.113.10 -p 5432
203.0.113.10:5432 - accepting connections
```

`accepting connections`는 PostgreSQL이 접속을 받는다는 뜻입니다. 사용자 이름이나 암호가 틀려도 이 응답을 받을 수 있습니다.

5432는 PostgreSQL의 기본 포트입니다. 공격자는 서버 주소를 미리 몰라도 여러 주소에서 열린 포트를 찾을 수 있습니다. 이런 일을 스캔이라고 합니다. [Unit 42의 실험](https://unit42.paloaltonetworks.com/exposed-services-public-clouds/)에서는 암호가 쉬운 계정에 몇 분 만에 누군가 로그인하기도 했습니다.

## DB가 압축을 풀어 준다면 어디서 풀까

압축한 주문 내역을 DB에 넣는다고 해 보겠습니다. 압축을 풀어 파일로 저장한 다음 그 파일을 읽어도 됩니다. 그런데 주문 내역이 크면 풀어 놓을 자리도 그만큼 필요합니다.

PostgreSQL의 `COPY ... FROM PROGRAM`을 쓰면 중간 파일을 생략할 수 있습니다. PostgreSQL이 압축 해제 프로그램의 출력을 바로 읽어서 표에 넣습니다.

```flow
title: 노트북에서 보낸 요청은 어디서 실행될까
desc: 주문 테이블에 자료를 넣을 권한과 서버에서 프로그램을 실행할 권한이 있는 경우입니다.
dir: down
steps:
  - t: 내 노트북
    d: DB에 자료를 넣어 달라고 요청합니다
    next: 5432번 포트
  - t: DB 서버
    d: PostgreSQL이 실행 권한을 확인합니다
    tone: blue
    next: 운영체제에 실행 요청
  - t: 압축 해제 프로그램
    d: PostgreSQL의 운영체제 계정으로 실행
    tone: orange
    next: 압축이 풀린 주문 내역
  - t: 주문 테이블
    d: PostgreSQL이 주문 내역을 넣습니다
    tone: green
```

프로그램은 **DB 서버에서** 도는데, 어떤 프로그램을 돌릴지는 노트북에서 요청을 보낸 사람이 정합니다.

DB 안에서 거의 모든 권한을 가진 슈퍼유저는 이 기능을 쓸 수 있습니다. 일반 계정에는 표에 자료를 넣을 권한과 서버에서 프로그램을 실행할 권한이 모두 필요합니다. PostgreSQL은 권한을 역할로 묶어 계정에 줍니다. 서버에서 프로그램을 실행할 수 있는 역할은 `pg_execute_server_program`입니다.

실행한 프로그램의 권한은 **PostgreSQL을 띄운 리눅스 계정**을 따릅니다. 이 계정이 실행할 수 있는 프로그램이라면 서버 로그인 암호를 몰라도 돌릴 수 있습니다. 채굴기로 서버의 CPU를 쓰는 데는 리눅스 관리자(`root`) 권한이 필요 없습니다.

> [!NOTE]
> DB마다 조심할 관리 기능이 다릅니다. [Redis](https://redis.io/docs/latest/operate/oss_and_stack/management/security/#code-security)에서는 설정 변경 권한으로 데이터 파일을 둘 곳도 정할 수 있었습니다. [Redis 7.0](https://github.com/redis/redis/blob/7.0.0/00-RELEASENOTES#L432)부터 [기본 설정](https://github.com/redis/redis/blob/8.12.2/redis.conf#L114-L135)으로는 실행 중에 저장 폴더와 파일 이름을 바꿀 수 없습니다.

## 이미 채굴기가 돌고 있다면 먼저 격리합니다

2024년 8월 Aqua가 공개한 PG_MEM 사례에서 공격자는 DB 암호를 여러 번 대입해 로그인했습니다. 이어서 `COPY ... FROM PROGRAM`으로 서버에 명령을 내리고 채굴기를 설치했습니다.

공격자는 새 슈퍼유저를 만들고 기존 `postgres` 계정에서 슈퍼유저 권한을 뺐습니다. 기존 계정의 암호를 바꿔도 공격자가 만든 계정은 남습니다.

서버를 네트워크에서 격리합니다. 재부팅하거나 파일을 지우기 전에 메모리와 디스크 사본, DB와 운영체제 로그를 보존합니다. 침해 전 기록과 대조해 새로 생긴 계정과 권한이 바뀐 계정을 찾습니다.

공격자가 남긴 접속 경로를 막고 신뢰할 수 있는 이미지로 서버를 다시 만듭니다. 안전한 환경에서 노출된 암호와 키를 교체합니다. 복구한 서버의 계정과 권한을 사전에 승인한 목록과 대조합니다.

## 집에서 접속하려면 어디까지 열어야 할까

인터넷에서 새 개발 서버의 5432번 포트로 들어오는 연결은 방화벽에서 막습니다. 집에서는 SSH 터널로 접속합니다. 노트북은 암호화된 SSH 연결로 DB 요청을 보냅니다.

앱과 PostgreSQL 19가 같은 서버에 있다면 `postgresql.conf`에서 `listen_addresses`를 기본값 `localhost`로 둡니다.

```compare
title: SSH 터널을 쓰면 DB에는 누가 접속한 것으로 보일까
desc: DB 서버에 직접 SSH로 로그인해 서버의 127.0.0.1로 연결하는 예입니다.
panels:
  - t: 직접 접속
    tone: red
    steps:
      - 집 노트북 | 서버의 공개 주소로 접속
      - 서버 방화벽 | 인터넷에서 오는 5432 허용
      - PostgreSQL | 집의 공인 IP에서 온 연결
  - t: DB 서버까지 터널
    tone: green
    steps:
      - 집 노트북 | DB 서버에 SSH로 로그인
      - 서버의 SSH 서비스 | 같은 서버의 127.0.0.1로 접속
      - PostgreSQL | 127.0.0.1에서 온 연결
```

DB 서버의 [`pg_hba.conf`](https://www.postgresql.org/docs/19/auth-pg-hba-conf.html)에서 접속 경로별 인증 방식을 정합니다. 위에서부터 **처음 맞는 규칙만** 적용합니다. 새 서버를 시작하기 전에 로컬 TCP 연결에 적용할 규칙을 확인합니다.

```text
host  all  all  127.0.0.1/32  scram-sha-256
host  all  all  ::1/128       scram-sha-256
```

> [!WARNING]
> 위 두 줄은 서버 안에서 온 IPv4와 IPv6 연결에 암호 인증을 요구합니다. `trust` 규칙이 먼저 맞으면 서버는 암호를 검사하지 않습니다. 아래 `psql`의 `-W`는 서버가 요구하지 않아도 암호를 먼저 묻습니다. 그래서 암호를 물었다는 사실만으로 `trust` 규칙이 적용되지 않았다고 판단할 수 없습니다.

## 안과 밖에서 한 번씩 확인합니다

서버를 시작한 뒤 집 노트북에서 VPN과 터널을 끄고 처음 명령을 다시 실행합니다. `pg_isready` 매뉴얼의 출력 형식을 따른 예시입니다.

```console
$ pg_isready -h 203.0.113.10 -p 5432
203.0.113.10:5432 - no response
```

`no response`는 이 경로로 응답이 없다는 뜻입니다. DB가 꺼져 있어도 이렇게 나옵니다. 그래서 터널로 로그인까지 해 봅니다.

`ubuntu`는 DB 서버에 SSH로 로그인하고 포트를 전달할 수 있는 계정으로 바꿉니다. 집 노트북에서 비어 있는 63333번 포트를 DB 서버의 5432번 포트에 연결합니다.

```bash
ssh -N -o ExitOnForwardFailure=yes \
  -L 127.0.0.1:63333:127.0.0.1:5432 ubuntu@203.0.113.10
```

첫 번째 `127.0.0.1`은 노트북 자신을, 두 번째는 DB 서버 자신을 가리킵니다. 이 터미널은 열어 둡니다.

`orders`와 `app`은 시험용 DB와 계정 이름으로 바꿉니다. 계정에는 SCRAM 방식으로 저장한 암호가 있어야 합니다. 집 노트북의 다른 터미널에서 `psql`로 접속해 DB 암호를 입력합니다. [공식 매뉴얼](https://www.postgresql.org/docs/19/app-psql.html)과 [암호를 묻는 코드](https://github.com/postgres/postgres/blob/REL_19_0/src/bin/psql/startup.c#L241-L250)를 참고한 예시입니다.

```console
$ psql -XAtW -h 127.0.0.1 -p 63333 -U app -d orders \
    -c 'SELECT current_user, inet_client_addr()' -c 'SHOW listen_addresses'
Password:
app|127.0.0.1
localhost
```

`app`으로 로그인했고 DB가 본 접속 주소는 `127.0.0.1`입니다. `localhost`는 서버 안에서만 TCP 접속을 받는다는 뜻입니다.

## 앱 계정이 받은 권한을 확인합니다

`\du`는 계정 속성을 보여 줍니다. PostgreSQL 16부터는 `psql`의 `\drg`로 받은 역할도 볼 수 있습니다. 집 노트북에서 터널을 열어 둔 채 `app`이 받은 역할을 따라갑니다. `batch`는 `app`이 받은 역할 이름으로 바꿉니다. [PostgreSQL 19 회귀 시험](https://github.com/postgres/postgres/blob/REL_19_0/src/test/regress/expected/psql.out#L6911-L6945)의 출력을 `-At` 옵션에 맞춘 예시입니다.

```console
$ psql -XAtW -h 127.0.0.1 -p 63333 -U app -d orders \
    -c '\du app' -c '\drg app' -c '\drg batch'
Password:
app|
app|batch|INHERIT, SET|postgres
batch|pg_execute_server_program|SET|postgres
```

`app`의 속성에 `Superuser`가 없습니다. 그 아래 두 줄은 왼쪽부터 역할을 받은 쪽, 받은 역할, 옵션, 권한을 준 쪽입니다.

두 단계 모두 `INHERIT`가 있으면 실행 권한을 자동으로 물려받습니다. 여기서는 두 번째 단계에 `INHERIT`가 없어 상속이 끊깁니다. 그래도 두 단계 모두 `SET`이 있습니다. `app`은 `SET ROLE`로 마지막 역할을 선택해 실행 권한을 쓸 수 있습니다.

DB 관리자가 `batch`를 쓰는 작업을 확인합니다. 서버에서 프로그램을 실행할 필요가 없으면 DB 서버에 로그인해 `sudo -u postgres psql -d orders`로 접속합니다. 거기서 [`REVOKE pg_execute_server_program FROM batch;`](https://www.postgresql.org/docs/19/sql-revoke.html)를 실행해 `batch`에서 그 권한을 회수합니다. 집 노트북에서 같은 명령을 다시 실행합니다. 같은 시험의 출력 형식을 따른 예시입니다.

```console
$ psql -XAtW -h 127.0.0.1 -p 63333 -U app -d orders \
    -c '\du app' -c '\drg app' -c '\drg batch'
Password:
app|
app|batch|INHERIT, SET|postgres
```

`app`은 여전히 `batch` 역할을 갖고 있습니다. `batch`에서 서버 프로그램 실행 권한으로 이어지던 줄은 사라졌습니다.
