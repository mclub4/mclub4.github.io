---
title: "서버에 직접 배포하지 않는 배포, GitOps"
description: "Argo CD가 Git에서 운영 설정을 가져오는 과정과 Synced가 떠도 배포가 실패할 수 있는 이유를 살펴봅니다."
category: tools
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "GitOps에서는 원하는 운영 설정을 Git에 적어 둡니다."
  - "자동 동기화를 켜면 Argo CD가 Git에서 바뀐 설정을 가져와 클러스터에 적용합니다."
  - "Synced는 비교한 설정이 일치한다는 뜻이므로 파드 교체와 주문 성공 여부는 따로 확인합니다."
tags: [GitOps, Argo CD, 쿠버네티스, 자동 배포, HPA]
needs: [reconcile-loop, git-is-snapshots]
next: [deploy-strategies, k8s-2027-stack]
sources:
  - { t: "Git 매뉴얼의 경로별 커밋 조회", u: "https://git-scm.com/docs/git-log" }
  - { t: "쿠버네티스 이미지 태그와 다이제스트", u: "https://kubernetes.io/docs/concepts/containers/images/" }
  - { t: "Argo CD 자동 동기화 정책", u: "https://argo-cd.readthedocs.io/en/stable/user-guide/auto_sync/" }
  - { t: "Argo CD 3.6.7의 배포 기록 출력 코드", u: "https://raw.githubusercontent.com/argoproj/argo-cd/v3.6.7/cmd/argocd/commands/app.go" }
  - { t: "Argo CD 동기화 때 비교에서 뺀 필드 처리", u: "https://argo-cd.readthedocs.io/en/stable/user-guide/sync-options/" }
---

아침부터 쇼핑몰에서 주문 버튼을 눌러도 다음 화면으로 넘어가지 않습니다. 운영 서버를 확인해 보니 어제와 다른 버전이 돌아갑니다. 누가 언제 설정을 바꿨는지 아무도 모릅니다. 어제 쓰던 버전이 뭔지도 찾아봐야 합니다.

## 어제 쓰던 버전은 어디에 적혀 있을까

운영 설정을 Git에 두면 이전 버전을 찾기 쉽습니다. 웹 서버 프로그램은 컨테이너 이미지에 담습니다. 설정 파일의 `image` 항목에 이미지 이름을 적습니다.

내 PC의 리눅스 셸에서 Git 2.28 이상으로 연습용 저장소를 만듭니다. 이미지 이름 끝의 태그를 `blue`에서 `green`으로 바꾼 뒤 설명 파일도 추가합니다.

```bash
work=$(mktemp -d) && cd "$work" && (
set -e
git init -q -b main
git config --local user.name app
git config --local user.email app@example.com
mkdir -p prod/web
cat > prod/web/deploy.yaml <<'YAML'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 3
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      containers:
        - name: web
          image: example.com/web:blue
YAML
git add prod/web/deploy.yaml
git commit -qm '웹 서버 추가'
sed -i 's/web:blue/web:green/' prod/web/deploy.yaml
git commit -qm '웹 이미지 교체' -- prod/web/deploy.yaml
printf 'web\n' > README.md
git add README.md
git commit -qm '설명 추가'
)
```

커밋 번호와 시각은 실행할 때마다 달라질 수 있습니다. 내 PC의 같은 셸에서 최근 커밋 두 개를 봅니다. 설정 파일을 마지막으로 고친 커밋 번호를 `change`에 담아 변경 내용을 확인합니다.

```console
$ git log -2 --format='%h %s'
df207df 설명 추가
c34dbdb 웹 이미지 교체
$ change=$(git log -1 --format=%H -- prod/web/deploy.yaml)
$ git show -U0 --format='%h %an %ai %s' "$change"
c34dbdb app 2026-12-24 20:35:43 +0900 웹 이미지 교체
...
@@ -15 +15 @@ spec:
-          image: example.com/web:blue
+          image: example.com/web:green
```

현재 브랜치의 마지막 커밋(`HEAD`)은 `df207df`입니다. 이미지를 바꾼 커밋은 그 앞의 `c34dbdb`입니다. 빼기 표시가 붙은 줄을 보면 이전 태그는 `blue`였습니다.

여기 나온 시각은 Git에 기록된 작성 시각입니다. `green`이 언제부터 주문을 받았는지는 알 수 없습니다.

