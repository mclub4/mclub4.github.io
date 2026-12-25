---
title: "terraform.tfstate를 지우면 벌어지는 일"
description: "서버는 그대로인데 Terraform이 새로 만들겠다고 할 때, 상태 파일에서 무엇을 찾아야 할까요?"
category: tools
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "Terraform은 코드에 쓴 자원 주소와 실제 서버의 ID를 상태에 짝지어 둡니다."
  - "로컬에만 둔 상태 파일을 지워도 서버는 남지만, 같은 코드로 계획을 세우면 서버를 새로 만들겠다고 합니다."
  - "적용을 멈추고 원래 상태를 저장한 경로와 워크스페이스부터 확인합니다."
tags: [Terraform, tfstate, 상태 파일, drift, import, S3]
needs: [ansible-idempotent]
next: [terraform-replace, argo-cd-gitops, vault-dynamic-secrets, backup-restore]
sources:
  - { t: "Terraform이 상태에 기록하는 정보", u: "https://developer.hashicorp.com/terraform/language/v1.17.x/state" }
  - { t: "워크스페이스별 상태 관리", u: "https://developer.hashicorp.com/terraform/language/v1.17.x/state/workspaces" }
  - { t: "terraform_data의 입력값과 출력값", u: "https://developer.hashicorp.com/terraform/language/v1.17.x/resources/terraform-data" }
  - { t: "terraform state show로 자원 확인하기", u: "https://developer.hashicorp.com/terraform/cli/v1.17.x/commands/state/show" }
  - { t: "S3에 상태 저장하기", u: "https://developer.hashicorp.com/terraform/language/v1.17.x/backend/s3" }
---

새 노트북에 주문 서버를 만들 때 쓴 코드를 내려받았습니다. 코드를 받은 폴더에서 `terraform plan`으로 바뀔 게 있는지 봤습니다. 서버를 전부 새로 만들겠다고 합니다. 지금도 그 서버에서 주문을 잘 받고 있는데 말입니다.

## 상태 파일만 빼고 옮겨 봅니다

Terraform은 어떤 자원을 관리하는지 상태 파일에 기록합니다. 내장 자원인 `terraform_data`는 여기에 입력값을 저장합니다. 실제 서버는 만들지 않습니다. 이 실험에서는 상태 파일이 없을 때 계획이 어떻게 달라지는지 봅니다.

여기서는 Terraform 1.17.3을 기본 설정으로 사용합니다. 내 PC의 셸에서 빈 실험 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work"
```

이 폴더에 아래 내용을 `main.tf`로 저장합니다.

```hcl
resource "terraform_data" "demo" {
  input = "hello"
}
```

내 PC의 실험 폴더에서 초기화하고 코드를 적용합니다. `apply`의 실행 계획을 확인합니다. `terraform_data.demo` 하나만 만든다고 나오면 `yes`를 입력합니다. 아래 출력 예시는 Terraform 소스와 [시험 코드](https://raw.githubusercontent.com/hashicorp/terraform/v1.17.3/internal/command/jsonformat/plan_test.go)에 나온 형식을 따랐습니다.

```console
$ terraform init
...
Terraform has been successfully initialized!
...
$ terraform apply
...
Apply complete! Resources: 1 added, 0 changed, 0 destroyed.
$ terraform plan
...
No changes. Your infrastructure matches the configuration.
...
```

`No changes`는 더 바꿀 게 없다는 뜻입니다. 기본 설정에서는 현재 폴더의 `terraform.tfstate`에 상태가 남습니다.

내 PC의 같은 폴더에서 `state show`로 저장된 값을 봅니다. 공식 문서의 출력 형식을 따른 예시입니다.

```console
$ terraform state show terraform_data.demo
# terraform_data.demo:
resource "terraform_data" "demo" {
    id     = "bd47782e-4c78-7eb1-5abc-6ced8a5736ad"
    input  = "hello"
    output = "hello"
}
```

`terraform_data.demo`처럼 코드에서 자원을 가리키는 이름을 **자원 주소**라고 합니다. 입력값(`input`)이 `hello`인지 보고, 나중에 쓸 자원 ID(`id`)를 적어 둡니다.

내 PC에서 처음의 `mktemp`와 `cd` 두 줄을 다시 실행해 두 번째 폴더로 들어갑니다. 이곳에도 같은 `main.tf`를 저장하되 상태 파일은 옮기지 않습니다.

내 PC의 새 폴더에서 다시 계획을 봅니다. Terraform 소스와 시험 코드의 형식을 따른 예시입니다.

```console
$ terraform init
...
Terraform has been successfully initialized!
...
$ terraform plan
...
  # terraform_data.demo will be created
  + resource "terraform_data" "demo" {
      + id     = (known after apply)
      + input  = "hello"
      + output = (known after apply)
    }
