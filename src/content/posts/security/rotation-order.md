---
title: "비밀번호를 바꿀 때 옛 값을 지우기 전에 확인할 한 가지"
description: "새 자격 증명을 배포한 것만 믿고 옛 값을 지우면 운영이 멈출 수 있습니다. 받는 쪽에서 새 값이 쓰이는지 확인한 뒤 옛 값을 끄고 지우는 순서를 봅니다."
category: security
level: 1
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "자격 증명은 새 값 추가, 새 값이 쓰이는지 확인, 옛 값 끄기, 옛 값 삭제의 순서로 바꿉니다. 두 값이 함께 유효한 기간이 있어야 중단 없이 바꿀 수 있습니다."
  - "배포 명령의 성공은 확인이 아닙니다. AWS IAM 액세스 키라면 새 키의 마지막 사용 시각이 배포 뒤인지 보고, 직접 만든 시스템이라면 받는 쪽 로그에 새 ID의 끝자리가 찍히는지 봅니다."
  - "옛 값은 먼저 끄고 인증 실패를 지켜본 뒤 지웁니다. 끄거나 지운 효과가 천천히 퍼지면 오류도 천천히 늘어 가용성 알림이 늦게 울릴 수 있습니다."
tags: [자격 증명 교체, 키 교체, AWS IAM, 액세스 키, Wrangler]
needs: [secret-leak-response, eso-refresh]
next: [vault-dynamic-secrets, delete-guard]
sources:
  - { t: "Cloudflare, Cloudflare incident on March 21, 2025", u: "https://blog.cloudflare.com/cloudflare-incident-march-21-2025/" }
  - { t: "Cloudflare Workers 문서: Wrangler 환경", u: "https://developers.cloudflare.com/workers/wrangler/environments/" }
  - { t: "AWS Secrets Manager 사용 설명서: 교체 방식", u: "https://docs.aws.amazon.com/secretsmanager/latest/userguide/rotation-strategy.html" }
  - { t: "AWS IAM 사용 설명서: 액세스 키 교체", u: "https://docs.aws.amazon.com/IAM/latest/UserGuide/id-credentials-access-keys-update.html" }
  - { t: "AWS CLI 명령 설명서: get-access-key-last-used", u: "https://docs.aws.amazon.com/cli/latest/reference/iam/get-access-key-last-used.html" }
---

