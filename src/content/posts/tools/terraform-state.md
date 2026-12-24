---
title: "terraform.tfstate를 지우면 벌어지는 일"
description: "서버는 그대로인데 Terraform이 새로 만들겠다고 할 때, 상태 파일에서 무엇을 찾아야 할까요?"
category: tools
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "Terraform은 코드에 적은 이름과 실제 자원의 ID를 상태 파일에 짝지어 둡니다."
  - "로컬 상태 파일을 지워도 서버는 그대로 남습니다. Terraform은 어느 서버가 그 이름에 해당하는지 몰라 새로 만들겠다고 합니다."
  - "이때는 적용을 멈추고 원래 상태부터 찾습니다. 백업도 없다면 기존 자원의 ID로 다시 연결합니다."
tags: [Terraform, tfstate, 상태 파일, drift, import, S3]
needs: [ansible-idempotent]
next: [argo-cd-gitops, vault-dynamic-secrets]
sources:
  - { t: "Terraform이 상태에 기록하는 정보", u: "https://developer.hashicorp.com/terraform/language/state" }
  - { t: "Terraform 1.10.0 릴리스 노트", u: "https://github.com/hashicorp/terraform/releases/tag/v1.10.0" }
  - { t: "S3에 상태 저장하기", u: "https://developer.hashicorp.com/terraform/language/backend/s3" }
  - { t: "Terraform에서 민감한 값 다루기", u: "https://developer.hashicorp.com/terraform/language/manage-sensitive-data" }
  - { t: "기존 자원을 상태에 등록하기", u: "https://developer.hashicorp.com/terraform/language/import" }
---

새 노트북에 지난번 서버를 만들 때 쓴 코드를 내려받았습니다. 바뀔 게 있는지 보려고 `terraform plan`을 쳤습니다. 서버를 전부 새로 만들겠다고 합니다. 지금도 그 서버에서 주문을 잘 받고 있는데 말입니다.

## 파일 하나만 지워 봅니다

서버를 빌리지 않고도 같은 결과를 볼 수 있습니다. Terraform에 내장된 `terraform_data`는 입력한 값을 상태 파일에 저장합니다.

빈 폴더를 하나 만들고 아래 내용을 `main.tf`로 저장합니다. 실험에는 Terraform 1.14.3을 썼습니다.

```hcl
resource "terraform_data" "demo" {
  input = "hello"
}
```

`init`으로 작업 폴더를 준비하고 `apply`로 코드를 적용합니다. `-auto-approve`는 확인을 건너뛰는 옵션입니다. 아래 명령은 방금 만든 실험 폴더에서만 실행합니다.

```console
$ terraform init
...
Terraform has been successfully initialized!
...
$ terraform apply -auto-approve
...
Apply complete! Resources: 1 added, 0 changed, 0 destroyed.
$ terraform plan
terraform_data.demo: Refreshing state... [id=bd47782e-4c78-7eb1-5abc-6ced8a5736ad]

No changes. Your infrastructure matches the configuration.
...
```

`No changes`가 나왔습니다. 코드를 고치지 않았으니 예상한 대로입니다. 바로 윗줄의 `id`를 따로 적어 둡니다. 뒤에서 이 값으로 복구해 봅니다.

기본 설정에서 Terraform은 현재 폴더의 `terraform.tfstate`에 상태를 저장합니다. OpenTofu도 기본 설정에서는 같은 이름의 파일을 씁니다.

실험 폴더에서 이 파일만 지우고 같은 명령을 한 번 더 칩니다.

```console
$ rm terraform.tfstate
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

이번에는 **1 to add**입니다. 아까 길게 찍혔던 ID 자리도 달라졌습니다. `known after apply`는 적용하고 나서야 새 ID를 알 수 있다는 뜻입니다.

## 서버 이름으로 찾으면 안 될까

클라우드에 같은 크기의 서버가 두 대 있다고 해 봅니다. 둘 다 이름표에 `web`이라고 적혀 있습니다. 한 대는 운영용이고 다른 한 대는 시험용입니다. 코드에서 `web`의 디스크를 늘리면 어느 쪽을 늘려야 할까요?

Terraform은 서버를 만들 때 클라우드가 돌려준 고유 번호(ID)를 기록합니다. `aws_instance.web`처럼 코드에서 자원을 가리키는 이름을 **자원 주소**라고 합니다. 상태 파일에 기록한 주소와 ID를 표로 그리면 이렇습니다.

| 코드에 쓴 자원 주소 | 실제 서버 ID |
| --- | --- |
| `aws_instance.web` | `i-0123456789abcdef0` |
| `aws_instance.test` | `i-0fedcba9876543210` |

`plan`은 코드와 상태, 실제 서버를 이렇게 견줍니다. 먼저 상태에서 주소에 맞는 ID를 찾습니다. 그 ID로 클라우드에 현재 설정을 물어봅니다. 그러고 나서 코드대로 맞추려면 어디를 바꿔야 할지 보여 줍니다.

가령 서버의 용도를 표시하려고 코드에 `Env = "prod"`라는 태그를 달았습니다. 그런데 누군가 클라우드 관리 화면에서 이 태그를 지웠습니다. 이렇게 Terraform 밖에서 실제 설정이 달라진 걸 드리프트(drift)라고 합니다.

```compare
title: 운영 서버에서 Env 태그가 사라졌을 때
panels:
  - t: 상태가 남아 있을 때
    tone: blue
    steps:
      - 주소로 ID 찾기 | web → i-0123456789abcdef0
      - 서버 조회 | Env 태그 없음
      - 코드와 비교 | Env = "prod"
    note: 기존 서버에 태그만 다시 붙일 계획입니다.
  - t: 상태를 잃었을 때
    tone: orange
    steps:
      - 주소로 ID 찾기 | web → 기록 없음
      - 서버 조회 | 조회할 ID가 없음
      - 코드 확인 | Env = "prod"
    note: 태그를 붙인 서버를 새로 만들 계획입니다.
