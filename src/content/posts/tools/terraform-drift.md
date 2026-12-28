---
title: "콘솔에서 연 보안 그룹 규칙, Terraform은 언제 알아챌까"
description: "Terraform 밖에서 바뀐 설정을 매일 refresh-only 계획으로 찾고, PR의 plan JSON을 conftest 정책으로 검사하는 방법을 정리합니다."
category: tools
level: 2
date: 2026-12-28
checked: 2026-12-28
tldr:
  - "기본 terraform plan은 Terraform 밖에서 바뀐 값을 코드대로 되돌리는 계획을 세웁니다. 다른 변경과 섞이면 되돌리는 줄을 놓치기 쉽습니다."
  - "terraform plan -refresh-only -detailed-exitcode는 실제 자원과 상태의 차이만 보고, 차이가 없으면 0, 오류면 1, 차이가 있으면 2로 끝납니다. CI에서 매일 돌리면 2가 나온 날 알 수 있습니다. 상태에 없는 자원은 비교하지 않습니다."
  - "바뀐 값을 남기려면 코드에 넣고 apply -refresh-only로 상태만 고칩니다. 지우려면 평소처럼 apply합니다. PR에서는 plan JSON을 conftest로 검사해 삭제나 0.0.0.0/0 규칙을 막습니다."
tags: [Terraform, drift, refresh-only, detailed-exitcode, conftest, OPA]
needs: [terraform-state, terraform-replace]
next: [kustomize-vs-helm, ci-oidc-trust]
sources:
  - { t: "Terraform 1.17, plan 명령(-refresh-only, -detailed-exitcode)", u: "https://developer.hashicorp.com/terraform/cli/v1.17.x/commands/plan" }
  - { t: "Terraform 튜토리얼, refresh-only로 상태 맞추기", u: "https://developer.hashicorp.com/terraform/tutorials/state/refresh" }
  - { t: "Terraform 1.17, JSON 출력 형식", u: "https://developer.hashicorp.com/terraform/internals/v1.17.x/json-format" }
  - { t: "Terraform v1.17.3 소스, refresh-only 계획을 적용할 수 있다고 보는 조건", u: "https://github.com/hashicorp/terraform/blob/v1.17.3/internal/terraform/context_plan.go#L962-L974" }
  - { t: "Conftest 문서", u: "https://www.conftest.dev/" }
---

장애가 난 날 누군가 클라우드 콘솔에서 보안 그룹에 규칙 하나를 열었습니다. 몇 주 뒤 다른 변경을 적용하면서 `terraform plan`을 봤지만, 수십 줄 사이에 그 규칙을 지우는 줄이 섞여 있었습니다. 아무도 못 보고 적용해 같은 장애가 다시 났습니다. 이 글을 읽으면 콘솔에서 바뀐 설정을 그날 알아채는 점검과, 위험한 plan을 PR에서 막는 검사를 만들 수 있습니다.

## 평소 plan은 바뀐 값을 되돌리려 합니다

Terraform은 상태 파일에 적힌 자원 ID로 실제 자원을 조회해 코드와 견줍니다. Terraform 밖에서 설정이 달라진 것을 드리프트(drift)라고 합니다. 원리는 [상태 파일 글](/posts/terraform-state/)에서 다뤘습니다.

시험용 AWS 계정에서 재현해 봅니다. Terraform 1.17.3, AWS 공급자 6.75.0, AWS CLI v2를 씁니다. AWS CLI에 시험 계정과 리전이 설정돼 있다고 봅니다. 내 PC의 셸에서 빈 작업 폴더를 만들고, 예시 VPC ID를 시험용 VPC ID로 바꿉니다.

```bash
work=$(mktemp -d) && cd "$work" &&
export TF_VAR_vpc_id=vpc-1234567890abcdef0
```

