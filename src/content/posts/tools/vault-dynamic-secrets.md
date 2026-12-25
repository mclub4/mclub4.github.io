---
title: "한 시간 뒤 DB 비밀번호는 저절로 사라질까"
description: "Vault가 주문 앱에 DB 계정을 발급하는 과정과 Vault가 멈춰도 PostgreSQL이 만료된 비밀번호를 거부하는 이유를 살펴봅니다."
category: tools
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "이 예제에서 Vault는 요청마다 새 DB 계정을 만들고 사용 기한을 한 시간으로 정합니다."
  - "갱신 없이 기한이 지나면 Vault가 계정 회수를 시도하지만, DB 연결이나 권한 문제로 실패할 수 있습니다."
  - "PostgreSQL에서 VALID UNTIL로 정한 시각이 지나면 Vault가 멈춰 있어도 그 비밀번호로 새로 접속할 수 없습니다."
tags: [Vault, PostgreSQL, 동적 시크릿, lease, 쿠버네티스, VALID UNTIL]
needs: [secret-mount]
next: [exposed-db, k8s-2027-stack]
sources:
  - { t: "Vault 공식 문서: PostgreSQL 계정 발급 예제", u: "https://developer.hashicorp.com/vault/docs/secrets/databases/postgresql" }
  - { t: "Vault 공식 문서: 토큰 만료와 lease 회수", u: "https://developer.hashicorp.com/vault/docs/concepts/tokens" }
  - { t: "Vault 공식 문서: 계정 회수가 실패하는 경우", u: "https://developer.hashicorp.com/vault/tutorials/monitoring/troubleshoot-irrevocable-leases" }
  - { t: "PostgreSQL 매뉴얼: CREATE ROLE과 VALID UNTIL", u: "https://www.postgresql.org/docs/19/sql-createrole.html" }
  - { t: "PostgreSQL 매뉴얼: pg_roles의 비밀번호 만료 시각", u: "https://www.postgresql.org/docs/19/view-pg-roles.html" }
---

주문 내역을 보려고 3년 전에 만든 비밀번호가 있습니다. 주문 앱도 쓰고 밤마다 매출을 집계하는 프로그램도 씁니다. 오늘 이 비밀번호를 바꾸면 내일 아침에 매출 보고서가 나올까요? 그동안 어디에 몇 번이나 복사해 뒀는지 아는 사람이 없습니다.

## 같은 명령을 두 번 치면 계정이 두 개 생깁니다

Vault는 비밀번호 같은 비밀을 보관하고 필요할 때 꺼내 주는 도구입니다. 데이터베이스(DB)에 새 계정을 만들어 줄 수도 있습니다.

