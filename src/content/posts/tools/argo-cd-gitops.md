---
title: "서버에 직접 배포하지 않는 배포, GitOps"
description: "Argo CD가 Git에서 운영 설정을 가져오는 과정과 Synced가 떠도 배포가 실패할 수 있는 이유를 살펴봅니다."
category: tools
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "GitOps에서는 원하는 운영 설정을 Git에 적어 둡니다. 클러스터 안의 Argo CD가 그 설정을 가져와 실제 상태와 맞춥니다."
  - "Synced는 설정이 맞는다는 뜻입니다. 새 버전이 제대로 떴는지는 Health도 봐야 합니다."
tags: [GitOps, Argo CD, 쿠버네티스, 자동 배포, HPA]
needs: [reconcile-loop, git-is-snapshots]
next: [deploy-strategies, k8s-2027-stack]
sources:
  - { t: "OpenGitOps 원칙", u: "https://opengitops.dev/" }
  - { t: "Argo CD 자동 동기화 정책", u: "https://argo-cd.readthedocs.io/en/stable/user-guide/auto_sync/" }
  - { t: "Argo CD Application 설정", u: "https://argo-cd.readthedocs.io/en/stable/user-guide/application-specification/" }
  - { t: "Argo CD가 Deployment 상태를 판단하는 코드", u: "https://github.com/argoproj/argo-cd/blob/v3.6.7/gitops-engine/pkg/health/health_deployment.go" }
  - { t: "쿠버네티스 HPA와 파드 수 관리", u: "https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/" }
---

아침부터 쇼핑몰에서 주문 버튼을 눌러도 다음 화면으로 넘어가지 않습니다. 운영 서버를 확인해 보니 어제와 다른 버전이 돌아갑니다. 누가 언제 설정을 바꿨는지 아무도 모릅니다. 어제 쓰던 버전이 뭔지도 찾아봐야 합니다.

## 어제 쓰던 버전은 어디에 적혀 있을까

운영 설정을 Git에 두고, 버전을 바꿀 때마다 그 파일을 고치면 이전 버전을 찾기 쉽습니다. 예시 저장소에서 웹 서버 설정을 마지막으로 고친 기록을 꺼내 봅니다.

```console
$ git log -1 --format='%an %ai %s' -- prod/web
app 2026-12-24 16:14:11 +0900 웹 이미지 교체
$ git diff HEAD^ HEAD -- prod/web | grep 'image:'
-          image: example.com/web:blue
+          image: example.com/web:green
```

첫 명령의 출력에는 Git에 기록된 작성자와 작성 시각이 나옵니다. 아래 두 줄은 마지막 커밋 전후의 차이입니다. 컨테이너로 실행할 프로그램을 이미지에 담습니다. `image` 옆에 적힌 이름으로 어느 이미지를 쓸지 정합니다. 빼기 표시가 붙은 줄을 보면 이전 버전은 `blue`였습니다.

그런데 이 기록만으로는 `green`이 언제부터 주문을 받았는지 알 수 없습니다. 누군가 서버에서 따로 버전을 바꿨다면 그 기록도 Git에는 없습니다.

## 누가 클러스터에 배포할까

쿠버네티스가 관리하는 서버 묶음을 클러스터라고 합니다.

코드가 바뀔 때마다 빌드하고 테스트하는 일을 CI라고 합니다. 클러스터 밖에 있는 CI가 배포까지 맡으면 쿠버네티스 API를 호출해 설정을 밀어 넣습니다. 그러려면 CI에 운영 설정을 바꿀 권한을 줘야 합니다.

이번에는 클러스터 안에 배포 도구인 Argo CD를 설치합니다. CI는 새 이미지를 만들어 저장소에 올립니다. 검토를 거쳐 Git에 새 이미지 이름이 들어가면 그다음은 Argo CD가 맡습니다.