...
Plan: 1 to add, 0 to change, 0 to destroy.
...
```

이번에는 **1 to add**입니다. `known after apply`는 적용하고 나서야 새 ID를 알 수 있다는 뜻입니다.

## 서버 이름으로 찾으면 안 될까

운영 서버와 시험 서버에 똑같이 `web`이라는 이름표를 붙였다고 해 봅니다. 이름만으로는 어느 쪽이 운영 서버인지 알 수 없습니다.

Terraform은 서버를 만들 때 클라우드가 돌려준 ID를 자원 주소와 함께 기록합니다.

| 코드에 쓴 자원 주소 | 실제 서버 ID |
| --- | --- |
| `aws_instance.web` | `i-0123456789abcdef0` |
| `aws_instance.test` | `i-0fedcba9876543210` |

기본 설정에서 `plan`은 주소에 맞는 ID로 클라우드에 현재 설정을 물어봅니다. 그 결과를 코드와 견줘 바꿀 곳을 보여 줍니다.

가령 코드에 `Env = "prod"`라는 태그를 달았는데 누군가 관리 화면에서 지웠습니다. 이렇게 Terraform 밖에서 설정이 달라진 걸 드리프트(drift)라고 합니다.

```compare
title: 운영 서버에서 코드로 관리하는 Env 태그만 사라졌을 때
panels:
  - t: 상태가 남아 있을 때
    tone: blue
    steps:
      - 주소로 ID 찾기 | aws_instance.web → ID 있음
      - 서버 조회 | Env 태그 없음
      - 코드와 비교 | Env = "prod"
    note: 기존 서버에 태그만 다시 붙일 계획입니다.
  - t: 상태를 잃었을 때
    tone: orange
    steps:
      - 주소로 ID 찾기 | aws_instance.web → 기록 없음
      - 서버 조회 | 조회할 ID가 없음
      - 코드 확인 | Env = "prod"
    note: 태그를 붙인 서버를 새로 만들 계획입니다.
```

로컬 상태 파일을 지워도 클라우드에는 삭제 요청이 가지 않습니다. 예전 노트북에만 상태 파일을 두고 새 노트북에서 그대로 적용하면 서버가 한 대 더 생길 수 있습니다.

## 전부 새로 만든다고 나오면 어디부터 볼까

우선 `apply`는 보류합니다. 상태를 저장하는 곳을 백엔드(backend)라고 합니다. 같은 백엔드에서도 **워크스페이스**마다 상태가 따로 있습니다.

내 PC의 두 번째 실험 폴더에서 워크스페이스와 자원 목록을 확인합니다. `terraform workspace show`를 실행하면 공식 문서에 나온 기본값인 `default`가 표시됩니다. `terraform state list`를 실행하면 [소스에 나온 오류 메시지](https://github.com/hashicorp/terraform/blob/v1.17.3/internal/command/state_list.go#L134-L138)가 보입니다.

```console
$ terraform workspace show
default
$ terraform state list
No state file was found!
...
```

파일이나 주소가 없다면 원래 워크스페이스를 선택했는지 봅니다. 로컬에 뒀다면 예전 노트북의 작업 폴더에서 원본과 백업(`terraform.tfstate.backup`)을 찾습니다.

AWS의 저장 서비스인 S3를 쓴다면 버킷과 경로를 대조합니다. `default`에서는 `key`가 곧 경로입니다. 다른 워크스페이스에서는 앞에 접두사(`workspace_key_prefix`)와 이름이 붙습니다. 예를 들어 `key`가 `web.tfstate`이고 접두사가 기본값이라고 해 봅니다. `prod`의 경로는 `env:/prod/web.tfstate`입니다.

원래 상태를 찾으면 내 PC의 해당 폴더에서 `terraform state list`와 `terraform plan`을 다시 확인합니다. 원본도 백업도 없으면 자원별 문서에서 등록 가능 여부와 필요한 ID를 확인합니다.

Terraform 1.5부터는 `import` 블록으로 등록 계획을 미리 볼 수 있습니다. 두 번째 폴더의 `main.tf` 끝에 아래 내용을 붙이고 ID를 앞서 적은 값으로 바꿉니다.

```hcl
import {
  to = terraform_data.demo
  id = "bd47782e-4c78-7eb1-5abc-6ced8a5736ad"
}
```

내 PC의 두 번째 폴더에서 계획을 봅니다. Terraform 시험 코드의 형식을 따른 예시입니다.

```console
$ terraform plan
...
  ~ resource "terraform_data" "demo" {
        id     = "bd47782e-4c78-7eb1-5abc-6ced8a5736ad"
      + input  = "hello"
      + output = (known after apply)
    }
