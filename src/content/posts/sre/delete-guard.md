---
title: "운영 데이터를 실수로 지우지 않게 하려면 무엇부터 바꿀까"
description: "조심하자는 다짐은 통제 위계의 아래쪽 대책입니다. 산업 안전의 통제 위계로 삭제 사고의 대책을 견주고, 지운 것을 되살릴 수 있는지 설정을 확인합니다."
category: sre
level: 1
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "산업 안전의 통제 위계는 제거, 대체, 공학적 통제, 관리적 통제, 개인 보호구 순으로 효과가 크다고 봅니다. 검토와 교육 같은 관리적 통제는 사람이 매번 지켜야 효과가 나서 아래쪽에 있습니다."
  - "삭제 사고라면 일시 삭제와 보존 기간은 대체에, 앱 계정이 테이블을 소유하지 않게 해 DROP을 막는 것과 대상이 예상과 다르면 멈추는 스크립트는 공학적 통제에 넣을 수 있습니다."
  - "Cloud Storage 버킷의 일시 삭제 보존 기간과 PostgreSQL 테이블, 스키마, 데이터베이스의 소유자를 확인합니다. 재발 방지 항목이 모두 관리적 통제라면 위 칸의 대책을 하나 더 넣습니다."
tags: [삭제 사고, 통제 위계, 일시 삭제, soft delete, 재발 방지, PostgreSQL]
needs: [postmortem, backup-restore]
next: [pv-reclaim, sudo-scope]
sources:
  - { t: "Atlassian, Post-Incident Review on the Atlassian April 2022 outage", u: "https://www.atlassian.com/engineering/post-incident-review-april-2022-outage" }
  - { t: "Google Cloud 블로그, GCVE 사고 설명(2024-05-25)", u: "https://cloud.google.com/blog/products/infrastructure/details-of-google-cloud-gcve-incident" }
  - { t: "NIOSH, About Hierarchy of Controls", u: "https://www.cdc.gov/niosh/hierarchy-of-controls/about/index.html" }
  - { t: "Hillel Wayne, The Hierarchy of Controls", u: "https://www.hillelwayne.com/post/hoc/" }
  - { t: "Cloud Storage 문서: 일시 삭제(soft delete)", u: "https://cloud.google.com/storage/docs/soft-delete" }
---

