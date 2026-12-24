---
title: "DB 포트만 열어 뒀는데 서버까지 뚫린 이유"
description: "PostgreSQL에 로그인한 사람이 어떻게 서버에서 채굴기를 돌릴 수 있는지, 어디서 막을 수 있는지 살펴봅니다."
category: security
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "PostgreSQL 슈퍼유저는 DB 서버에서 운영체제 명령을 실행할 수 있습니다. 명령은 PostgreSQL을 띄운 계정의 권한으로 돕니다."
  - "인터넷에서 5432번 포트로 바로 접속할 수 없게 막습니다. 앱 계정에는 슈퍼유저 권한도 서버에서 프로그램을 실행할 권한도 주지 않습니다."
tags: [PostgreSQL, Redis, "5432", COPY, 슈퍼유저, 채굴기]
needs: []
next: [tmp-first, vault-dynamic-secrets]
sources:
  - { t: "PostgreSQL 17 매뉴얼: COPY", u: "https://www.postgresql.org/docs/17/sql-copy.html" }
  - { t: "Aqua: PG_MEM, A Malware Hidden in the Postgres Processes", u: "https://www.aquasec.com/blog/pg_mem-a-malware-hidden-in-the-postgres-processes/" }
  - { t: "Unit 42: 인터넷에 공개한 서비스의 침해 실험", u: "https://unit42.paloaltonetworks.com/exposed-services-public-clouds/" }
  - { t: "Redis 공식 문서: Redis security", u: "https://redis.io/docs/latest/operate/oss_and_stack/management/security/" }
  - { t: "Cado Security: P2PInfect의 확산과 채굴기 설치", u: "https://www.darktrace.com/blog/from-dormant-to-dangerous-p2pinfect-evolves-to-deploy-new-ransomware-and-cryptominer" }
---

집에서도 개발용 데이터베이스(DB)에 접속하려고 5432번 포트를 인터넷에 열어 뒀습니다. 빈 DB라서 관리자 계정 `postgres`의 암호도 그냥 `postgres`로 정했습니다.

그런데 다음 날 보니 누군가 이 서버로 가상화폐를 채굴하고 있습니다. 서버에 로그인할 암호는 따로 뒀는데 어떻게 프로그램을 설치했을까요?

## 암호를 몰라도 DB가 있는지 알 수 있습니다

PostgreSQL이 접속을 받을 준비가 됐는지 알려 주는 도구가 `pg_isready`입니다. 인터넷에 공개한 서버를 집에서 확인하면 이렇게 보입니다.

```console
$ pg_isready -h 203.0.113.10 -p 5432
203.0.113.10:5432 - accepting connections
```

`accepting connections`는 PostgreSQL이 접속을 받는다는 뜻입니다. 사용자 이름이나 암호가 틀려도 이 응답을 받을 수 있습니다.

5432는 PostgreSQL의 기본 포트입니다. 여러 IP 주소에 같은 포트로 접속을 시도하면 어디서 DB가 응답하는지 알 수 있습니다. 이렇게 열린 포트를 찾는 일을 스캔이라고 합니다.

공격자가 우리 서버 주소를 미리 알 필요는 없습니다. 스캔 프로그램이 주소를 바꿔 가며 접속을 시도하다가 응답이 온 곳만 추려 주니까요. 보안 연구팀 Unit 42는 2021년에 공격을 관찰하려고 여러 서비스를 인터넷에 열어 뒀습니다. 그중에는 몇 분 만에 침입을 당한 서버도 있었습니다.

## DB가 압축을 풀어 준다면 어디서 풀까

압축한 주문 내역을 DB에 넣는다고 해 보겠습니다. 압축을 풀어 파일로 저장한 다음 그 파일을 읽어도 됩니다. 그런데 주문 내역이 크면 풀어 놓을 자리도 그만큼 필요합니다.

PostgreSQL의 `COPY ... FROM PROGRAM`을 쓰면 중간 파일을 생략할 수 있습니다. 압축을 푸는 프로그램이 출력하는 줄을 PostgreSQL이 바로 읽어서 표에 넣습니다.

```flow
title: 노트북에서 보낸 요청은 어디서 실행될까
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
    d: DB 서버에서 압축 파일을 읽습니다
    tone: orange
    next: 압축이 풀린 주문 내역
  - t: 주문 테이블
    d: 한 줄씩 행으로 들어갑니다
    tone: green
```

눈여겨볼 곳은 압축을 푸는 자리입니다. 프로그램은 **DB 서버에서** 도는데, 어떤 프로그램을 돌릴지는 노트북에서 요청을 보낸 사람이 정합니다. 다른 프로그램을 고르면 그 프로그램이 서버에서 실행됩니다.

DB 안에서 거의 모든 권한을 가진 관리자를 슈퍼유저라고 합니다. 슈퍼유저는 이 기능을 쓸 수 있습니다. 일반 계정도 `pg_execute_server_program`이라는 역할을 받으면 쓸 수 있습니다. 역할은 여러 계정에 권한을 묶어서 나눠 주는 데 씁니다.

