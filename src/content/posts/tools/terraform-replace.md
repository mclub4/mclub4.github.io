---
title: "terraform plan에 왜 -/+ 교체가 뜰까"
description: "속성 하나만 고쳤는데 Terraform이 자원을 지우고 다시 만들겠다고 할 때, 원인 속성을 찾고 순서를 바꾸거나 계획을 막는 방법을 봅니다."
category: tools
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "공급자가 그 자리에서 바꿀 수 없다고 알린 속성이 바뀌면 plan은 자원을 지우고 다시 만드는 -/+ 교체를 계획합니다. 원인 속성 옆에는 # forces replacement가 붙습니다."
  - "기본 순서는 지운 뒤 만들기이고 create_before_destroy를 켜면 새 자원을 먼저 만듭니다. prevent_destroy는 자원을 지우는 계획을 오류로 거부하지만, resource 블록을 코드에서 지우면 막지 못합니다."
  - "DB나 디스크를 다룰 때는 plan을 파일로 저장하고 actions에 delete가 든 자원부터 찾습니다. 문제가 없을 때 그 파일로 적용합니다."
tags: [Terraform, plan, forces replacement, create_before_destroy, prevent_destroy, lifecycle]
needs: [terraform-state]
next: [argo-cd-gitops, server-side-apply, terraform-drift]
sources:
  - { t: "Terraform 1.17: lifecycle 메타 인자", u: "https://developer.hashicorp.com/terraform/language/v1.17.x/meta-arguments/lifecycle" }
  - { t: "Terraform 1.17: terraform_data 자원", u: "https://developer.hashicorp.com/terraform/language/v1.17.x/resources/terraform-data" }
  - { t: "Terraform 1.17: 계획의 JSON 형식", u: "https://developer.hashicorp.com/terraform/internals/v1.17.x/json-format" }
  - { t: "Terraform v1.17.3 소스: 계획 출력의 기호와 문구", u: "https://github.com/hashicorp/terraform/blob/v1.17.3/internal/command/jsonformat/plan.go" }
  - { t: "Terraform v1.17.3 소스: prevent_destroy 오류", u: "https://github.com/hashicorp/terraform/blob/v1.17.3/internal/terraform/node_resource_abstract_instance.go#L213-L227" }
---

DB 서버에 붙은 디스크 설정 하나를 고치고 `terraform plan`을 실행했습니다. 맨 아래에 `1 to add, 0 to change, 1 to destroy`가 찍힙니다. 값만 바꿀 줄 알았는데 지우고 새로 만들겠다는 계획입니다. 그대로 적용하면 디스크의 데이터도 함께 사라집니다.

## 값 하나를 바꾸면 -/+가 뜹니다

교체를 클라우드 없이 재현해 봅니다. Terraform에 들어 있는 `terraform_data` 자원은 값을 상태에만 저장하고 실제 서버는 만들지 않습니다. [상태 파일 글](/posts/terraform-state/)에서 쓴 자원입니다. 이 자원의 `triggers_replace`는 값이 바뀌면 자원을 교체하라는 인자입니다. 실제 공급자에서 그 자리에서 바꿀 수 없는 속성과 같은 역할을 합니다.

여기서는 Terraform 1.17.3과 jq 1.8.2를 씁니다. 내 PC의 셸에서 빈 실험 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work"
```

이 폴더에 아래 내용을 `main.tf`로 저장합니다.

```hcl
resource "terraform_data" "db" {
  input            = "v1"
  triggers_replace = "disk-a"
}
```

내 PC의 실험 폴더에서 초기화하고 적용합니다. `apply`가 `terraform_data.db` 하나만 만든다고 보여 주면 `yes`를 입력합니다. Terraform 1.17.3 소스의 출력 문구를 따른 예시입니다.

```console
$ terraform init
...
Terraform has been successfully initialized!
...
$ terraform apply
...
Apply complete! Resources: 1 added, 0 changed, 0 destroyed.
```

이제 `main.tf`의 `disk-a`를 `disk-b`로 고치고, 같은 폴더에서 계획을 봅니다. 출력은 Terraform 소스와 시험 코드의 형식을 따랐습니다. `id` 줄은 `...`로 줄였습니다.

```console
$ terraform plan
...
-/+ destroy and then create replacement

Terraform will perform the following actions:

  # terraform_data.db must be replaced