> [!WARNING]
> 여기서는 이미지 저장소가 태그 변경을 막는다고 가정합니다. 같은 태그를 다른 이미지에 붙일 수 있다면 `blue`로 되돌려도 다른 프로그램이 뜰 수 있습니다. 이때는 이미지 내용을 식별하는 다이제스트로 버전을 고정합니다.

## 누가 클러스터에 배포할까

쿠버네티스가 관리하는 서버 묶음을 클러스터라고 합니다. 코드가 바뀔 때마다 빌드하고 테스트하는 일을 CI라고 합니다. CI가 쿠버네티스 API를 호출해 배포까지 맡으면 클러스터 설정을 바꿀 권한이 필요합니다.

이번에는 클러스터 안에 있는 Argo CD가 배포를 맡습니다. CI는 새 이미지를 만들어 저장소에 올립니다. 검토를 거쳐 Git에 새 이미지 이름이 들어가면 Argo CD가 알아서 적용합니다. 이를 자동 동기화라고 합니다.

```seq
title: 자동 동기화를 켜고 Git에서 이미지만 바꾼 경우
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
  - { note: 비교한 설정이 모두 같으면 적용을 건너뜁니다, tone: green }
```

이제 CI에 클러스터 접속 정보를 줄 필요가 없습니다. 대신 운영 설정을 담은 Git 브랜치에 누가 변경을 반영할 수 있는지 따져야 합니다.

Argo CD는 **배포가 끝나도 비교를 계속합니다.** 나중에 누가 클러스터에서만 설정을 고쳐도 차이가 드러납니다. 이렇게 원하는 상태를 Git에 기록하고 실제 상태와 계속 맞추는 운영 방식을 GitOps라고 합니다.

## 어디서 읽어 어디에 적용할까

Argo CD는 `Application`에 적힌 저장소와 배포 대상을 봅니다. 앞의 파일을 원격 저장소에 올리고 클러스터에 `prod` 네임스페이스를 만든 예입니다. 저장소와 이미지 주소는 예시용입니다.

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

Argo CD는 `main` 브랜치의 `prod/web` 폴더를 읽습니다. `argocd`는 Application을 두는 곳이고, `prod`는 웹 서버를 띄울 곳입니다.

`false`가 두 줄이지만 **자동 동기화는 켜져 있습니다.** `automated`를 두고 `enabled`를 생략했기 때문입니다. Argo CD 3.1부터는 여기에 `enabled: false`를 적어 끌 수 있습니다. 아래 두 옵션의 기본값은 모두 `false`입니다.

- `selfHeal`을 켜면 Git이 그대로여도 클러스터에서 바꾼 값을 Git에 맞춰 되돌립니다. 장애를 막으려고 급히 바꾼 값도 돌아갑니다.
- `prune`을 켜면 자동 동기화 때 Git에서 빠진 자원을 클러스터에서도 지웁니다. 단, 이 앱에 적용할 자원이 하나도 남지 않으면 기본적으로 삭제를 막습니다. 이때는 `automated` 아래에 `allowEmpty: true`도 있어야 자동으로 지웁니다.

> [!WARNING]
> 운영 설정과 함께 비밀번호를 그대로 커밋하지 않습니다.

## Synced인데 왜 주문이 안 될까

Argo CD 화면에서 Sync는 Git과 클러스터의 설정을 비교한 결과입니다. 비교한 항목이 같으면 `Synced`, 다르면 `OutOfSync`입니다.

Health는 쿠버네티스가 보고한 자원 상태를 봅니다. 쿠버네티스가 컨테이너를 실행하는 단위를 파드라고 합니다. 웹 서버의 파드를 새 버전으로 교체하는 일을 Deployment가 맡습니다.

```compare
title: Git에서 web의 이미지만 green으로 바꾼 경우
panels:
  - t: 적용 전
    tone: blue
    sub: OutOfSync · Healthy
    list:
      - 클러스터 설정은 blue
      - 기존 파드가 모두 준비됨
  - t: 적용 후 교체 실패
    tone: red
    sub: Synced · Degraded
    list:
      - 클러스터 설정은 green
      - 새 파드가 준비되지 않아 진행 기한 초과
```

파드 교체가 진행 중이면 Deployment의 Health는 `Progressing`입니다. 교체가 멈춰 진행 기한을 넘기면 `Degraded`가 됩니다.

