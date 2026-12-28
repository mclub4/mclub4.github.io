---
title: "CI 키를 지우고 OIDC로 바꿨는데 남의 저장소도 들어올까"
description: "GitHub Actions가 OIDC로 AWS 역할을 맡을 때 신뢰 정책에 sub 조건이 없으면 다른 저장소의 워크플로도 그 역할을 맡습니다. 조건을 읽고, 기록을 찾고, 좁히는 법입니다."
category: tools
level: 2
date: 2026-12-28
checked: 2026-12-28
tldr:
  - "aud 조건만 있는 신뢰 정책은 GitHub Actions를 쓰는 다른 저장소의 토큰도 받아들입니다. 공식 액션을 쓰면 aud는 어느 저장소에서나 sts.amazonaws.com입니다."
  - "token.actions.githubusercontent.com:sub에 저장소와 브랜치나 environment까지 적어야 그 작업만 역할을 맡습니다. 2026년 7월 15일 뒤에 만든 저장소의 sub에는 소유자와 저장소의 숫자 ID가 붙습니다."
  - "지금 IAM은 sub(또는 job_workflow_ref) 조건이 없는 신뢰 정책을 새로 만들거나 고치면 거부하지만, 전부터 있던 정책은 다시 검사하지 않습니다. aws iam get-role로 조건을 읽고 CloudTrail에서 역할을 맡은 sub를 확인합니다."
tags: [GitHub Actions, OIDC, AWS IAM, 신뢰 정책, AssumeRoleWithWebIdentity, CloudTrail]
needs: [github-actions, oidc-flow]
next: [jump-host, image-provenance, terraform-drift]
sources:
  - { t: "Datadog Security Labs, Exploring GitHub-to-AWS keyless authentication flaws (2023-07-27, 2025-06 보충)", u: "https://securitylabs.datadoghq.com/articles/exploring-github-to-aws-keyless-authentication-flaws/" }
  - { t: "GitHub 문서: OpenID Connect reference, sub 형식과 immutable subject claims", u: "https://docs.github.com/en/actions/reference/security/oidc" }
  - { t: "AWS IAM 사용 설명서: Configuring a role for GitHub OIDC identity provider", u: "https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_create_for-idp_oidc.html#idp_oidc_Create_GitHub" }
  - { t: "AWS IAM 사용 설명서: Identity-provider controls for shared OIDC providers", u: "https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_providers_oidc_secure-by-default.html" }
  - { t: "AWS IAM 사용 설명서: CloudTrail의 AssumeRoleWithWebIdentity 이벤트 예시", u: "https://docs.aws.amazon.com/IAM/latest/UserGuide/cloudtrail-integration.html" }
  - { t: "AWS IAM 사용 설명서: 문서 변경 기록(2025-06-06 공유 OIDC 공급자 제한, 2026-05-12 job_workflow_ref)", u: "https://docs.aws.amazon.com/IAM/latest/UserGuide/document-history.html" }
  - { t: "GitHub Changelog: Immutable subject claims for GitHub Actions OIDC tokens (2026-04-23)", u: "https://github.blog/changelog/2026-04-23-immutable-subject-claims-for-github-actions-oidc-tokens/" }
---

GitHub Actions의 저장소 비밀값에 넣어 두었던 AWS 액세스 키를 지웠습니다. 이제 워크플로는 OIDC(OpenID Connect) 토큰을 내고 AWS 역할을 맡습니다. 그런데 역할의 신뢰 정책에는 토큰의 `aud`가 `sts.amazonaws.com`인지만 적었습니다. 이 역할은 다른 조직의 저장소에서도 맡을 수 있습니다.

2023년 7월 Datadog Security Labs는 공개 워크플로에서 역할 ARN 500개 넘게(AWS 계정 275개 넘게) 모아 조사했습니다. 일부 역할의 신뢰 정책에 `sub` 조건이 없었고, 그런 역할은 GitHub의 어느 저장소에서든 맡을 수 있었습니다.