시험용 Vault와 PostgreSQL은 관리자가 따로 띄워 둡니다. 관리자는 관리자 토큰으로 로그인한 Bash에서 [공식 예제](https://developer.hashicorp.com/vault/docs/secrets/databases/postgresql)의 세 명령을 실행합니다. 순서대로 DB 계정 발급 기능을 켜고, Vault가 PostgreSQL에 접속할 정보를 적고, 계정 발급 규칙 `my-role`을 만듭니다. DB 주소, `vaultuser`, `vaultpass`, `database-name`은 예제의 값이므로 시험 환경에 맞게 바꿉니다.

```bash
vault secrets enable database &&
vault write database/config/my-postgresql-database \
    plugin_name="postgresql-database-plugin" \
    allowed_roles="my-role" \
    connection_url="postgresql://{{username}}:{{password}}@localhost:5432/database-name" \
    username="vaultuser" \
    password="vaultpass" \
    password_authentication="scram-sha-256" &&
vault write database/roles/my-role \
    db_name="my-postgresql-database" \
    creation_statements="CREATE ROLE \"{{name}}\" WITH LOGIN \
        PASSWORD '{{password}}' VALID UNTIL '{{expiration}}'; \
        GRANT SELECT ON ALL TABLES IN SCHEMA public TO \"{{name}}\";" \
    default_ttl="1h" \
    max_ttl="24h"
```

공식 예제에서 첫 명령과 셋째 명령은 `Success!`로 시작하는 줄을 출력합니다. 앞의 두 명령이 실패하면 블록이 거기서 멈춥니다. `my-role`의 기본 기한(`default_ttl`)은 한 시간, 최대 기한(`max_ttl`)은 24시간입니다.

관리자는 계정 발급과 기한 갱신만 허용하는 [정책](https://developer.hashicorp.com/vault/docs/concepts/policies)을 `order-app.hcl`에 적습니다. 갱신 API는 [`POST /sys/leases/renew`](https://developer.hashicorp.com/vault/api-docs/system/leases)라서 `update` 권한이 필요합니다. `vault policy write order-app order-app.hcl`로 등록하고 이 정책을 붙인 사용자를 만듭니다.

```hcl
path "database/creds/my-role" {
  capabilities = ["read"]
}
path "sys/leases/renew" {
  capabilities = ["update"]
}
```

내 PC에 Vault CLI와 PostgreSQL 접속 도구인 `psql`을 설치합니다. 환경 변수 `VAULT_ADDR`에 시험용 Vault 주소를 넣습니다. `order-app` 정책을 받은 사용자로 Vault에 로그인합니다.

내 PC에서 계정을 발급받습니다. Vault 공식 예제에서 비밀번호 한 줄을 뺀 출력입니다.

```console
$ vault read database/creds/my-role
Key                Value
---                -----
lease_id           database/creds/my-role/2f6a614c-4aa2-7b19-24b9-ad944a8d4de6
lease_duration     1h
lease_renewable    true
...
username           v-vaultuse-my-role-x
```

맨 아래가 새 계정 이름입니다. 명령에는 `read`라고 적혀 있지만 한 번 더 읽으면 이름도 비밀번호도 달라집니다. 이렇게 요청할 때마다 새로 만드는 비밀을 **동적 시크릿**이라고 합니다.

가운데 `lease_duration`이 `1h`입니다. Vault는 어느 계정을 언제까지 쓰도록 내줬는지 기록합니다. 이 기록을 lease라고 합니다. 갱신하거나 회수할 때는 `lease_id`로 이 기록을 지정합니다.

`lease_renewable`이 `true`라서 만료 전에 갱신을 요청할 수 있습니다. 갱신해도 처음 발급한 때부터 최대 24시간입니다.

## Vault에 처음 로그인할 때는 뭘 쓸까

쿠버네티스에서 앱이 돌아가는 단위를 파드라고 합니다. 파드 안의 앱은 서비스 계정으로 신원을 밝힙니다.

Vault에서 [쿠버네티스 인증](https://developer.hashicorp.com/vault/docs/auth/kubernetes)을 설정하면 앱은 파드에 들어 있는 서비스 계정 토큰을 내밀 수 있습니다. 토큰은 쿠버네티스가 발급한 신원 확인용 문자열입니다. Vault는 쿠버네티스에 이 토큰이 유효한지 물어봅니다. 앱 설정 파일에 Vault 로그인용 비밀번호를 따로 적어 둘 필요가 없습니다.

```seq
title: 주문 앱의 로그인부터 계정 회수 시도까지
desc: 발급에 쓴 Vault 토큰이 한 시간 넘게 유효하고 계정을 미리 회수하지 않는 경우입니다.
actors: [주문 앱, Vault, 쿠버네티스, DB]
msgs:
  - { from: 주문 앱, to: Vault, t: 서비스 계정 토큰 }
  - { from: Vault, to: 쿠버네티스, t: 토큰 확인 요청 }
  - { from: 쿠버네티스, to: Vault, t: 주문 앱 계정 확인, dash: true }
  - { from: Vault, to: 주문 앱, t: Vault 토큰, dash: true }
  - { from: 주문 앱, to: Vault, t: my-role로 발급 요청, d: Vault 토큰 제시 }
  - { note: 발급 권한 확인, at: Vault }
  - { from: Vault, to: DB, t: 계정 생성과 조회 권한 부여 }
  - { from: Vault, to: 주문 앱, t: 계정과 비밀번호, dash: true }
  - { from: 주문 앱, to: DB, t: 주문 내역 조회, tone: green }
  - { gap: 갱신 없이 한 시간이 지남 }
  - { from: Vault, to: DB, t: 계정 삭제 요청, tone: red }
```

권한은 두 곳에서 정합니다. Vault 정책에는 주문 앱이 `database/creds/my-role`을 읽어도 된다고 적습니다. DB에서 주문 내역을 읽을 권한은 `my-role`의 `creation_statements`에 적습니다. 공식 예제에서 Vault는 계정을 발급할 때마다 DB에서 다음 SQL을 실행합니다.

```sql
CREATE ROLE "{{name}}" WITH LOGIN PASSWORD '{{password}}'
  VALID UNTIL '{{expiration}}';
GRANT SELECT ON ALL TABLES IN SCHEMA public TO "{{name}}";
```

Vault는 `{{name}}`과 `{{password}}`에 새 계정 이름과 비밀번호를 넣습니다. `{{expiration}}`에는 비밀번호 만료 시각을 넣습니다.

`CREATE ROLE`은 로그인할 수 있는 계정을 만듭니다. `GRANT SELECT`는 `public` 스키마에 이미 있는 모든 표에 조회 권한을 줍니다. 주문 내역만 읽는 앱에는 해당 표의 조회 권한만 줍니다.

## 밤새 도는 앱은 한 시간마다 멈출까

기한을 갱신하면 같은 계정을 더 쓸 수 있습니다. 더는 갱신할 수 없다면 앱은 만료 전에 새 계정을 요청합니다.

로그인할 때 받은 Vault 토큰에도 기한이 있습니다. 토큰이 먼저 만료되면 Vault는 그 토큰으로 받은 계정도 회수하려고 합니다. 갱신할 수 있는 토큰이라면 앱은 토큰도 만료 전에 갱신합니다.

발급에 쓴 토큰이 계속 유효하다고 가정합니다. 첫 계정을 갱신하는 대신 50분 뒤에 새 계정을 받습니다.

```spans
title: 갱신 없이 50분째에 새 계정을 받은 경우
desc: 발급에 쓴 Vault 토큰이 110분 내내 유효하고 계정을 미리 회수하지 않는 경우입니다.
axis: { from: 0, to: 120, step: 20, unit: 분 }
rows:
  - t: 첫 lease
    bars: [{ from: 0, to: 60, t: 60분, tone: blue }]
  - t: 다음 lease
    bars: [{ from: 50, to: 110, t: 60분, tone: green }]
  - t: 겹치는 시간
    bars: [{ from: 50, to: 60, t: 10분, tone: orange }]
```

두 계정의 사용 기한이 겹치는 10분 동안 앱은 새 계정으로 DB에 접속해 봅니다. 주문 내역이 보이면 이후 조회 요청은 새 연결로 처리합니다. 첫 계정으로 하던 일이 끝나면 옛 연결을 닫습니다.

주문 앱과 매출 집계 프로그램이 각자 계정을 쓰면 주문 앱의 비밀번호가 새도 그 계정만 따로 회수할 수 있습니다.

## Vault가 꺼져도 비밀번호는 만료될까

Vault가 멈추면 새 계정을 받거나 기한을 늘릴 수 없습니다. 이미 접속한 주문 앱은 DB에서 계속 주문 내역을 조회할 수 있습니다.

문제는 첫 그림의 마지막 화살표입니다. **계정을 지우는 쪽은 Vault입니다.** Vault가 멈추면 기한이 지나도 계정이 남을 수 있습니다. Vault가 돌아가도 DB 연결이나 삭제 권한에 문제가 있으면 회수에 실패할 수 있습니다.

PostgreSQL은 비밀번호로 로그인할 때 `VALID UNTIL`로 정한 시각을 직접 확인합니다. 계정이 남아 있어도 그 시각이 지나면 그 비밀번호로 새로 접속할 수 없습니다.

비밀번호 만료 시각은 lease가 끝나는 시각과 조금 다를 수 있습니다. [Vault v2.2.3의 발급 코드](https://github.com/hashicorp/vault/blob/v2.2.3/builtin/logical/database/path_creds_create.go#L147-L150)는 비밀번호가 lease보다 먼저 만료되지 않도록 5초를 더합니다.

## 비밀번호 만료 시각은 어디서 볼까

PostgreSQL의 `pg_roles`에서 `rolvaliduntil`을 보면 됩니다. 이번에는 한 계정을 갱신해 봅니다. 발급에 쓴 Vault 토큰은 실습이 끝날 때까지 유효해야 합니다.

비밀번호 인증을 쓰는 시험용 DB에 직접 접속합니다. 내 PC의 환경 변수 `PGSSLROOTCERT`에 관리자가 준 루트 인증서 파일 경로를 넣습니다. `db.example.com`과 `orders`는 시험용 서버 주소와 DB 이름으로 바꿉니다.

내 PC의 Bash에서 앞서 발급받은 계정의 `username`과 `lease_id`를 입력합니다. `psql`이 물을 때마다 그 계정의 비밀번호를 입력합니다.

```bash
read -r -p 'username: ' db_user
read -r -p 'lease_id: ' lease_id

check_db_expiry() {
  PGSSLMODE=verify-full psql -X -W -h db.example.com -d orders -U "$db_user" \
    -c 'SELECT rolname, now(), rolvaliduntil FROM pg_roles WHERE rolname = current_user;'
}
check_db_expiry
```

접속에 성공하면 계정 이름과 DB의 현재 시각, 비밀번호 만료 시각이 나옵니다.

계정을 받은 지 30분이 지나면 내 PC의 같은 Bash에서 [갱신을 요청](https://developer.hashicorp.com/vault/docs/commands/lease/renew)하고 다시 접속합니다.

```bash
vault lease renew -increment=1h "$lease_id" && check_db_expiry
```

`-increment=1h`는 [지금부터 한 시간](https://developer.hashicorp.com/vault/docs/concepts/lease)을 요청한다는 뜻입니다. Vault가 요청을 그대로 받아들이면 같은 계정의 만료 시각이 처음보다 약 30분 늦어집니다. 응답의 `lease_duration`과 다시 조회한 `rolvaliduntil`을 확인합니다.

> [!WARNING]
> `VALID UNTIL`은 이미 열린 연결을 끊지 않습니다. 쓰던 연결에서 조회가 돼도 새로 접속할 수 있다는 뜻은 아닙니다.

더 갱신하지 않고 새 만료 시각이 지날 때까지 기다립니다. 내 PC의 같은 Bash에서 `check_db_expiry`를 다시 실행합니다. 같은 비밀번호를 입력하면 이번에는 인증에 실패합니다.

[PostgreSQL 매뉴얼](https://www.postgresql.org/docs/19/client-authentication-problems.html)에 나오는 오류는 `password authentication failed`입니다. 이 오류만으로는 Vault가 계정을 지웠는지 알 수 없습니다.

내 PC에서 다른 계정으로 같은 시험용 DB에 접속합니다. `psql`에서 예시 이름을 발급받은 이름으로 바꿔 조회합니다.

```sql
SELECT rolname, now(), rolvaliduntil
FROM pg_roles
WHERE rolname = 'v-vaultuse-my-role-x';
```

행이 없으면 계정이 사라졌습니다. 행이 있고 `now()`가 `rolvaliduntil`보다 늦으면 계정은 남고 비밀번호만 만료된 상태입니다.