2025년 3월 21일, 객체 저장소 서비스가 뒤쪽 저장 장치에 접속할 때 쓰는 자격 증명을 바꾸고 있었습니다. 자격 증명은 프로그램이 상대 시스템에 자기가 누구인지 증명하는 값입니다. 여기서는 ID와 비밀 키 한 쌍이었습니다. Cloudflare가 공개한 [사고 보고서](https://blog.cloudflare.com/cloudflare-incident-march-21-2025/)에 나온 일입니다.

새 값은 운영이 아닌 다른 환경에 들어갔고, 담당자는 그 사실을 모른 채 옛 값을 지웠습니다. 그 뒤 1시간 7분 동안 쓰기 요청이 모두 실패했고 읽기 요청도 약 35%가 실패했습니다. 옛 값을 지우기 전에 새 값이 실제로 쓰이는지 확인했다면 막을 수 있었습니다.

## 명령이 성공해도 다른 곳에 들어갈 수 있습니다

보고서에 따르면 새 값은 Cloudflare Workers의 배포 도구인 Wrangler로 넣었습니다. `wrangler secret put`은 비밀 값을 저장하고, `wrangler deploy`는 코드와 설정을 배포합니다. 두 명령 모두 `--env`를 빠뜨려서 운영 환경이 아닌 기본 환경에 들어갔습니다.

Worker는 Cloudflare에서 도는 서버 코드 한 벌입니다. [Wrangler 문서](https://developers.cloudflare.com/workers/wrangler/environments/)에 따르면 설정 파일에 환경을 여러 개 적으면 환경마다 이름이 다른 Worker가 생깁니다. 아래는 Worker 프로젝트 폴더에서 실행하는 명령과 문서의 예시 출력입니다. 실제로 배포되니 시험용 Worker에서만 따라 합니다.

```console
$ npx wrangler deploy
Uploaded my-worker
...
$ npx wrangler deploy --env production
Uploaded my-worker-production
...
```

`--env`가 없으면 `my-worker`, 있으면 `my-worker-production`에 올라갑니다. 둘 다 성공 출력이라 엉뚱한 곳에 넣었는지는 이름을 봐야 압니다.

```timeline
title: 옛 값을 지우고 한 시간 뒤에 오류가 시작됐습니다
desc: 보고서의 시각(UTC)입니다.
events:
  - at: "19:49"
    t: 새 자격 증명을 만듦
    d: 옛 값은 살려 둠
  - at: "20:19"
    t: "--env 없이 넣고 배포"
    tone: orange
  - at: "20:37"
    t: 옛 값을 지움
    tone: red
  - at: "21:38"
    t: 오류가 서서히 늘기 시작
    tone: red
  - at: "22:36"
    t: 운영 Worker의 배포 기록에서 원인을 찾음
  - at: "22:45"
    t: 운영에 새 값을 넣어 복구
    tone: green
```

## 두 값이 함께 유효한 기간을 둡니다

옛 값을 새 값으로 바꾸는 일을 교체(rotation)라고 합니다. 중단 없이 바꾸려면 새 값을 추가한 뒤에도 옛 값을 한동안 살려 둡니다. 그사이에 새 값이 쓰이는지 확인하고 옛 값을 끕니다. 지우는 일은 맨 마지막입니다.

```compare
title: 확인 단계가 빠지면 옛 값을 지우는 순간 멈춥니다
panels:
  - t: 사고 때의 순서
    tone: red
    steps:
      - 새 값 추가 | 옛 값도 유효합니다
      - 다른 환경에 배포 | 명령은 성공합니다
      - 옛 값 삭제 | 운영은 아직 옛 값을 씁니다
      - 인증 실패 | 되살릴 옛 값이 없습니다
  - t: 안전한 순서
    tone: green
    steps:
      - 새 값 추가 | 두 값 모두 유효합니다
      - 운영에 배포 | 앱이 새 값을 읽습니다
      - 받는 쪽에서 확인 | 새 값으로 들어온 요청을 봅니다
      - 옛 값 끄기 | 문제가 생기면 다시 켭니다
      - 옛 값 삭제 | 충분히 지켜본 뒤 지웁니다
```

AWS Secrets Manager에도 같은 원리가 있습니다. [교체 방식 문서](https://docs.aws.amazon.com/secretsmanager/latest/userguide/rotation-strategy.html)의 'alternating users' 방식은 DB 사용자를 두 명 두고, 교체할 때마다 한 명의 비밀번호만 바꿉니다. 그래서 교체 중에 비밀 값을 읽은 앱도 유효한 값을 받습니다. 'single user' 방식은 교체 중에 잠깐 접속이 거부될 수 있어 재시도로 대비합니다.

## 새 값이 쓰이는지는 받는 쪽에서 봅니다

배포 명령의 성공과 비밀 값 저장소의 갱신은 보내는 쪽의 기록입니다. 저장소가 바뀌어도 앱은 [옛 값을 계속 쥐고 있을 수 있습니다](/posts/eso-refresh/). 그래서 자격 증명을 검사하는 쪽의 기록으로 확인합니다.

AWS IAM 액세스 키는 프로그램이 AWS API를 부를 때 쓰는 키 ID와 비밀 키 한 쌍입니다. IAM 사용자 한 명은 키를 두 개까지 가질 수 있어, 교체할 때는 두 번째 키를 만듭니다. 명령은 `aws iam create-access-key --user-name Bob`이고, 비밀 키는 이 출력에서만 볼 수 있습니다. `Bob`은 AWS CLI 문서의 예시 사용자이니 내 IAM 사용자 이름으로 바꿉니다. 새 키를 앱에 넣는 과정은 [유출 대응 글](/posts/secret-leak-response/)에 있습니다.

키마다 마지막으로 쓰인 시각을 조회할 수 있습니다. IAM 관리 권한이 있는 내 PC에서 옛 키와 새 키를 차례로 조회합니다. 키 ID는 AWS 문서의 예시 값입니다. 첫 결과는 get-access-key-last-used 문서의 예시 출력에서 두 칸을 고른 것입니다. 둘째 결과는 문서가 설명한 '쓰인 적 없는 키'의 형식입니다.

```console
$ q='AccessKeyLastUsed.[LastUsedDate,ServiceName]'
$ aws iam get-access-key-last-used --access-key-id AKIAIOSFODNN7EXAMPLE \
    --query "$q" --output text
2015-06-16T22:45:00Z	iam
$ aws iam get-access-key-last-used --access-key-id AKIAI44QH8DHBEXAMPLE \
    --query "$q" --output text
None	N/A
```

문서에 따르면 쓰인 적 없는 키는 `LastUsedDate`가 비어 있고 `ServiceName`이 `N/A`입니다. AWS CLI의 텍스트 출력은 빈 값을 `None`으로 찍습니다. 새 키가 이 상태라면 앱이 아직 새 키를 쓰지 않은 것입니다. 이때 옛 키를 지우면 사고 때와 똑같이 멈춥니다.

새 키의 첫 칸에 배포 뒤의 시각이 찍히고, 며칠 기다려도 옛 키의 시각이 그대로일 때 다음 단계로 갑니다.

직접 만든 시스템이라면 자격 증명 ID의 끝 몇 자리를 로그에 남깁니다. Cloudflare는 사고 뒤 API 서버의 로그에 이 끝자리를 넣었습니다. 옛 값을 지우기 전에는 새 ID의 끝자리가 저장 장치의 로그와 맞는지 확인하게 했습니다. 비밀 키 자체는 로그에 남기지 않습니다.

## 옛 값은 지우기 전에 먼저 끕니다

AWS IAM 문서는 옛 키가 쓰이지 않는 것으로 보여도 바로 지우지 말고 먼저 끄라고 권합니다. 끈 키는 다시 켤 수 있지만 지운 키는 되살릴 수 없습니다. 키 ID는 내 옛 키의 ID로 바꿔 같은 PC에서 옛 키를 끕니다. 문서에 따르면 이 명령은 성공해도 아무것도 출력하지 않습니다.

```bash
aws iam update-access-key --user-name Bob \
  --access-key-id AKIAIOSFODNN7EXAMPLE --status Inactive
```

같은 PC에서 두 키의 상태를 확인합니다. 아래는 list-access-keys 문서의 예시 출력에서 두 칸을 고르고, 상태를 끈 뒤에 맞게 바꾼 예시입니다.

```console
$ aws iam list-access-keys --user-name Bob \
    --query 'AccessKeyMetadata[].[AccessKeyId,Status]' --output text
AKIAIOSFODNN7EXAMPLE	Inactive
AKIAI44QH8DHBEXAMPLE	Active
```

그다음 앱의 인증 실패를 지켜봅니다. 옛 키를 쓰던 앱이 멈추면 같은 PC에서 옛 키를 다시 켭니다. 그 앱에 새 키를 넣은 뒤 다시 끕니다.

```bash
aws iam update-access-key --user-name Bob \
  --access-key-id AKIAIOSFODNN7EXAMPLE --status Active
```

다시 켠 뒤에는 앞의 `list-access-keys` 명령으로 옛 키가 `Active`인지 확인합니다.

모든 앱이 새 키로 동작하면 `aws iam delete-access-key`로 옛 키를 지웁니다.

## 오류가 천천히 늘면 원인을 늦게 찾습니다

[IAM 문서](https://docs.aws.amazon.com/IAM/latest/UserGuide/troubleshoot_general.html)에 따르면 IAM의 변경은 모든 곳에 보이기까지 시간이 걸립니다. 그 사고에서는 삭제가 저장 장치 전체에 천천히 퍼져서, 옛 값을 지우고 약 1시간 뒤에야 오류가 나기 시작했습니다. 오류가 조금씩 늘어 가용성 지표로는 바로 알아채기 어려웠다고 보고서는 적었습니다. 다만 가용성 알림은 오류 시작 7분 뒤(21:45)에 울렸고, 늦어진 것은 원인을 찾은 시각(22:36)입니다.

교체 작업에서는 전체 가용성 대신 인증 실패 응답(예: HTTP 401, 403)의 수를 따로 봅니다. 교체 전보다 늘면 작업을 멈추고 옛 값을 다시 켭니다. 옛 값을 끈 뒤 퍼지는 시간을 넉넉히 넘겨도 실패가 늘지 않을 때 지웁니다.