```

상태 파일을 지워도 클라우드에는 삭제 요청이 가지 않습니다. 예전 노트북에 상태 파일을 두고 코드만 옮기면 새 노트북에서는 이 표가 비어 있습니다. 여기서 그대로 적용하면 서버가 한 대 더 생겨 두 대 값이 나갈 수 있습니다.

## 전부 새로 만든다고 나오면 어디부터 볼까

우선 `apply`는 보류합니다. `terraform state list`로 지금 보고 있는 상태에 어떤 주소가 있는지 확인합니다. 실험에서 파일을 지우기 전에는 이렇게 나왔습니다.

```console
$ terraform state list
terraform_data.demo
```

목록에 있어야 할 주소가 통째로 빠졌다면 원래 상태를 어디에 저장했는지부터 찾습니다. 로컬에 뒀다면 예전 노트북의 작업 폴더를 봅니다. 직전 상태를 담은 `terraform.tfstate.backup`이 함께 남아 있을 수 있습니다. 원격에 뒀다면 동료와 같은 저장소의 같은 파일을 읽고 있는지 확인합니다.

원본도 백업도 없다면 기존 자원의 ID를 찾아 주소와 다시 짝지어 줍니다. 자원마다 등록을 지원하는지, 어떤 ID를 쓰는지 먼저 문서에서 확인합니다.

Terraform 1.5부터는 코드에 `import` 블록을 적어 이 작업을 미리 살펴볼 수 있습니다. 실험 폴더의 `main.tf` 끝에 아래 내용을 붙입니다. ID는 앞에서 적어 둔 값으로 바꿉니다.

```hcl
import {
  to = terraform_data.demo
  id = "bd47782e-4c78-7eb1-5abc-6ced8a5736ad"
}
```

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

`0 to add` 옆에 `1 to change`가 있습니다. 왜 하나를 바꿀까요? 이 실험에서 `hello`를 저장해 둔 곳은 방금 지운 파일뿐입니다. ID만으로는 예전 입력값을 알 수 없습니다. 그래서 코드에 있는 `hello`를 다시 넣겠다고 합니다.

실제 서버라면 클라우드에서 읽어 온 설정과 코드가 다를 수 있습니다. 이때 `apply`를 하면 등록과 함께 설정도 바뀝니다. 바꾸거나 지울 항목까지 확인하고 나서 적용합니다.

## 코드에서 이름만 바꿨다면

실험 폴더에서 `apply`로 등록을 마치고 `import` 블록을 지웠습니다. 이어서 자원 이름을 `demo`에서 `greeting`으로 바꿔 봤습니다. 이번에는 하나를 만들고 하나를 지우겠다고 나왔습니다. 상태에는 옛 주소만 있고 코드에는 새 주소만 있기 때문입니다.

이때는 옛 주소에 있던 ID를 새 주소로 옮기면 됩니다. Terraform 1.1부터는 아래처럼 `moved` 블록으로 두 주소를 알려 줄 수 있습니다.

```hcl
moved {
  from = terraform_data.demo
  to   = terraform_data.greeting
}
```

```console
$ terraform plan
...
  # terraform_data.demo has moved to terraform_data.greeting
...
Plan: 0 to add, 0 to change, 0 to destroy.
...
```

## 노트북 두 대가 같은 상태를 쓰려면

Terraform에서 상태를 저장하는 곳을 백엔드(backend)라고 부릅니다. AWS의 파일 저장 서비스인 S3를 백엔드로 쓰면 노트북을 바꿔도 같은 상태를 읽을 수 있습니다. 파일을 담는 S3 버킷에는 버전 관리도 켜 둡니다. 파일을 잘못 덮어썼을 때 이전 내용을 꺼낼 수 있습니다.

그런데 파일을 한곳에 모으기만 하면 문제가 하나 남습니다. 둘 다 어제 상태를 읽고 각자 서버를 한 대씩 추가하면 어떻게 될까요? 나중에 저장한 파일에는 먼저 만든 서버의 ID가 빠질 수 있습니다.

```seq
title: 같은 상태를 쓰는 두 작업이 겹쳤을 때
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

S3 백엔드에 `use_lockfile = true`를 적으면 이렇게 잠금 파일을 씁니다. Terraform 1.10에 시험 기능으로 들어왔고 [1.11에서 정식 기능](https://github.com/hashicorp/terraform/releases/tag/v1.11.0)이 됐습니다. 기본값은 `false`입니다.

이미 관리하던 자원이 있다면 원래 상태가 있는 폴더에서 백엔드 설정을 바꿉니다. `terraform init -migrate-state`로 기존 상태도 함께 옮깁니다.

> [!WARNING]
> 상태 파일을 코드와 함께 Git에 올리지 마세요. 변수에 `sensitive = true`를 적으면 터미널에서는 비밀번호가 가려집니다. 그래도 로컬 상태 파일에는 평문으로 남을 수 있습니다. 원격에 저장할 때도 상태를 읽을 권한은 꼭 필요한 사람과 작업에만 줍니다.