그럼 DB 슈퍼유저가 리눅스 관리자(`root`)까지 되는 걸까요? 실행한 프로그램의 권한은 **PostgreSQL을 띄운 리눅스 계정**을 따릅니다. 이 계정이 `/tmp`에 파일을 쓸 수 있으면 공격자도 거기에 채굴기를 내려받을 수 있습니다. 채굴기로 서버의 CPU를 쓰는 데는 `root` 권한이 필요 없습니다.

2024년 8월 Aqua가 공개한 PG_MEM 사례에서도 공격자는 암호를 여러 번 대입해 PostgreSQL에 로그인했습니다. 이어서 이 기능으로 서버에 명령을 내리고 채굴기를 설치했습니다.

## Redis에서는 저장할 파일의 위치가 문제였습니다

Redis는 메모리에 있는 자료를 파일로 저장할 수 있습니다. 예전에는 접속한 사람이 설정을 바꿔 저장할 폴더와 파일 이름을 고를 수 있었습니다. 인증 없이 설정 변경까지 허용한 서버라면 누구나 Redis 계정이 쓸 수 있는 곳에 파일을 남길 수 있었습니다.

Redis 7.0부터는 기본 설정에서 이 두 항목을 실행 중에 바꿀 수 없습니다.

공개된 Redis 서버를 노린 P2PInfect는 또 다른 기능을 썼습니다. 서버끼리 자료를 복제하는 기능으로 침입해 채굴기를 설치했습니다. 감염된 서버는 다시 인터넷을 스캔해 다음 공격 대상을 찾았습니다. 이렇게 스스로 퍼지는 악성 프로그램을 웜이라고 합니다.

Redis도 방화벽에서 외부 접속을 막고 보호 모드(`protected-mode`)를 켜 둡니다. 접근 제어 목록(ACL)으로 앱마다 암호를 정하고 필요한 명령과 키만 허용합니다.

## 집에서 접속하려면 어디까지 열어야 할까

우선 방화벽에서 인터넷으로 들어오는 5432번 포트 접속을 막습니다. 쉽게 짐작할 수 있는 암호도 길고 무작위로 만든 새 암호로 바꿉니다.

앱과 PostgreSQL이 같은 서버에 있다면 `listen_addresses`를 기본값인 `localhost`로 둡니다. 이 설정은 PostgreSQL이 어느 주소에서 접속을 받을지 정합니다. 집에서는 SSH 터널로 접속합니다. SSH 터널을 쓰면 노트북에서 보낸 DB 요청이 암호화된 SSH 연결을 따라 서버에 도착합니다.

```compare
title: SSH 터널을 쓰면 DB에는 누가 접속한 것으로 보일까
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
      - 서버의 SSH 서비스 | 같은 서버의 localhost로 접속
      - PostgreSQL | 서버 안에서 온 연결
```

앱 서버가 따로 있다면 DB 서버의 내부 주소에서도 접속을 받습니다. 방화벽에서는 앱 서버가 보낸 연결만 허용합니다. 개발자가 VPN으로 내부망에 들어와서 접속한다면 VPN에서 쓰는 주소도 허용합니다.

다음은 PostgreSQL의 `pg_hba.conf`입니다. 어느 주소에서 어느 계정으로 어떤 DB에 접속할 때 어떻게 인증할지 적는 파일입니다. 위에서부터 **처음 맞는 규칙 하나**를 씁니다. 앞쪽에 누구나 접속할 수 있는 규칙이 남아 있으면 아래쪽에 앱 서버 주소를 적어도 소용없습니다.

> [!WARNING]
> SSH 터널로 들어온 연결도 서버 안에서 온 연결로 보입니다. `localhost`에 적용할 인증 방식을 `trust`로 두면 DB 암호를 묻지 않습니다. 이 경로에도 암호 인증을 설정합니다.

## 안과 밖에서 한 번씩 확인합니다

서버에서는 `ss -tlnp 'sport = :5432'`로 접속을 기다리는 주소를 봅니다. `Local Address:Port`에 `0.0.0.0:5432`가 보이면 서버에 붙은 모든 IPv4 주소로 접속을 받습니다. 바깥에서 보낸 요청이 방화벽을 통과하는지는 이 화면으로 알 수 없습니다.

그래서 집에서 VPN과 터널을 끄고 처음 명령을 다시 실행합니다.

```console
$ pg_isready -h 203.0.113.10 -p 5432
203.0.113.10:5432 - no response
```

`no response`는 응답이 없다는 뜻입니다. DB가 꺼져 있어도 이렇게 나옵니다. 터널을 다시 열고 평소 쓰는 계정으로 로그인해서 자료가 조회되는지까지 확인합니다.

마지막으로 PostgreSQL 접속 도구인 `psql`에서 `\du app`을 입력합니다. 앱 계정의 속성에 `Superuser`가 보이면 그 권한을 뺍니다. PostgreSQL 16부터는 `\drg app`으로 이 계정이 받은 역할도 볼 수 있습니다. 목록에 다른 역할이 있으면 그 이름으로도 `\drg`를 실행합니다. 앱이 그 역할을 거쳐 `pg_execute_server_program` 권한을 얻을 수도 있습니다.