이 폴더에 아래 내용을 `main.tf`로 저장합니다. 443번 포트를 문서용 대역에만 여는 보안 그룹입니다. 규칙은 `aws_security_group` 안의 인라인 `ingress` 블록으로 적습니다. [AWS 공급자 문서](https://github.com/hashicorp/terraform-provider-aws/blob/v6.75.0/website/docs/r/security_group.html.markdown)는 인라인 규칙 대신 `aws_vpc_security_group_ingress_rule` 자원을 권하고, 둘을 한 보안 그룹에 섞으면 규칙이 충돌하거나 서로 덮어써진다고 경고합니다. 이 글은 인라인 규칙만 씁니다.

```hcl
terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "6.75.0"
    }
  }
}

variable "vpc_id" {
  type = string
}

resource "aws_security_group" "web" {
  name   = "drift-demo"
  vpc_id = var.vpc_id

  ingress {
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["198.51.100.0/24"]
  }
}

output "sg_id" {
  value = aws_security_group.web.id
}
```

같은 폴더에서 `terraform init`과 `terraform apply`를 실행하고, 보안 그룹 하나만 만든다고 나오면 `yes`를 입력합니다. 이어서 콘솔에서 규칙을 연 상황을 AWS CLI로 만듭니다. 22번 포트를 `203.0.113.0/24`에 엽니다. [AWS CLI 문서](https://docs.aws.amazon.com/cli/latest/reference/ec2/authorize-security-group-ingress.html)의 예 1에 나온 응답에서 CIDR만 고른 출력입니다.

```console
$ aws ec2 authorize-security-group-ingress --group-id "$(terraform output -raw sg_id)" \
    --protocol tcp --port 22 --cidr 203.0.113.0/24 \
    --query 'SecurityGroupRules[0].CidrIpv4' --output text
203.0.113.0/24
```

같은 폴더에서 평소처럼 계획을 봅니다. 출력은 [Terraform v1.17.3 소스](https://github.com/hashicorp/terraform/blob/v1.17.3/internal/command/jsonformat/plan.go)의 문구를 따른 예시이고, 줄인 곳은 `...`로 적었습니다.

```console
$ terraform plan
...
Note: Objects have changed outside of Terraform
...
  # aws_security_group.web has changed
...
  # aws_security_group.web will be updated in-place
  ~ resource "aws_security_group" "web" {
...
Plan: 0 to add, 1 to change, 0 to destroy.
```

Terraform은 바뀐 것을 알아챘습니다. 위쪽 `has changed`가 콘솔에서 생긴 차이입니다. 아래쪽 `will be updated in-place`는 22번 규칙을 지워 코드대로 되돌리는 계획입니다. 요약 줄에는 `0 to destroy`만 보여 위험해 보이지 않습니다. 다른 변경 수십 개와 함께 나오면 이 줄을 놓치기 쉽습니다.

## refresh-only는 차이만 따로 보여 줍니다

`-refresh-only`는 Terraform 0.15.4부터 쓸 수 있는 계획 모드입니다. 실제 자원을 조회해 상태와 견주고, 상태만 고치는 계획을 세웁니다. 코드에서 바뀐 것은 보지 않습니다. `-detailed-exitcode`를 더하면 종료 코드가 달라집니다.

| 종료 코드 | 뜻 |
| --- | --- |
| `0` | 계획이 성공했고 바뀔 것이 없음 |
| `1` | 오류 |
| `2` | 계획이 성공했고 바뀔 것이 있음 |

같은 폴더에서 실행합니다. 출력은 소스의 문구를 따른 예시입니다.

```console
$ terraform plan -refresh-only -detailed-exitcode; echo $?
...
Note: Objects have changed outside of Terraform
...
  # aws_security_group.web has changed
  ~ resource "aws_security_group" "web" {
...
2
```

[Terraform 소스](https://github.com/hashicorp/terraform/blob/v1.17.3/internal/terraform/context_plan.go#L962-L974)는 refresh-only 계획에서 조회한 상태가 이전 상태와 다를 때 바뀔 것이 있다고 봅니다. 그래서 2는 대개 Terraform 밖에서 무언가 바뀌었다는 뜻입니다. 같은 조건 때문에 코드에서 `output` 값만 바꿔도 2가 나옵니다. 평소 plan은 코드만 고친 경우에도 2를 내므로, 종료 코드만으로는 드리프트인지 알 수 없습니다.

```compare
title: 같은 종료 코드 2, 다른 뜻
panels:
  - t: terraform plan
    tone: orange
    steps:
      - 견주는 것 | 코드와 실제 자원
      - 세우는 계획 | 실제 자원을 코드대로
    note: 코드를 고쳐도, 밖에서 바뀌어도 2입니다.
  - t: plan -refresh-only
    tone: blue
    steps:
      - 견주는 것 | 상태와 실제 자원
      - 세우는 계획 | 상태만 실제대로
    note: 상태에 있는 자원이 밖에서 바뀌면 2입니다.
```

## CI에서 매일 돌립니다

GitHub Actions라면 저장소에 `.github/workflows/terraform-drift.yml`을 두고 예약 작업으로 실행합니다. [GitHub 문서](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)에 따르면 예약 시각은 기본이 UTC이고, 기본 브랜치에서만 돌며, 바쁠 때는 늦어지거나 빠질 수 있습니다. 매시 정각이 가장 붐비므로 아래 `17 0 * * *`처럼 정각을 피합니다. 매일 00:17 UTC입니다.

```yaml
name: terraform-drift
on:
  schedule:
    - cron: "17 0 * * *"
  workflow_dispatch:
permissions:
  contents: read
  id-token: write
jobs:
  drift:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: hashicorp/setup-terraform@v4
        with:
          terraform_version: 1.17.3
          terraform_wrapper: false
      # 여기서 클라우드 자격 증명을 받습니다
      - run: terraform init -input=false
      - run: |
          code=0
          terraform plan -refresh-only -detailed-exitcode -input=false || code=$?
          if [ "$code" -eq 2 ]; then echo "::error::Terraform 밖에서 바뀐 자원이 있습니다"; fi
          exit "$code"
```

`code=$?`로 종료 코드를 받아 두므로 작업이 중간에 멈추지 않습니다. 2와 1이면 작업이 실패해 알림이 갑니다. 자격 증명은 비밀 키를 저장하지 않고 [OIDC로 받는 방법](/posts/ci-oidc-trust/)을 씁니다.

> [!WARNING]
> refresh-only는 상태에 있는 자원만 조회합니다. 콘솔에서 새로 만든 보안 그룹처럼 상태에 없는 자원은 이 점검에 나오지 않습니다.

## 남길지 되돌릴지부터 정합니다

22번 규칙이 더는 필요 없다면 평소처럼 `terraform apply`로 계획을 적용해 지웁니다. 계속 필요하다면 코드에 넣습니다. 이번에는 남기는 쪽을 따라 해 봅니다. 작업 폴더의 `main.tf`에서 443번 `ingress` 블록 아래에 콘솔에서 연 규칙과 같은 블록을 더합니다.

```hcl
  ingress {
    from_port   = 22
    to_port     = 22
    protocol    = "tcp"
    cidr_blocks = ["203.0.113.0/24"]
  }
```

코드만 고치면 상태에는 아직 옛 값이 있어 매일 점검이 계속 2를 냅니다. 그래서 같은 폴더에서 `apply -refresh-only`로 상태만 고칩니다. [refresh-only 튜토리얼](https://developer.hashicorp.com/terraform/tutorials/state/refresh)대로 이 적용은 실제 자원을 바꾸지 않습니다. 계획에 보안 그룹 하나만 나오면 `yes`를 입력합니다. 출력은 소스의 문구를 따른 예시입니다.

```console
$ terraform apply -refresh-only
...
Apply complete! Resources: 0 added, 0 changed, 0 destroyed.
$ terraform plan -refresh-only -detailed-exitcode; echo $?
...
No changes. Your infrastructure still matches the configuration.
...
0
$ terraform plan -detailed-exitcode; echo $?
...
No changes. Your infrastructure matches the configuration.
...
0
```

코드의 블록이 실제 규칙과 같으면 두 계획이 모두 0입니다. 상태와 실제 자원, 코드가 같아졌습니다. 0이 아니면 계획에 나온 차이(설명 같은 값)를 코드에 넣습니다. 코드를 고치지 않고 `apply -refresh-only`만 하면 상태에는 22번 규칙이 남지만, 다음 평소 plan이 또 그 규칙을 지우려 합니다.

## PR의 plan을 정책으로 검사합니다

사람이 긴 plan을 끝까지 읽지 못할 때를 대비해, PR마다 검사 작업이 계획을 먼저 읽게 합니다. Conftest는 Rego로 쓴 정책으로 JSON이나 YAML을 검사하는 도구입니다. 같은 작업 폴더에 정책 파일을 `policy/plan.rego`로 저장합니다. 지우는 계획을 찾는 법은 [교체 글](/posts/terraform-replace/)에서 다뤘습니다.

```text
package main

deny contains msg if {
  some rc in input.resource_changes
  "delete" in rc.change.actions
  msg := sprintf("%s: 지우는 계획이 있습니다", [rc.address])
}

deny contains msg if {
  some rc in input.resource_changes
  rc.type == "aws_security_group"
  some rule in rc.change.after.ingress
  "0.0.0.0/0" in rule.cidr_blocks
  msg := sprintf("%s: 0.0.0.0/0에 여는 규칙이 있습니다", [rc.address])
}
```

`resource_changes`는 [JSON 출력 형식](https://developer.hashicorp.com/terraform/internals/v1.17.x/json-format)에서 자원별 계획을 담는 목록입니다. 교체도 `actions`에 `delete`가 들어 있어 첫 규칙에 걸립니다. IPv6의 `::/0`은 `ipv6_cidr_blocks`에 들어가므로 쓰고 있다면 같은 규칙을 하나 더 둡니다.

시험으로 `main.tf`의 443번 규칙을 `0.0.0.0/0`으로 바꾸고 같은 폴더에서 검사합니다. Conftest는 v0.71.1을 씁니다. Terraform 출력은 소스의 문구를, `conftest` 출력은 [Conftest 소스](https://github.com/open-policy-agent/conftest/blob/v0.71.1/output/standard.go#L80-L82)의 형식과 위 정책의 규칙 수를 따른 예시입니다.

```console
$ terraform plan -out=tfplan -input=false
...
Saved the plan to: tfplan
...
$ terraform show -json tfplan > plan.json
$ conftest test plan.json; echo $?
FAIL - plan.json - main - aws_security_group.web: 0.0.0.0/0에 여는 규칙이 있습니다

2 tests, 1 passed, 0 warnings, 1 failure, 0 exceptions
1
```

규칙 두 개 중 하나가 걸렸고, 실패가 있으면 Conftest는 1로 끝나 PR 검사가 실패합니다. 정책이 정상 변경까지 막으면 정책 파일을 고친 커밋만 되돌립니다. 그러면 이전 규칙으로 돌아갑니다.

`main.tf`의 `0.0.0.0/0`을 `198.51.100.0/24`로 되돌린 뒤 같은 폴더에서 `terraform destroy`를 실행합니다. 보안 그룹 하나만 지운다고 나오면 `yes`를 입력합니다. `Destroy complete! Resources: 1 destroyed.`가 나오면 `cd / && rm -r -- "$work"`로 작업 폴더도 지웁니다.