-/+ resource "terraform_data" "db" {
      ...
      ~ output           = "v1" -> (known after apply)
      ~ triggers_replace = "disk-a" -> "disk-b" # forces replacement
        # (1 unchanged attribute hidden)
    }

Plan: 1 to add, 0 to change, 1 to destroy.
```

기호 설명의 `-/+`는 먼저 지운 뒤 새로 만든다는 뜻입니다. `must be replaced`가 붙은 자원이 교체 대상이고, `# forces replacement`가 붙은 줄이 그 원인입니다. 줄인 `id`와 `output`은 새 자원이 생기므로 적용한 뒤에야 값을 압니다.

마지막 줄에서 교체 한 건은 추가 1개와 삭제 1개로 셉니다. 그래서 `0 to change`만 보고 안심하면 안 됩니다.

## 교체할지는 공급자가 정합니다

공급자(provider)는 AWS나 Azure 같은 서비스의 API를 Terraform에 연결하는 플러그인입니다. Terraform은 계획을 세울 때 자원마다 이전 상태와 새 설정을 공급자에게 넘깁니다. 바뀐 속성 가운데 원격 API로 그 자리에서 고칠 수 없는 것이 있으면 공급자가 그 속성의 경로를 돌려줍니다. 그 경로의 값이 실제로 바뀌었으면 Terraform은 교체를 계획합니다.

어느 속성이 그런지는 공급자 문서의 인자 설명에 나옵니다. 예를 들어 azurerm 공급자 v4.81.0의 리소스 그룹 문서를 봅니다. `location` 설명 끝에 "Changing this forces a new Resource Group to be created."라고 적혀 있습니다.

계획이 길면 `# forces replacement` 줄을 눈으로 찾기 어렵습니다. 계획을 파일로 저장한 뒤 JSON으로 바꿔 jq로 고릅니다. Terraform의 JSON 형식 문서에 따르면 교체는 `actions`에 `delete`와 `create`가 함께 들어가고, `replace_paths`에 원인 속성이 담깁니다.

내 PC의 실험 폴더에서 실행합니다. 첫 명령의 안내 문구는 Terraform 소스에서, 마지막 줄은 JSON 형식 문서의 필드에서 가져와 만든 예시입니다.

```console
$ terraform plan -out=tfplan
...
Saved the plan to: tfplan
...
$ terraform show -json tfplan | jq -c '.resource_changes[]?
    | select(.change.actions | contains(["delete"]))
    | [.address, .change.actions, .change.replace_paths]'
["terraform_data.db",["delete","create"],[["triggers_replace"]]]
```

`contains(["delete"])`는 삭제와 두 가지 순서의 교체를 모두 고릅니다. `[]?`는 변경 목록이 없을 때 오류 없이 넘어갑니다.

## 새 자원을 먼저 만들려면

공식 문서에 따르면 기본 순서는 지운 뒤 만들기입니다. 옛 자원을 지우고 새 자원이 다 만들어질 때까지는 그 자원이 없습니다. `lifecycle` 블록에 `create_before_destroy = true`를 적으면 순서가 반대가 됩니다.

```compare
title: 교체 한 건의 순서
panels:
  - t: 기본값 -/+
    tone: orange
    steps:
      - 옛 자원 삭제 | 이때부터 자원이 없습니다
      - 새 자원 생성 | 새 ID를 받습니다
  - t: create_before_destroy +/-
    tone: blue
    steps:
      - 새 자원 생성 | 옛 자원과 함께 있습니다
      - 옛 자원 삭제 | 새 자원이 남습니다
    note: 이름이 겹치면 안 되는 자원은 생성에서 실패할 수 있습니다.
```

실험 폴더의 `main.tf`를 아래처럼 고칩니다.

```hcl
resource "terraform_data" "db" {
  input            = "v1"
  triggers_replace = "disk-b"

  lifecycle {
    create_before_destroy = true
  }
}
```

같은 폴더에서 계획을 다시 봅니다. Terraform 소스의 기호 설명 문구를 따른 예시입니다.

```console
$ terraform plan
...
+/- create replacement and then destroy
...
  # terraform_data.db must be replaced
+/- resource "terraform_data" "db" {
...
Plan: 1 to add, 0 to change, 1 to destroy.
```