```seq
title: 자동 배포를 켰을 때 요청을 보내는 쪽
actors: [Git, Argo CD, 쿠버네티스 API]
msgs:
  - { from: Argo CD, to: Git, t: 운영 설정 요청 }
  - { from: Git, to: Argo CD, t: green, dash: true }
  - { from: Argo CD, to: 쿠버네티스 API, t: 현재 설정 조회 }
  - { from: 쿠버네티스 API, to: Argo CD, t: blue, dash: true }
  - { from: Argo CD, to: 쿠버네티스 API, t: green 적용, tone: blue }
  - { gap: 다음 비교 때 }
  - { from: Argo CD, to: Git, t: 운영 설정 요청 }
  - { from: Argo CD, to: 쿠버네티스 API, t: 현재 설정 조회 }
  - { note: 둘 다 green이면 적용을 건너뜁니다, tone: green }
```

이제 CI에 클러스터 접속 정보를 줄 필요가 없습니다. 대신 운영 설정을 담은 Git 브랜치에 누가 변경을 반영할 수 있는지 따져야 합니다.

여기서 눈여겨볼 대목은 **배포가 끝나도 비교를 계속한다**는 점입니다. 그래야 나중에 누가 클러스터에서만 설정을 고쳐도 차이가 드러납니다. 이렇게 원하는 상태를 Git에 기록하고 실제 상태와 계속 맞추는 운영 방식을 GitOps라고 합니다. Flux도 이 방식으로 배포합니다.

## 어디서 읽어 어디에 적용할까

Argo CD에는 `Application`이라는 설정이 있습니다. 함께 배포할 파일이 어디에 있고 어느 클러스터에 적용할지 적습니다. 아래는 같은 클러스터에 운영용 공간인 `prod` 네임스페이스를 미리 만들어 둔 예입니다.

```yaml
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: web
  namespace: argocd
spec:
  project: default
  source:
    repoURL: https://example.com/ops.git
    targetRevision: main
    path: prod/web
  destination:
    server: https://kubernetes.default.svc
    namespace: prod
  syncPolicy:
    automated:
      selfHeal: false
      prune: false
```

`source`를 보면 `main` 브랜치의 `prod/web` 폴더를 읽습니다. 위쪽 `argocd`는 Application을 두는 곳이고, 아래쪽 `prod`는 웹 서버를 띄울 곳입니다.

`false`가 두 줄이라 자동 배포도 꺼진 듯 보입니다. 이 설정은 `automated`가 있어서 **자동 동기화(auto-sync)가 켜져 있습니다.** Git에서 이미지 이름을 바꾸면 Argo CD가 차이를 찾아 적용합니다. Argo CD 3.1부터는 `automated` 아래에 `enabled: false`를 적어 자동 동기화를 끌 수 있습니다.

아래 두 옵션의 기본값은 모두 `false`입니다.

- `selfHeal`을 켜면 Git이 그대로여도 클러스터에서 바꾼 값을 Git에 맞춰 되돌립니다. 장애를 막으려고 급히 바꾼 값도 돌아갑니다.
- `prune`을 켜면 Git에서 빠진 자원을 자동 동기화 때 클러스터에서도 지웁니다. 폴더를 옮길 때는 삭제 대상으로 잡힌 자원부터 확인합니다.

> [!WARNING]
> 운영 설정과 함께 비밀번호를 그대로 커밋하지 않습니다. External Secrets Operator를 쓰면 클러스터 안에서 외부 저장소의 비밀 값을 가져옵니다. Git에 보관해야 한다면 SOPS로 값을 암호화하고 복호화 키는 따로 관리합니다.

## Synced인데 왜 주문이 안 될까

Argo CD 화면에는 상태가 두 가지 나옵니다. Sync는 Git과 클러스터의 설정이 맞는지 봅니다. 맞으면 `Synced`, 차이가 나면 `OutOfSync`입니다.