## 신뢰 정책의 Condition부터 읽습니다

AWS의 역할(role)은 임시 자격 증명을 받아 쓰는 신원이고, 누가 맡을 수 있는지는 역할의 신뢰 정책에 적습니다.

IAM 조회 권한이 있는 내 PC에서 AWS CLI v2로 배포 역할 `deploy-prod`의 조건을 봅니다. API는 정책을 URL 인코딩해 돌려주지만 [AWS CLI](https://github.com/aws/aws-cli/blob/2.44.8/awscli/botocore/handlers.py#L503-L530)가 JSON으로 풀어 줍니다. 출력은 AWS IAM 문서의 GitHub 예시 정책에서 `sub` 줄을 뺀 모양입니다.

```console
$ aws iam get-role --role-name deploy-prod \
    --query 'Role.AssumeRolePolicyDocument.Statement[0].Condition'
{
    "StringEquals": {
        "token.actions.githubusercontent.com:aud": "sts.amazonaws.com"
    }
}
```

이 정책의 `Principal`은 내 계정에 등록한 GitHub 발급자 `token.actions.githubusercontent.com`입니다. 기본 설정에서는 GitHub.com의 모든 저장소가 같은 발급자에게서 토큰을 받습니다. 공식 액션 `aws-actions/configure-aws-credentials`는 어느 저장소에서나 기본값으로 `aud`를 `sts.amazonaws.com`으로 요청합니다. 공개 워크플로 파일에 역할 ARN이 적혀 있으면 누구나 자기 저장소에서 이 역할을 맡을 수 있습니다.

## 토큰을 임시 자격 증명으로 바꾸는 순서

작업에 `id-token: write` 권한이 있으면 GitHub은 작업마다 서명한 ID 토큰(JWT)을 발급합니다. 워크플로는 이 토큰을 AWS STS(Security Token Service)에 보내 역할을 맡습니다. 토큰의 구조는 [OIDC 글](/posts/oidc-flow/), 서명 검증은 [JWT 글](/posts/jwt-verify/)에 있습니다.

```seq
title: GitHub 토큰이 AWS 자격 증명이 되기까지
actors: [워크플로 작업, GitHub OIDC, AWS STS]
msgs:
  - { from: 워크플로 작업, to: GitHub OIDC, t: 토큰 요청, d: "aud=sts.amazonaws.com" }
  - { from: GitHub OIDC, to: 워크플로 작업, t: ID 토큰, d: "iss, aud, sub", tone: blue }
  - { from: 워크플로 작업, to: AWS STS, t: AssumeRoleWithWebIdentity, d: 역할 ARN과 토큰 }
  - { note: 서명 확인 후 Condition과 비교, at: AWS STS }
  - { from: AWS STS, to: 워크플로 작업, t: 임시 자격 증명, d: 액션 기본값 1시간, tone: green }
```

STS가 `Condition`과 견주는 세 클레임은 가려내는 범위가 다릅니다.

| 클레임 | 이 글의 예 | 이 값으로 가려내는 범위 |
| --- | --- | --- |
| `iss` | `https://token.actions.githubusercontent.com` | GitHub.com의 모든 워크플로 |
| `aud` | `sts.amazonaws.com` | 공식 액션을 쓰는 모든 워크플로 |
| `sub` | `repo:octo-org/web:ref:refs/heads/main` | 이 저장소의 `main`에서 돈 작업 |

## sub에는 저장소와 실행 위치가 들어 있습니다

[GitHub 문서](https://docs.github.com/en/actions/reference/security/oidc)에 따르면 작업이 environment를 지정하면 `sub`는 `repo:octo-org/web:environment:production`입니다. 이때는 브랜치 이름이 들어가지 않습니다. 그래서 environment의 배포 브랜치 규칙을 `main`으로 묶어 둡니다([배포 환경 설정](/posts/github-actions/)). environment가 없으면 `pull_request` 이벤트는 `repo:octo-org/web:pull_request`, 브랜치 push는 `ref:refs/heads/브랜치` 형식입니다.

`sub`를 `main`이나 environment로 좁히면 PR 시험과 다른 브랜치의 작업은 역할을 맡지 못합니다. PR 시험에도 AWS가 필요하면 권한이 작은 역할을 따로 두고 `pull_request` 값을 적습니다.

`StringLike`로 `repo:octo-org/*`를 적으면 이 조직의 모든 저장소를 믿는다는 뜻입니다. 저장소를 만들 수 있는 구성원은 새 저장소에서 이 역할을 맡을 수 있습니다.

[2026년 7월 15일](https://github.blog/changelog/2026-04-23-immutable-subject-claims-for-github-actions-oidc-tokens/) 뒤에 만들었거나 이름을 바꾸거나 다른 소유자에게 옮긴 저장소, 새 형식을 직접 켠 저장소는 `sub`가 `repo:octo-org@123456/web@456789:...`처럼 바뀝니다. 남이 같은 이름의 조직을 다시 만들어도 숫자 ID는 다르기 때문입니다. 이름만 적은 조건은 이 값과 맞지 않아 역할을 맡지 못합니다. 내 저장소가 어느 형식인지는 다음 기록에서 보입니다.

## 누가 역할을 맡았는지 CloudTrail에서 찾습니다

CloudTrail은 AWS API 호출을 기록합니다. STS가 역할을 내줄 때마다 `AssumeRoleWithWebIdentity` 이벤트가 남고, `userIdentity.userName`에 토큰의 `sub`가 들어갑니다. [`lookup-events`](https://docs.aws.amazon.com/cli/latest/reference/cloudtrail/lookup-events.html)는 리전마다 최근 90일만 찾습니다. 워크플로의 `aws-region`과 같은 리전을 지정합니다.

CloudTrail 조회 권한이 있는 내 PC에서 실행합니다. 출력은 AWS 문서의 이벤트 예시에 나온 시각에 이 글의 `sub`를 넣은 것입니다.

```console
$ aws cloudtrail lookup-events --region us-east-2 --output json \
    --lookup-attributes AttributeKey=EventName,AttributeValue=AssumeRoleWithWebIdentity |
  jq -r '.Events[].CloudTrailEvent | fromjson
    | select((.requestParameters.roleArn // "") | endswith(":role/deploy-prod"))
    | [.eventTime, .userIdentity.userName] | @tsv'
2024-07-09T15:41:37Z	repo:octo-org/web:ref:refs/heads/main
```

`repo:` 뒤가 내 조직이 아닌 줄이 있다면 남이 역할을 맡은 것입니다. 그 세션이 호출한 API를 같은 기록에서 이어서 찾습니다. GitHub에서 지운 옛 액세스 키가 IAM에 살아 있다면 [그 키부터 무효로 합니다](/posts/secret-leak-response/).

## 조건을 좁히고 되돌릴 길을 남깁니다

[지금 IAM은](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_providers_oidc_secure-by-default.html) GitHub 발급자를 믿는 정책을 만들거나 고칠 때 `sub` 조건이 없거나 값이 와일드카드뿐이면 `MalformedPolicyDocument` 오류로 거부합니다. 2026년 5월부터는 `sub` 대신 `job_workflow_ref` 조건을 적어도 됩니다. [IAM 사용 설명서의 변경 기록](https://docs.aws.amazon.com/IAM/latest/UserGuide/document-history.html)에는 이 제한이 2025년 6월 6일 항목으로 올라 있습니다. 전부터 있던 정책은 다시 검사하지 않습니다.

옛 정책에 `sub` 조건이 없다면 그 정책을 다시 넣는 것도 거부되므로 옛 정책으로 되돌릴 수 없습니다. 역할이 여러 개라면 하나에 먼저 적용합니다. 내 PC의 빈 작업 폴더에 지금 정책을 비교용으로 `old-trust.json`에 남기고, CloudTrail에서 본 내 배포의 `sub`로 새 정책을 만듭니다.

```bash
work=$(mktemp -d) && cd "$work" &&
aws iam get-role --role-name deploy-prod \
  --query Role.AssumeRolePolicyDocument --output json > old-trust.json &&
cat > new-trust.json <<'EOF'
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": {"Federated":
      "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com"},
    "Action": "sts:AssumeRoleWithWebIdentity",
    "Condition": {"StringEquals": {
      "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
      "token.actions.githubusercontent.com:sub": "repo:octo-org/web:ref:refs/heads/main"
    }}
  }]
}
EOF
```

같은 폴더에서 정책을 바꾸고 조건을 다시 읽습니다. `update-assume-role-policy`는 성공하면 아무것도 출력하지 않습니다. 아래는 앞의 출력 형식에 새 조건을 넣은 것입니다.

```console
$ aws iam update-assume-role-policy --role-name deploy-prod \
    --policy-document file://new-trust.json
$ aws iam get-role --role-name deploy-prod \
    --query 'Role.AssumeRolePolicyDocument.Statement[0].Condition'
{
    "StringEquals": {
        "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
        "token.actions.githubusercontent.com:sub": "repo:octo-org/web:ref:refs/heads/main"
    }
}
```

다른 브랜치에서는 막히는지 봅니다. 내 PC의 저장소 클론에서 시험 브랜치 `oidc-test`를 만들고 `.github/workflows/oidc-test.yml`을 커밋해 push합니다.

```yaml
on:
  push:
    branches: [oidc-test]
permissions:
  id-token: write
jobs:
  whoami:
    runs-on: ubuntu-latest
    steps:
    # v6.3.3
    - uses: aws-actions/configure-aws-credentials@789683517d297d8e6dae7a179e3ab5483a61a739
      with:
        role-to-assume: arn:aws:iam::123456789012:role/deploy-prod
        aws-region: us-east-2
    - run: aws sts get-caller-identity --query Arn --output text
```

이 작업의 `sub`는 `ref:refs/heads/oidc-test`로 끝나 조건과 다릅니다. Actions 화면의 첫 단계에 아래 오류가 나와야 합니다. 액션 v6.3.3 [소스](https://github.com/aws-actions/configure-aws-credentials/blob/v6.3.3/src/assumeRole.ts#L22)의 문구와 README에 적힌 STS 오류를 이었습니다.

```text
Could not assume role with OIDC: Not authorized to perform sts:AssumeRoleWithWebIdentity
```

`main`의 다음 배포에서는 마지막 단계에 `arn:aws:sts::123456789012:assumed-role/deploy-prod/GitHubActions`가 나와야 합니다. 끝의 `GitHubActions`는 액션의 기본 세션 이름입니다. 배포가 막히면 같은 폴더에서 조건을 이 저장소 전체로 잠시 넓힙니다. AWS 문서의 GitHub 예시에 있는 조건이라 앞의 검사에 걸리지 않습니다. 저장소가 새 형식이면 값을 `repo:octo-org@123456/web@456789:*`처럼 적습니다.

```bash
jq --arg k token.actions.githubusercontent.com:sub \
  '.Statement[0].Condition |= (.StringLike = {($k): "repo:octo-org/web:*"}
    | del(.StringEquals[$k]))' new-trust.json > wide-trust.json &&
aws iam update-assume-role-policy --role-name deploy-prod \
  --policy-document file://wide-trust.json
```

넓힌 뒤 성공한 배포의 `sub`를 CloudTrail에서 확인합니다. `new-trust.json`의 `sub`를 그 값으로 고치고(값이 여러 개면 목록으로 적습니다) 처음의 `update-assume-role-policy` 명령으로 다시 좁힙니다. 시험이 끝나면 클론에서 `git push origin --delete oidc-test`로 시험 브랜치를 지우고, `cd / && rm -r -- "$work"`로 작업 폴더를 지웁니다.
