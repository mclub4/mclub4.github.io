---
title: "한 시간 뒤 저절로 사라지는 DB 비밀번호"
description: "Vault가 앱마다 새 DB 계정을 만들어 주는 과정과 Vault가 멈췄을 때도 비밀번호가 만료되는 이유를 살펴봅니다."
category: tools
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "앱이 요청할 때마다 Vault가 DB에 새 계정을 만듭니다."
  - "기한을 한 시간으로 정하고 앱이 갱신하지 않으면 Vault가 한 시간 뒤에 계정을 지웁니다."
  - "PostgreSQL에 비밀번호 만료 시각도 적어 두면 Vault가 멈춰도 그 시각부터는 그 비밀번호로 새로 접속할 수 없습니다."
tags: [Vault, PostgreSQL, 동적 시크릿, lease, 쿠버네티스, OpenBao]
needs: []
next: [exposed-db, k8s-2027-stack]
sources:
  - { t: "Vault 공식 문서: PostgreSQL 계정 발급 예제", u: "https://developer.hashicorp.com/vault/docs/secrets/databases/postgresql" }
  - { t: "Vault 공식 문서: 기한과 갱신, 회수", u: "https://developer.hashicorp.com/vault/docs/concepts/lease" }
  - { t: "Vault 공식 문서: 쿠버네티스 인증", u: "https://developer.hashicorp.com/vault/docs/auth/kubernetes" }
  - { t: "PostgreSQL 매뉴얼: CREATE ROLE과 VALID UNTIL", u: "https://www.postgresql.org/docs/current/sql-createrole.html" }
  - { t: "Vault 공식 문서: Seal과 Unseal", u: "https://developer.hashicorp.com/vault/docs/concepts/seal" }
---

주문 내역을 보려고 3년 전에 만든 비밀번호가 있습니다. 주문 앱도 쓰고 밤마다 매출을 집계하는 프로그램도 씁니다. 오늘 이 비밀번호를 바꾸면 내일 아침에 매출 보고서가 나올까요? 그동안 어디에 몇 번이나 복사해 뒀는지 아는 사람이 없습니다.

## 같은 명령을 두 번 치면 계정이 두 개 생깁니다

Vault는 비밀번호 같은 비밀을 보관하고 필요할 때 꺼내 주는 도구입니다. 그런데 다음 명령을 치면 방금 전까지 데이터베이스(DB)에 없던 계정이 생깁니다. Vault 공식 문서에 나온 PostgreSQL 예제입니다.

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

맨 아래가 새 계정 이름입니다. 비밀번호는 바로 윗줄에 나오는데 여기서는 뺐습니다. 명령에는 `read`라고 적혀 있지만 한 번 더 읽으면 이름도 비밀번호도 달라집니다. 이렇게 요청할 때마다 새로 만드는 비밀을 **동적 시크릿**이라고 합니다.

가운데 `lease_duration`이 `1h`입니다. Vault는 어느 계정을 언제까지 쓰도록 내줬는지 기록합니다. 이 기록을 lease라고 합니다. 기한을 늘리거나 계정을 회수할 때는 `lease_id`로 어느 기록인지 지정합니다.

한 시간은 예제에서 정한 값입니다. `lease_renewable`이 `true`라서 만료 전에 갱신을 요청할 수 있습니다. 이 예제에서는 계속 갱신해도 처음 발급한 때부터 24시간까지만 쓸 수 있습니다.

## Vault에 처음 로그인할 때는 뭘 쓸까

쿠버네티스에서 앱이 돌아가는 단위를 파드라고 합니다. 파드마다 프로그램이 자기 신원을 밝힐 때 쓸 계정을 지정합니다. 이게 서비스 계정입니다.

Vault에서 쿠버네티스 인증을 켜면 앱은 파드에 들어 있는 서비스 계정 토큰을 내밀 수 있습니다. 토큰은 쿠버네티스가 발급한 신원 확인용 문자열입니다. Vault는 쿠버네티스에 이 토큰이 유효한지 물어봅니다. 앱 설정 파일에 Vault 로그인용 비밀번호를 따로 적어 둘 필요가 없습니다.

```seq
title: 주문 앱의 로그인부터 계정 회수까지
actors: [주문 앱, Vault, 쿠버네티스, DB]
msgs:
  - { from: 주문 앱, to: Vault, t: 서비스 계정 토큰 }
  - { from: Vault, to: 쿠버네티스, t: 토큰 확인 요청 }
  - { from: 쿠버네티스, to: Vault, t: 주문 앱 계정 확인, dash: true }
  - { from: Vault, to: 주문 앱, t: Vault 토큰, dash: true }
  - { from: 주문 앱, to: Vault, t: my-role 계정 요청, d: Vault 토큰 제시 }
  - { note: 발급 권한 확인, at: Vault }
  - { from: Vault, to: DB, t: 읽기 전용 계정 생성 }
  - { from: Vault, to: 주문 앱, t: 계정과 비밀번호, dash: true }
  - { from: 주문 앱, to: DB, t: 주문 내역 조회, tone: green }
  - { gap: 갱신 없이 한 시간이 지남 }
  - { from: Vault, to: DB, t: 계정 삭제, tone: red }
```