새 자원을 먼저 만들려면 두 자원이 잠시 함께 있을 수 있어야 합니다. 공식 문서는 이름이 겹치면 안 되는 자원이 많아서 이 설정을 기본으로 켜지 않는다고 설명합니다. 이 설정은 이 자원이 의존하는 자원에도 함께 적용됩니다.

## 지우는 계획을 아예 막으려면

`prevent_destroy = true`를 적으면 Terraform은 그 자원을 지우는 계획을 오류로 거부합니다. 교체도 지우기가 들어 있으므로 막힙니다. 실험 폴더의 `main.tf`에서 `lifecycle` 블록에 한 줄을 더합니다.

```hcl
  lifecycle {
    create_before_destroy = true
    prevent_destroy       = true
  }
```

같은 폴더에서 계획을 봅니다. 오류 상자는 Terraform 시험 코드의 형식을, 문구는 소스를 따랐습니다. 긴 설명의 줄 바꿈은 터미널 폭에 따라 다릅니다.

```console
$ terraform plan
...
╷
│ Error: Instance cannot be destroyed
│
...
│ Resource terraform_data.db has lifecycle.prevent_destroy set, but the plan
│ calls for this resource to be destroyed.
...
╵
```

> [!WARNING]
> `prevent_destroy`는 코드에 적혀 있을 때만 효과가 있습니다. resource 블록을 통째로 지우면 이 설정도 함께 사라지고, Terraform은 그 자원을 지우는 계획을 세웁니다. 데이터는 백업으로 지킵니다.

## 비슷해 보이는 설정은 하는 일이 다릅니다

교체를 피하거나 일부러 일으키는 설정이 더 있습니다. 공식 문서와 릴리스 기록, 1.17.3 소스로 확인한 내용입니다.

| 설정 | 하는 일 |
| --- | --- |
| `ignore_changes = [속성]` | 자원을 만든 뒤에는 그 속성의 차이를 계획에서 뺍니다. 그 속성 때문에 생기는 교체도 계획하지 않습니다 |
| `replace_triggered_by = [주소]` | 1.2부터. 가리킨 자원이나 속성이 바뀌면 이 자원을 교체합니다 |
| `terraform apply -replace=주소` | 0.15.2부터. 코드는 그대로 두고 이번 한 번만 교체합니다 |
| `moved` 블록 | 1.1부터. 코드에서 이름만 바꿨을 때 지우고 만들지 않고 상태의 주소를 옮깁니다 |

`moved`는 [상태 파일 글](/posts/terraform-state/)에서 직접 해 봤습니다. `ignore_changes`는 코드를 고쳐도 반영되지 않으므로 그 속성을 다른 곳에서 관리할 때만 씁니다.

## 데이터가 있는 자원은 저장한 계획으로 적용합니다

DB와 디스크를 다룰 때는 세 단계를 지킵니다. 계획을 `-out`으로 저장합니다. 앞의 jq 명령으로 지우기가 든 자원을 고르고, 그중 DB나 디스크가 있으면 원인 속성을 확인합니다. 목록에 문제가 없을 때만 `terraform apply tfplan`으로 저장한 계획을 적용합니다. 공식 문서에 따르면 저장한 계획을 넘기면 다시 묻지 않고 그 계획대로 실행합니다. 교체를 피할 수 없다면 적용 전에 백업부터 합니다.

실험에서는 교체를 일으킨 값을 되돌립니다. `main.tf`의 `disk-b`를 `disk-a`로 고치고 같은 폴더에서 다시 확인합니다. 출력은 Terraform 소스의 문구를 따른 예시입니다.

```console
$ terraform plan -out=tfplan
...
No changes. Your infrastructure matches the configuration.
...
$ terraform show -json tfplan | jq -c '.resource_changes[]?
    | select(.change.actions | contains(["delete"]))
    | [.address, .change.actions, .change.replace_paths]'
```

계획에 바꿀 것이 없고, jq도 아무것도 출력하지 않습니다. `prevent_destroy`가 있어도 지우는 계획이 없으니 오류가 나지 않습니다.

실험을 정리하려면 `main.tf`에서 `prevent_destroy` 줄을 먼저 지웁니다. 그대로 두면 `terraform destroy`도 같은 오류로 멈춥니다. 같은 폴더에서 `destroy`가 `terraform_data.db` 하나만 지운다고 보여 주면 `yes`를 입력합니다.

```console
$ terraform destroy
...
Destroy complete! Resources: 1 destroyed.
$ cd ~ && rm -r "$work"
```
