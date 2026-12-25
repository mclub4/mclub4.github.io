---
title: "Job은 1/1인데 보고서가 왜 두 번 왔을까"
description: "첫 파드가 메일을 보낸 뒤 발송 시각을 기록하지 못하면 다음 파드가 같은 보고서를 또 보낼 수 있습니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "Job의 `completions: 1`은 성공한 파드가 하나 필요하다는 뜻입니다. 첫 파드가 발송 직후 실패하면 다음 파드가 같은 보고서를 또 보낼 수 있습니다."
  - "`restartPolicy: Never`는 같은 파드 안에서 컨테이너를 다시 시작하지 않도록 합니다. 재시도가 남아 있으면 Job 컨트롤러가 새 파드를 띄울 수 있습니다."
tags: [쿠버네티스, Job, completions, restartPolicy, backoffLimit, 중복 발송]
needs: [reconcile-loop, pod-status]
next: [request-dedup, airflow]
sources:
  - { t: "쿠버네티스 공식 실습, Job의 완료 횟수 지켜보기", u: "https://kubernetes.io/docs/tasks/job/automated-tasks-with-cron-jobs/" }
  - { t: "쿠버네티스 v1.38 Jobs, 파드와 컨테이너가 실패했을 때", u: "https://kubernetes.io/docs/concepts/workloads/controllers/job/#handling-pod-and-container-failures" }
  - { t: "쿠버네티스 v1.38.0 Job 컨트롤러 테스트, Never와 OnFailure", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/job/job_controller_test.go#L6705-L7128" }
  - { t: "쿠버네티스 v1.38.0 Job 컨트롤러, 실패한 파드 수와 재시도 한도 비교", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/job/job_controller.go#L1087-L1109" }
  - { t: "Resend, 같은 멱등 키로 메일을 두 번 요청했을 때의 응답", u: "https://resend.com/changelog/idempotency-keys" }
---

아침에 메일함을 열었더니 어제 매출 보고서가 두 통 와 있습니다. 보낸 시각만 조금 다르고 첨부 파일까지 똑같습니다. 쿠버네티스에 발송 작업을 맡긴 건 한 번뿐입니다. 작업 목록에도 완료 횟수는 `1/1`로 나옵니다.

## 실패한 파드는 1/1에 안 보입니다

쿠버네티스에서 보고서 발송처럼 끝이 있는 작업을 맡길 때 Job을 씁니다. Job은 프로그램을 실행할 파드를 만들고, 그중 몇 개가 성공했는지 셉니다.

클러스터에 접속하도록 `kubectl`을 설정한 PC에서 Job 목록을 조회합니다. `--watch`를 붙이면 상태가 바뀔 때마다 한 줄씩 더 나옵니다. 아래는 [쿠버네티스 공식 실습](https://kubernetes.io/docs/tasks/job/automated-tasks-with-cron-jobs/)에서 인사말을 출력하는 Job을 지켜본 화면입니다.

```console
$ kubectl get jobs --watch
NAME               COMPLETIONS   DURATION   AGE
hello-4111706356   0/1                      0s
hello-4111706356   0/1           0s         0s
hello-4111706356   1/1           5s         5s
```

세 줄의 이름이 같습니다. 같은 Job의 `COMPLETIONS`가 `0/1`에서 `1/1`로 바뀌었습니다. 오른쪽 1은 Job의 목표(`completions`)입니다. 파드 하나가 성공해야 작업을 마칩니다. 왼쪽은 **지금까지 성공한 파드 수**입니다.

첫 파드가 성공하면 `1/1`입니다. 첫 파드가 실패하고 두 번째 파드가 성공해도 `1/1`입니다.

내 Job에서 확인하려면 `kubectl describe job <이름>`을 실행합니다. [kubectl v1.38.0](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/kubectl/pkg/describe/describe.go#L2373-L2375)의 `Pods Statuses:` 줄에는 `0 Active (0 Ready) / 1 Succeeded / 1 Failed`처럼 실패한 파드 수도 나옵니다. `kubectl get pods -l batch.kubernetes.io/job-name=<이름>`으로 Job의 파드를 직접 볼 수도 있습니다.

## 메일은 나갔는데 파드는 실패했습니다

보고서 발송 프로그램은 먼저 데이터베이스에서 발송 시각을 읽습니다. 이 칸이 비어 있으면 메일 서비스에 보고서를 보내 달라고 요청합니다. 발송이 끝났다는 답을 받으면 빈칸에 발송 시각을 적습니다.

발송 시각을 적기 직전에 데이터베이스와 연결이 끊겼다고 해 봅니다. 프로그램은 종료 코드 1로 실패를 알리고 끝납니다. 이 파드에는 발송 프로그램을 돌리는 컨테이너가 하나뿐입니다. 컨테이너를 다시 시작하지 않도록 `restartPolicy`를 `Never`로 정했으니 파드도 실패로 끝납니다. 보고서 Job의 `spec`은 이렇습니다.

```yaml
spec:
  parallelism: 1
  completions: 1
  backoffLimit: 1
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: send-report
          image: <보고서 발송 이미지>
```

```seq
title: 발송 두 번, 파드 성공 한 번
desc: "첫 파드가 실패하면 새 파드로 한 번 더 시도합니다. 메일 서비스는 중복을 거르지 않습니다."
actors: [첫 파드, 메일 서비스, 다음 파드]
msgs:
  - { from: 첫 파드, to: 메일 서비스, t: 보고서 발송 요청 }
  - { from: 메일 서비스, to: 첫 파드, t: 첫 번째 발송 완료, dash: true }
  - { note: 발송 시각 기록 실패, at: 첫 파드, tone: red }
  - { gap: 첫 파드 실패 후 새 파드 시작 }
  - { note: 발송 시각이 비어 있음, at: 다음 파드 }
  - { from: 다음 파드, to: 메일 서비스, t: 같은 보고서 발송 요청 }
  - { from: 메일 서비스, to: 다음 파드, t: 두 번째 발송 완료, dash: true }
  - { note: 기록 완료 후 정상 종료, at: 다음 파드, tone: green }
```

첫 파드가 실패한 순간으로 돌아가 봅니다. 메일함에는 보고서가 한 통 있습니다. Job을 관리하는 [컨트롤러](/posts/reconcile-loop/)가 보는 숫자는 아직 `0/1`입니다. 성공한 파드가 없고 재시도 기회가 남아 있어 새 파드를 띄웁니다.

새 파드에서 프로그램은 첫 줄부터 다시 시작합니다. 발송 시각을 읽어 보니 여전히 빈칸입니다. 그래서 같은 보고서를 다시 보냅니다. 이번에는 발송 시각까지 적고 정상으로 끝납니다. 이제야 Job에 `1/1`이 찍힙니다.

## Never인데도 새 파드가 뜨는 이유

`Never`는 **그 파드 안에서** 컨테이너를 다시 시작하지 말라는 뜻입니다. Job 컨트롤러는 실패한 파드를 대신할 새 파드를 만들 수 있습니다. 앞의 두 파드가 목록에 남아 있다면 이름은 서로 다르고 [재시작 횟수](/posts/pod-status/)는 둘 다 0입니다.

`restartPolicy`가 `OnFailure`일 때 같은 프로그램이 종료 코드 1로 끝났다고 해 봅니다. 노드에서 파드를 관리하는 kubelet이 같은 파드 안에서 컨테이너를 다시 시작합니다. 이때는 파드 이름이 그대로이고 재시작 횟수가 늘어납니다.

보고서 Job에서는 동시에 실행할 파드 수(`parallelism`)를 1로 정했습니다. 그래도 [기본 설정](https://kubernetes.io/docs/concepts/workloads/controllers/job/#pod-replacement-policy)에서는 첫 파드가 삭제나 축출로 아직 종료 중일 때도 새 파드를 띄웁니다. 완전히 끝난 뒤에 띄우려면 `podReplacementPolicy: Failed`를 씁니다.

쿠버네티스 v1.38 [Jobs 문서의 실패 처리 절](https://kubernetes.io/docs/concepts/workloads/controllers/job/#handling-pod-and-container-failures)도 이 점을 짚습니다. `parallelism`과 `completions`가 둘 다 1이고 재시작 정책이 `Never`여도 같은 프로그램이 두 번 시작될 수 있습니다.

## 첫 파드가 실패하면 몇 번 더 시도할까

보고서 Job에서는 한 번만 더 시도하도록 재시도 한도(`backoffLimit`)를 1로 정했습니다. 이 예에서는 기본 방식인 `NonIndexed`를 쓰므로 파드에 작업 번호를 따로 붙이지 않습니다. 이 방식에서 `backoffLimit`을 생략하면 한도는 6입니다.

[Job 컨트롤러 테스트](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/job/job_controller_test.go#L7001-L7037)에서 보고서 Job과 설정이 같은 두 사례를 살펴봅니다. 두 테스트 모두 `parallelism`과 `completions`를 각각 1로 설정합니다. 실패를 따로 처리하는 규칙은 없습니다. 성공한 파드도 실행 중이거나 준비 중인 파드도 없는 상태에서 시작합니다.

| `Never`, `backoffLimit: 1`일 때 | 새로 띄울 파드 수 | 테스트가 기대하는 결과 |
| --- | --- | --- |
| 실패한 파드 1개 | 1개 | 재시도 |
| 실패한 파드 2개 | 0개 | 실패 |

첫 번째 테스트에서 눈여겨볼 값은 `failedPods`와 `expectedActive`입니다. 실패한 파드가 하나 있는데도 새로 띄울 파드가 하나 더 있어야 테스트를 통과합니다.

컨트롤러는 실패한 파드 수가 한도를 **넘었는지** 봅니다. 첫 실패 때는 한도와 같아서 한 번 더 시도합니다. 두 번째 파드까지 실패하면 한도를 넘습니다. 이때는 세 번째 파드를 만들지 않습니다.

`OnFailure`일 때는 실패한 파드 수만 보면 안 됩니다. 컨트롤러는 준비 중이거나 실행 중인 파드의 컨테이너 재시작 횟수도 따로 셉니다. [같은 한도를 둔 테스트](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/job/job_controller_test.go#L6749-L6767)에서는 컨테이너 재시작 횟수가 1이면 한도에 도달합니다. 파드가 아직 실행 중이어도 마찬가지입니다. 이때 Job은 `BackoffLimitExceeded`로 실패하고 [실행 중인 파드도 종료됩니다](https://kubernetes.io/docs/concepts/workloads/controllers/job/#job-termination-and-cleanup).

## 보고서를 다시 보내기 전에 확인할 기록

발송 요청 전에 프로그램이 멈춰도, 발송 직후에 멈춰도 데이터베이스에는 똑같이 빈칸이 남습니다. 그래서 Job을 다시 실행하기 전에 메일 서비스의 발송 내역에서 그날 보고서와 수신자를 찾습니다.

메일 서비스가 중복 발송을 막는 기능을 지원한다면 두 파드가 같은 발송 건에 같은 값을 붙여 요청합니다. 이 값을 멱등 키라고 합니다. 매출 보고서를 하루에 한 사람당 한 통씩 보낸다면 보고서 종류와 기준일, 수신자 번호로 키를 만듭니다. 파드 이름을 넣으면 새 파드가 뜰 때 키가 달라집니다.

예를 들어 [Resend의 메일 발송 API](https://resend.com/docs/dashboard/emails/idempotency-keys)는 `Idempotency-Key` 헤더로 받은 키를 24시간 보관합니다. 첫 발송이 끝난 뒤 보관 기간 안에 같은 키로 같은 내용을 요청하면 메일을 다시 보내지 않습니다. 처음 응답을 그대로 돌려줍니다. 아래는 Resend 공식 예시에서 두 요청에 똑같이 돌아온 응답입니다.

```json
{"id":"49a3999c-0ce1-4ea6-ab68-afcd6dc2e794"}
```

`id`는 메일 한 통에 붙는 번호입니다. 멱등 키를 적용한 뒤에는 두 파드가 받은 응답에서 이 번호를 대조합니다. 위 예시처럼 두 응답의 `id`가 같다면 두 번째 파드는 첫 메일의 발송 결과를 돌려받은 겁니다.