권한은 두 곳에서 정합니다. Vault 정책에는 주문 앱이 `database/creds/my-role`을 읽어도 된다고 적습니다. 그럼 이 계정으로 주문 금액을 고칠 수도 있을까요?

그건 관리자가 `my-role`에 미리 적어 둔 SQL에 달려 있습니다. Vault는 DB에 계정을 만들 권한을 받아 두고 요청이 올 때마다 이 SQL을 실행합니다. 예제에서는 새 계정에 표를 읽는 권한(`SELECT`)만 줍니다.

## 밤새 도는 앱은 한 시간마다 멈출까

앱이 기한을 갱신하면 같은 계정을 더 쓸 수 있습니다. 더는 갱신할 수 없다면 기한이 끝나기 전에 앱이 새 계정을 요청해야 합니다. 로그인할 때 받은 Vault 토큰에도 기한이 있습니다. 토큰이 먼저 만료되면 그 토큰으로 받은 DB 계정도 함께 지워집니다. 그래서 앱은 Vault 토큰도 갱신해야 합니다.

예를 들어 첫 계정을 받은 지 50분 뒤에 한 번 더 요청하면 어떻게 될까요?

```spans
title: 갱신하지 않고 50분째에 새 계정을 받은 경우
axis: { from: 0, to: 120, step: 20, unit: 분 }
rows:
  - t: 첫 계정
    bars: [{ from: 0, to: 60, t: 60분, tone: blue }]
  - t: 다음 계정
    bars: [{ from: 50, to: 110, t: 60분, tone: green }]
  - t: 둘 다 유효
    bars: [{ from: 50, to: 60, t: 10분, tone: orange }]
```

두 계정을 다 쓸 수 있는 10분 동안 앱은 새 계정으로 DB에 접속해 봅니다. 조회까지 되면 그때부터 들어오는 주문은 새 연결로 처리합니다. 첫 계정으로 하던 일이 끝나면 옛 연결을 닫습니다.

이제 주문 앱과 매출 집계 프로그램은 각자 계정을 씁니다. 주문 앱의 비밀번호가 새면 그 계정만 회수해도 매출 집계는 계속 돌아갑니다. Vault 감사 로그를 켜 두면 어떤 서비스 계정이 발급을 요청했는지 남습니다. 실제로 어느 DB 계정이 언제 접속했는지는 DB 접속 로그에서 봅니다.

## Vault가 꺼져도 한 시간 뒤에 사라질까

Vault가 멈추면 새 계정을 받거나 기한을 늘릴 수 없습니다. 그래도 주문 앱이 곧바로 멈추지는 않습니다. 그림에서 주문 내역을 조회하는 화살표는 앱에서 DB로 곧장 갑니다.

문제는 마지막 화살표입니다. **계정을 지우는 쪽은 Vault입니다.** Vault가 꺼져 있으면 시간이 지나도 DB에 계정이 남을 수 있습니다.

앞의 예제에서 계정을 만드는 SQL을 보면 `VALID UNTIL '{{expiration}}'`이 들어 있습니다. Vault가 이 자리에 비밀번호 만료 시각을 적어 줍니다. PostgreSQL은 로그인할 때 자기 시계로 이 시각을 확인합니다. 계정이 남아 있어도 그 시각이 지나면 복사해 둔 비밀번호는 쓸모가 없습니다.

> [!WARNING]
> `VALID UNTIL`은 이미 열린 연결을 끊지 않습니다. 만료를 시험할 때는 쓰던 연결에서 다시 조회하지 말고 같은 비밀번호로 새 연결을 열어 봅니다.

Vault를 다시 켤 때도 확인할 게 있습니다. Vault는 잠긴 상태(sealed)로 시작합니다. 저장소에 접근할 수는 있어도 암호화한 데이터를 읽을 수는 없습니다. 다시 데이터를 읽도록 잠금을 푸는 절차가 unseal입니다. 자동으로 풀도록 설정하지 않았다면 관리자가 나눠 보관한 키 조각을 정해진 수만큼 모아야 합니다.

## 어떤 도구를 고를까

Vault처럼 계정을 발급하고 회수하는 도구로 [OpenBao](https://openbao.org/blog/karras-os-siemens-2026-talk/)도 있습니다. 2023년 8월에 HashiCorp가 [라이선스 변경을 발표](https://discuss.hashicorp.com/t/hashicorp-projects-changing-license-to-business-source-license-v1-1/57106)했습니다. 그 뒤 개발자들이 변경 전 Vault 코드에서 갈라져 나와 만든 프로젝트입니다. 지금은 리눅스 재단 산하에 있습니다.

비밀번호를 한곳에서 바꾸고 여러 앱에 나눠 주기만 하면 될 때도 있습니다. 이때는 클라우드 비밀 저장소에 비밀번호를 둡니다. External Secrets Operator가 그 값을 쿠버네티스 Secret에 복사해 줍니다. Secret은 파드에 비밀번호 같은 값을 건네는 쿠버네티스 자원입니다.

Amazon RDS에서 IAM 인증을 지원하는 DB라면 앱이 가진 AWS 권한으로 접속용 토큰을 발급받을 수 있습니다. 이 토큰을 DB 비밀번호 자리에 넣습니다.