...
Plan: 1 to import, 0 to add, 1 to change, 0 to destroy.
...
```

`0 to add` 옆에 `1 to change`가 있습니다. [`terraform_data`를 등록할 때](https://github.com/hashicorp/terraform/blob/v1.17.3/internal/builtin/providers/terraform/resource_data.go#L359-L378)는 ID만으로 예전 입력값을 읽어 올 수 없습니다. 그래서 Terraform은 입력값을 코드에 적힌 `hello`로 다시 설정하려고 합니다.

실제 서버를 등록할 때도 코드와 설정이 다르면 변경이나 교체가 계획에 포함될 수 있습니다. 뜻하지 않은 변경이나 삭제가 있으면 적용을 멈춥니다.

내 PC의 두 번째 실험 폴더에서 `apply`로 등록합니다. 위 계획과 같을 때만 `yes`를 입력합니다. Terraform 소스와 시험 코드의 형식을 따른 예시입니다.

```console
$ terraform apply
...
Apply complete! Resources: 1 imported, 0 added, 1 changed, 0 destroyed.
$ terraform state list
terraform_data.demo
$ terraform plan
...
No changes. Your infrastructure matches the configuration.
...
```

목록에 주소가 돌아왔고 더 바꿀 것도 없습니다.

## 코드에서 이름만 바꿨다면

코드에서만 이름을 바꾸면 상태에는 옛 주소만 남습니다. 그래서 하나를 만들고 하나를 지우겠다는 계획이 나옵니다.

두 번째 폴더의 `main.tf`를 아래처럼 고칩니다. `import`를 빼고 `demo`를 `greeting`으로 바꿉니다. Terraform 1.1부터는 `moved`로 두 주소를 연결할 수 있습니다.

```hcl
resource "terraform_data" "greeting" {
  input = "hello"
}

moved {
  from = terraform_data.demo
  to   = terraform_data.greeting
}
```

내 PC의 두 번째 폴더에서 계획을 봅니다. `apply`에서도 주소만 옮긴다고 나오면 `yes`를 입력하고 새 주소의 ID를 확인합니다. [공식 문서](https://developer.hashicorp.com/terraform/tutorials/state/move-config)의 출력 형식을 따른 예시입니다.

```console
$ terraform plan
...
  # terraform_data.demo has moved to terraform_data.greeting
...
Plan: 0 to add, 0 to change, 0 to destroy.
...
$ terraform apply
...
Apply complete! Resources: 0 added, 0 changed, 0 destroyed.
$ terraform state show terraform_data.greeting
# terraform_data.greeting:
resource "terraform_data" "greeting" {
    id     = "bd47782e-4c78-7eb1-5abc-6ced8a5736ad"
    input  = "hello"
    output = "hello"
}
```

새 주소의 ID가 처음에 적어 둔 값과 같습니다.

## 노트북 두 대가 같은 상태를 쓰려면

두 노트북이 같은 S3 버킷의 같은 경로를 쓰면 상태를 공유할 수 있습니다. 잘못 덮어쓴 파일을 복구할 수 있도록 버킷의 버전 관리도 켜 둡니다.

잠금 없이 두 사람이 같은 상태를 읽고 각자 서버를 추가하면 한쪽이 저장한 ID가 사라질 수 있습니다.

```seq
title: 두 노트북 모두 같은 상태에 S3 잠금 파일을 쓸 때
actors: [노트북 A, S3, 노트북 B]
msgs:
  - { from: 노트북 A, to: S3, t: 잠금 파일 생성, tone: blue }
  - { from: 노트북 B, to: S3, t: 같은 잠금 파일 생성 시도 }
  - { from: S3, to: 노트북 B, t: 이미 잠겨 있음, tone: red }
  - { from: 노트북 A, to: S3, t: 새 상태 저장 }
  - { from: 노트북 A, to: S3, t: 잠금 파일 삭제 }
  - { note: 다시 실행, at: 노트북 B }
  - { from: 노트북 B, to: S3, t: 잠금 파일 생성, tone: green }
  - { from: 노트북 B, to: S3, t: 상태 읽기 요청 }
  - { from: S3, to: 노트북 B, t: A가 저장한 상태, dash: true }
```

두 노트북 모두 S3 백엔드에 `use_lockfile = true`를 설정해야 이렇게 잠금 파일을 씁니다. 기본값은 `false`입니다. [Terraform 1.10](https://github.com/hashicorp/terraform/releases/tag/v1.10.0)에 도입됐고 [1.11에서 정식 기능](https://github.com/hashicorp/terraform/releases/tag/v1.11.0)이 됐습니다.

상태 파일 경로에 `.tflock`을 붙이면 잠금 파일 경로입니다. 이 파일에도 읽기(`s3:GetObject`)와 쓰기(`s3:PutObject`) 권한이 필요합니다. 잠금을 풀려면 삭제(`s3:DeleteObject`) 권한도 필요합니다.

> [!WARNING]
> 상태 파일은 Git에 올리지 마세요. `sensitive = true`로 계획에서 비밀번호를 가려도 로컬 파일이든 S3든 상태에는 평문으로 남을 수 있습니다. 원격 상태를 읽을 권한도 필요한 사람과 작업에만 줍니다.