2022년 4월 5일, 옛 앱을 지우는 스크립트가 운영에서 돌았습니다. 입력 목록에는 앱 ID 대신 그 앱이 설치된 사이트의 ID가 들어 있었습니다. 사이트는 고객 한 곳이 쓰는 여러 제품을 담는 단위입니다. 삭제 API는 두 ID를 모두 받았습니다. 그래서 07:38부터 08:01(UTC)까지 23분 동안 경고 없이 사이트 883개를 지웠습니다. Atlassian의 [사고 보고서](https://www.atlassian.com/engineering/post-incident-review-april-2022-outage)에 나온 일입니다.

2024년 5월 Google Cloud가 [공개한 사고](https://cloud.google.com/blog/products/infrastructure/details-of-google-cloud-gcve-incident)는 빈칸에서 시작했습니다. 운영자가 고객의 사설 클라우드를 만들며 입력값 하나를 비워 두자 시스템이 '1년 기한'을 기본값으로 넣었습니다. 1년 뒤 사설 클라우드가 고객에게 알림 없이 지워졌습니다.

두 사고 모두 절차는 있었습니다. 첫 사고의 동료 검토는 ID의 종류를 대조하지 않았고, 두 번째 사고의 운영자들은 내부 통제 절차를 따랐습니다.

## 대책의 효과에는 순서가 있습니다

미국 국립산업안전보건연구소(NIOSH)의 통제 위계(hierarchy of controls)는 위험을 줄이는 대책을 효과 순으로 다섯 단계에 나눕니다. NIOSH에 따르면 위 세 단계는 사람이 크게 관여하지 않아도 위험을 막고, 아래 두 단계는 사람이 꾸준히 애써야 효과가 납니다.

그림의 DROP 권한, 교육, 빨간 배경은 운영 DB 삭제를 다룬 [Hillel Wayne의 글](https://www.hillelwayne.com/post/hoc/)에서 가져왔습니다. 나머지는 이 글이 두 보고서에서 골라 넣은 예시입니다.

```layers
title: 위로 갈수록 사람의 주의에 덜 기댑니다
layers:
  - t: 제거
    d: 위험한 작업 자체를 없앱니다
    tone: ink
    items: [사람이 값을 넣던 내부 도구 폐기]
  - t: 대체
    d: 지우는 일을 되돌릴 수 있게 바꿉니다
    tone: green
    items: [일시 삭제, 보존 기간]
  - t: 공학적 통제
    d: 시스템이 잘못된 작업을 거부합니다
    tone: blue
    items: [앱 계정은 DROP 불가, 대상이 다르면 멈추는 스크립트]
  - t: 관리적 통제
    d: 사람이 지킬 절차를 정합니다
    tone: orange
    items: [동료 검토, 체크리스트, 교육]
  - t: 개인 보호구
    d: 사람이 몸에 지니거나 눈으로 봅니다
    tone: red
    items: [운영 터미널의 빨간 배경]
```

두 번째 사고의 보고서는 그 내부 도구를 없애고 일을 자동화했다고 적었습니다. 사람이 값을 넣는 작업이 사라졌으니 '제거'입니다.

일시 삭제(soft delete)는 지운 데이터를 숨겨 두었다가 보존 기간이 지나면 완전히 지웁니다. 지우는 일을 되돌릴 수 있게 바꾸니 '대체'입니다. 첫 사고 보고서의 첫 재발 방지 항목도 모든 시스템의 일시 삭제였습니다.

Hillel Wayne은 `[y/N]` 확인 창을 공학적 통제의 약한 예로 듭니다. 손에 익으면 습관처럼 y를 누르게 됩니다. 같은 글은 [백업](/posts/backup-restore/)을 사고 뒤에 되살리는 수단으로 보고 이 위계에 넣지 않습니다.

## 지운 객체를 되살릴 수 있는지 봅니다

[Google Cloud Storage 문서](https://cloud.google.com/storage/docs/soft-delete)에 따르면 이 기능을 지원하는 버킷에서는 지운 버킷과 객체가 기본으로 7일 동안 일시 삭제 상태로 남습니다. 보존 기간은 3일에서 90일 사이로 바꿀 수 있고, 0이면 꺼집니다.

gcloud CLI로 로그인한 내 PC에서 [문서의 JSON API 요청](https://cloud.google.com/storage/docs/use-soft-delete)으로 정책을 봅니다. `my-bucket`은 내 버킷 이름으로 바꿉니다. 출력은 [버킷 자원 문서](https://cloud.google.com/storage/docs/json_api/v1/buckets)의 형식에 기본값을 넣은 예시입니다.

```console
$ curl -s -H "Authorization: Bearer $(gcloud auth print-access-token)" \
    "https://storage.googleapis.com/storage/v1/b/my-bucket?fields=softDeletePolicy"
{
  "softDeletePolicy": {
    "retentionDurationSeconds": "604800",
    ...
  }
}
```

604800초는 7일(7 × 86,400초)입니다. 0이면 일시 삭제가 꺼진 것이라 이 기능으로는 되살릴 수 없습니다. 임시 파일용 버킷은 저장 비용 때문에 일부러 끄기도 합니다.

바꾸기 전에 앞의 출력에서 지금 값을 적어 둡니다. 켜려면 같은 PC에서 보존 기간을 정하고 앞의 `curl` 명령으로 값을 다시 봅니다. 새 기간은 바꾼 뒤에 지운 객체부터 적용됩니다.

```bash
gcloud storage buckets update gs://my-bucket --soft-delete-duration=7d
```

원래 꺼져 있던 버킷을 되돌리려면 같은 PC에서 다음 명령을 실행합니다. 다른 기간이었다면 적어 둔 값을 `--soft-delete-duration`에 넣습니다.

```bash
gcloud storage buckets update --clear-soft-delete gs://my-bucket
```

## 앱 계정이 테이블을 DROP할 수 있는지 봅니다

[PostgreSQL 19 문서](https://www.postgresql.org/docs/19/sql-droptable.html)에 따르면 테이블을 DROP할 수 있는 것은 테이블 소유자, 스키마 소유자, 슈퍼유저뿐입니다. 스키마는 데이터베이스 안에서 테이블을 묶는 이름 공간이고, 클러스터는 PostgreSQL 서버 하나가 관리하는 데이터베이스 묶음입니다. [PostgreSQL 15부터](https://www.postgresql.org/docs/release/15.0/) 새로 만든 클러스터와 데이터베이스에서는 `public` 스키마의 소유자가 `pg_database_owner`입니다. 이 역할에는 데이터베이스 소유자가 저절로 속하므로, 앱 계정이 데이터베이스 소유자라면 `public`의 테이블을 모두 지울 수 있습니다.

DB에 접속할 수 있는 서버에서 앱 계정으로 psql을 열고, 시스템 카탈로그만 읽는 이 쿼리를 실행합니다. `orders`는 예시 테이블입니다.

```sql
SELECT current_user,
       t.tableowner,
       pg_get_userbyid(n.nspowner) AS schema_owner,
       pg_get_userbyid(d.datdba) AS db_owner,
       r.rolsuper
FROM pg_tables t
JOIN pg_namespace n ON n.nspname = t.schemaname
JOIN pg_database d ON d.datname = current_database()
JOIN pg_roles r ON r.rolname = current_user
WHERE t.schemaname = 'public' AND t.tablename = 'orders';
```

psql의 표 형식을 따른 예시 출력입니다.

```text
 current_user | tableowner |   schema_owner    | db_owner | rolsuper
--------------+------------+-------------------+----------+----------
 app          | app        | pg_database_owner | app      | f
(1 row)
```

이 예의 `app`은 테이블과 데이터베이스를 소유하므로 DROP할 수 있습니다. 소유자를 옮기면 권한도 바뀌니 시험 DB에서 먼저, 관리자 계정으로 합니다. 아래처럼 마이그레이션용 역할(예시 `migrator`)에 넘기고 앱에 쓰던 권한을 다시 줍니다.

```sql
ALTER TABLE public.orders OWNER TO migrator;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.orders TO app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO app;
```

앱이 데이터베이스도 소유하면 [`ALTER DATABASE`](https://www.postgresql.org/docs/19/sql-alterdatabase.html)로 그 소유자도 옮기고, 앞의 쿼리로 바뀌었는지 봅니다. DROP을 막아도 `DELETE`로 행은 지울 수 있으니 일시 삭제와 백업도 둡니다.

## 지우는 스크립트는 대상이 다르면 멈춥니다

첫 사고의 스크립트가 대상의 종류를 먼저 확인했다면 사이트임을 알았을 것입니다. 쿠버네티스의 `kubectl delete`에 `--dry-run=server`를 붙이면 API 서버가 요청을 검사만 하고 지우지 않습니다.

kubectl로 클러스터에 접속하는 내 PC에서 실행합니다. 네임스페이스와 라벨은 예시이고, 출력은 [kubectl v0.38.0 소스](https://github.com/kubernetes/kubectl/blob/v0.38.0/pkg/cmd/delete/delete.go#L495-L528)의 형식을 따랐습니다.

```console
$ kubectl delete deployment,service -n shop -l app=legacy-report --dry-run=server
deployment.apps "legacy-report" deleted from shop namespace (server dry run)
service "legacy-report" deleted from shop namespace (server dry run)
```

이 출력을 사람이 읽고 넘기면 관리적 통제입니다. 종류나 개수가 예상과 다를 때 스크립트가 알아서 멈춰야 공학적 통제입니다. 아래 검사를 Bash 스크립트 파일의 삭제 명령 앞에 둡니다.

```bash
set -o pipefail
want=$'deployment.apps/legacy-report\nservice/legacy-report'
plan=$(kubectl delete deployment,service -n shop -l app=legacy-report \
  --dry-run=server -o name | LC_ALL=C sort) || exit 1
if [ "$plan" != "$want" ]; then
  printf '예상과 다릅니다. 지우지 않고 멈춥니다.\n%s\n' "$plan" >&2
  exit 1
fi
```

`-o name`은 `종류.그룹/이름`을 한 줄에 하나씩 찍습니다(그룹이 없는 `service`는 `종류/이름`). `$'...'` 안의 `\n`은 줄바꿈입니다. 정렬한 목록이 예상과 한 글자라도 다르면 멈춥니다.

## 재발 방지 항목은 위 칸부터 고릅니다

[장애 보고서](/posts/postmortem/)의 재발 방지 항목마다 어느 칸인지 적어 봅니다. 첫 사고라면 'ID를 두 번 확인한다'는 관리적 통제입니다. '삭제 API가 사이트 ID를 거부한다'는 공학적 통제, '모든 삭제를 일시 삭제로 바꾼다'는 대체입니다.

위 칸의 대책은 만들기 어려우니, 당장은 관리적 통제로 버티더라도 하나를 골라 담당자와 기한을 정합니다.