실제로 `web`을 배포한 경우에는 내 PC에서 Argo CD CLI로 로그인한 뒤 `argocd app history web`을 실행합니다. `DATE`는 동기화가 성공한 시각입니다. 실패한 동기화는 이 목록에 남지 않습니다.

Argo CD 3.6.7의 출력 코드에 따르면 이 예의 `REVISION`에는 브랜치와 커밋 번호 앞 7자리가 나옵니다. `main (df207df)`라면 설명 추가 커밋까지 반영한 셈입니다. 내 PC의 연습용 저장소에서는 이 번호가 `HEAD`와 같으니 다음처럼 이미지를 확인합니다.

```console
$ git show HEAD:prod/web/deploy.yaml | grep image:
          image: example.com/web:green
```

`Healthy`여도 주문 버튼까지 눌러 본 건 아닙니다. 주문 성공 여부는 요청 기록에서 확인합니다.

## 파드 수만 자꾸 다르면 누가 바꿨을까

부하에 따라 파드 수를 조절하는 기능이 HPA입니다. 앞의 파일에는 `replicas: 3`이 적혀 있습니다. 주문이 몰려 HPA가 이 값을 6으로 바꾸면 Argo CD에는 `OutOfSync`가 뜹니다.

이때 `selfHeal`까지 켜 두면 Argo CD가 파드 수를 다시 3개로 줄일 수 있습니다. 부하가 여전하면 HPA가 또 늘립니다.

처음부터 HPA에 맡길 때는 Deployment 파일에 `spec.replicas`를 적지 않습니다. 이미 운영 중인 파일에서 갑자기 빼면 파드 수가 잠시 기본값인 1로 줄 수 있습니다. [쿠버네티스 문서](https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/#migrating-deployments-and-statefulsets-to-horizontal-autoscaling)가 apply 방식별로 이를 피하는 순서를 안내합니다.

파일을 당장 고치기 어렵다면 앞의 Application에 두 설정을 추가합니다. `spec`에서 관련 부분만 옮겼습니다.

```yaml
spec:
  ignoreDifferences:
    - group: apps
      kind: Deployment
      name: web
      namespace: prod
      jsonPointers:
        - /spec/replicas
  syncPolicy:
    automated:
      selfHeal: false
      prune: false
    syncOptions:
      - RespectIgnoreDifferences=true
```

`ignoreDifferences`로 파드 수를 비교에서 뺍니다. 파드 수만 달랐다면 다음 비교에서 `Synced`로 바뀝니다. 이 설정만으로는 다음 배포 때 3이 다시 적용될 수 있습니다. `RespectIgnoreDifferences=true`까지 넣으면 기존 Deployment를 갱신할 때 HPA가 정한 값을 유지합니다.

## 이전 버전으로 돌리려면

`green`이 문제라면 이미지 한 줄만 바꾼 커밋을 취소합니다. 내 PC의 같은 셸에서 `git status`로 작업 중인 변경이 없는지 확인합니다. 브랜치 이름만 나오면 `change`에 담아 둔 커밋을 취소하고 이미지 설정을 다시 봅니다.

```console
$ git status --short --branch
## main
$ git revert --no-edit "$change"
[main 85121e2] Revert "웹 이미지 교체"
 Date: Thu Dec 24 20:35:43 2026 +0900
 1 file changed, 1 insertion(+), 1 deletion(-)
$ git log -3 --format='%h %s'
85121e2 Revert "웹 이미지 교체"
df207df 설명 추가
c34dbdb 웹 이미지 교체
$ git show HEAD:prod/web/deploy.yaml | grep image:
          image: example.com/web:blue
```

` Date:`는 원래 커밋이 아니라 취소 커밋을 만든 시각입니다. 내 저장소의 이미지 설정은 `blue`로 돌아왔습니다. 설명 파일은 그대로 남고 취소한 기록이 하나 더 생겼습니다.

실제 배포에서는 취소 커밋이 원격 저장소의 `main`에 들어가야 합니다. 기본 설정에서 Argo CD는 2~3분마다 Git을 확인합니다. 자동 동기화가 끝나면 내 PC에서 `argocd app history web`을 다시 실행합니다. `REVISION`에 취소 커밋 번호가 보이는지 살피고 주문이 다시 성공하는지 확인합니다.