Health는 쿠버네티스가 보고한 자원 상태를 봅니다. 쿠버네티스가 컨테이너를 실행하는 단위를 파드라고 합니다. 웹 서버의 파드를 새 버전으로 교체하는 일을 Deployment가 맡습니다.

```compare
title: Git에는 둘 다 green이 적혀 있습니다
panels:
  - t: 적용 전
    tone: blue
    sub: OutOfSync · Healthy
    list:
      - 클러스터 설정은 blue
      - 기존 파드가 정상으로 동작
  - t: 적용 후 교체 실패
    tone: red
    sub: Synced · Degraded
    list:
      - 클러스터 설정은 green
      - 새 파드가 준비되지 않아 진행 기한 초과
```

이미지 이름을 바꾼 뒤 새 파드가 준비되기까지는 시간이 걸립니다. 교체가 진행 중이면 `Progressing`입니다. 교체가 멈춰 Deployment의 진행 기한을 넘기면 `Degraded`가 됩니다.

`Healthy`여도 주문 버튼까지 눌러 본 건 아닙니다. 배포 시각은 Argo CD의 동기화 기록에서 찾고, 주문이 실제로 성공했는지는 요청 기록에서 확인합니다.

## 파드 수만 자꾸 다르면 누가 바꿨을까

부하에 따라 파드 수를 조절하는 기능이 HPA입니다. Git에 파드 수를 `replicas: 3`으로 고정해 두면 어떻게 될까요? 주문이 몰려 HPA가 파드를 6개로 늘리면 Argo CD에는 `OutOfSync`가 뜹니다.

이때 `selfHeal`까지 켜 두면 Argo CD가 파드 수를 다시 3개로 줄일 수 있습니다. 부하가 여전하면 HPA가 또 늘립니다.

처음부터 HPA에 맡길 때는 Deployment 파일에 `spec.replicas`를 적지 않습니다. 이미 운영 중인 파일에서 갑자기 빼면 파드 수가 잠시 기본값인 1로 줄 수 있습니다.

파일을 당장 고치기 어렵다면 Argo CD가 파드 수를 비교하지 않게 할 수 있습니다. Application의 `spec.ignoreDifferences`에서 해당 Deployment를 고릅니다. `jsonPointers` 목록에 파드 수를 가리키는 `/spec/replicas`를 넣습니다.

여기까지만 하면 다음 배포 때 Git에 적힌 3개가 다시 적용될 수 있습니다. 배포 때도 파드 수를 그대로 두려면 옵션을 하나 더 켭니다. `spec.syncPolicy.syncOptions` 목록에 `RespectIgnoreDifferences=true`를 넣습니다. 이 옵션은 이미 만들어진 자원에만 적용됩니다.

## 이전 버전으로 돌리려면

처음 예에서 마지막 커밋은 웹 이미지만 바꿨습니다. 이 변경이 문제라면 `git revert`로 취소합니다. 여기서 `HEAD`는 현재 브랜치의 마지막 커밋입니다.

```console
$ git revert --no-edit HEAD
[main 2197be3] Revert "웹 이미지 교체"
 Date: Thu Dec 24 16:14:11 2026 +0900
 1 file changed, 1 insertion(+), 1 deletion(-)
$ git log -2 --format=%s
Revert "웹 이미지 교체"
웹 이미지 교체
$ grep image: prod/web/deploy.yaml
          image: example.com/web:blue
```

이미지는 `blue`로 돌아왔지만 `green`으로 바꾼 기록도 남아 있습니다. 그 위에 취소한 기록이 하나 더 생겼습니다.

아직은 내 저장소만 바뀌었습니다. 이 커밋이 Argo CD가 읽는 원격 저장소의 `main`에 들어가야 자동 배포가 시작됩니다. 기본 설정에서는 Argo CD가 2~3분마다 Git을 확인합니다. 그래서 커밋을 올려도 배포가 바로 시작되지 않을 수 있습니다.
