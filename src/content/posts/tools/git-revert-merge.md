---
title: "git revert는 왜 지난 커밋 하나에서 충돌할까"
description: "지난주 커밋 하나를 되돌리다 충돌이 나는 이유를 3-way merge로 설명하고, 충돌을 풀거나 취소하는 법과 병합 커밋을 되돌리는 법을 봅니다."
category: tools
level: 2
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "git revert Y는 Y를 base, 지금 HEAD를 ours, Y의 부모를 theirs로 두고 3-way merge를 합니다. cherry-pick은 base와 theirs를 반대로 둡니다."
  - "Y 뒤의 커밋이 Y가 바꾼 줄을 다시 고쳤다면 충돌이 납니다. git revert --abort로 시작 전으로 돌아가거나, 파일을 고친 뒤 git add와 git revert --continue로 마칩니다."
  - "병합 커밋은 -m으로 기준 부모를 골라야 되돌립니다. 그 뒤 같은 브랜치를 다시 병합해도 이미 들어갔던 커밋의 변경은 돌아오지 않으니, 다시 필요하면 되돌림 커밋을 되돌립니다."
tags: [Git, git revert, cherry-pick, 3-way merge, 병합 충돌, GitOps]
needs: [git-is-snapshots]
next: [argo-cd-gitops]
sources:
  - { t: "Git 2.98 매뉴얼: git revert", u: "https://git-scm.com/docs/git-revert/2.98.0/" }
  - { t: "Git 2.98 매뉴얼: git cherry-pick", u: "https://git-scm.com/docs/git-cherry-pick/2.98.0/" }
  - { t: "Git 2.98 소스: sequencer.c의 base와 next 고르기", u: "https://github.com/git/git/blob/v2.98.0/sequencer.c#L2424-L2446" }
  - { t: "Git 문서: 잘못된 병합을 되돌리는 법", u: "https://github.com/git/git/blob/v2.98.0/Documentation/howto/revert-a-faulty-merge.adoc" }
  - { t: "Julia Evans, How git cherry-pick and revert use 3-way merge", u: "https://jvns.ca/blog/2023/11/10/how-cherry-pick-and-revert-work/" }
---

GitOps 저장소에서 지난주에 넣은 '캐시 켜기' 커밋이 문제였습니다. 그 커밋 하나만 되돌리려고 `git revert`를 실행했는데 `CONFLICT`가 뜨고 멈춥니다. 되돌릴 커밋은 하나뿐인데 무엇과 무엇이 부딪힌 걸까요?

이 글을 따라 하면 충돌이 난 이유를 세 버전으로 나눠 읽고, 되돌리기를 취소하거나 마칠 수 있습니다. 병합 커밋을 되돌릴 때 고르는 부모도 확인합니다. 예시는 Git 2.98 기준입니다.

## 연습용 저장소에서 충돌을 만듭니다

Git을 설치한 내 PC의 Bash에서 빈 작업 폴더에 저장소를 만듭니다. 커밋 세 개를 차례로 쌓고, 되돌릴 커밋에는 `cache-on` 태그를 붙입니다. 마지막 커밋은 같은 줄의 캐시 크기를 64Mi에서 256Mi로 바꿉니다. `merge.conflictStyle`을 `diff3`로 두면 충돌 표시에 base 버전도 나옵니다.

```bash
work=$(mktemp -d) && cd "$work" &&
git init -q -b main &&
git config --local user.name app &&
git config --local user.email app@example.com &&
git config --local merge.conflictStyle diff3 &&
printf 'image: web:1.0\nreplicas: 2\n' > values.yaml &&
git add values.yaml && git commit -qm '처음 설정' &&
echo 'cacheSize: 64Mi' >> values.yaml &&
git commit -qam '캐시 켜기' && git tag cache-on &&
printf 'image: web:1.0\nreplicas: 2\ncacheSize: 256Mi\n' > values.yaml &&
git commit -qam '캐시 크기 늘리기' &&
git log --format=%s
```

마지막에 커밋 제목 세 줄이 최근 것부터 나오지 않았다면 어느 단계가 실패한 것이니 멈춥니다.

내 PC의 같은 셸에서 `cache-on`을 되돌립니다. 아래 메시지는 [Git 2.98 소스](https://github.com/git/git/blob/v2.98.0/sequencer.c#L560-L567)의 문구를 따른 예시이고, 커밋 번호는 실행할 때마다 다릅니다.

```console
$ git revert --no-edit cache-on
Auto-merging values.yaml
CONFLICT (content): Merge conflict in values.yaml
error: could not revert 4b2e9a1... 캐시 켜기
hint: After resolving the conflicts, mark them with
hint: "git add/rm <pathspec>", then run
hint: "git revert --continue".
hint: You can instead skip this commit with "git revert --skip".
hint: To abort and get back to the state before "git revert",
hint: run "git revert --abort".
hint: Disable this message with "git config set --global advice.mergeConflict false"
```

`Auto-merging`은 Git이 이 파일을 합치려 했다는 뜻입니다. 되돌리기는 diff를 거꾸로 붙이는 일이 아니라 병합입니다.

## revert는 cherry-pick을 거꾸로 한 병합입니다

3-way merge는 기준 버전인 base와 두 버전을 견주어 합치는 방식입니다. base에서 두 쪽이 각각 무엇을 바꿨는지 구합니다. 브랜치 병합에서는 두 브랜치의 공통 조상이 base입니다. 한쪽만 바꾼 줄은 그 변경을 받고, 두 쪽이 같은 줄을 다르게 바꿨으면 충돌로 남깁니다. 지금 내 브랜치 쪽을 ours, 가져오는 쪽을 theirs라고 부릅니다.

`git cherry-pick Y`는 다른 브랜치의 커밋 Y가 만든 변경을 지금 브랜치에 한 번 더 만듭니다. [sequencer.c](https://github.com/git/git/blob/v2.98.0/sequencer.c#L2424-L2446)를 보면 cherry-pick과 revert는 같은 함수를 쓰고 base와 theirs만 바꿔 넣습니다.

```compare
title: 같은 커밋 Y를 두고 base와 theirs가 뒤바뀝니다
panels:
  - t: git cherry-pick Y
    tone: blue
    list:
      - "base: Y의 부모"
      - "ours: 지금 HEAD"
      - "theirs: Y"
    note: 부모에서 Y로 가는 변경을 HEAD에 더합니다
  - t: git revert Y
    tone: orange
    list:
      - "base: Y"
      - "ours: 지금 HEAD"
      - "theirs: Y의 부모"
    note: Y에서 부모로 돌아가는 변경을 HEAD에 더합니다
```

이 저장소에 대입해 봅니다. base인 '캐시 켜기'에는 `cacheSize: 64Mi`가 있습니다. theirs인 '처음 설정'에는 이 줄이 없고, ours인 HEAD에서는 `256Mi`로 바뀌었습니다. 두 쪽이 같은 줄을 다르게 바꿨으니 Git은 고르지 않고 멈춥니다. 되돌릴 커밋 뒤에 그 줄 근처를 고친 커밋이 없었다면 보통 충돌 없이 끝납니다.

[`git rebase`](https://git-scm.com/docs/git-rebase/2.98.0/)도 커밋마다 cherry-pick을 하는 것과 비슷하게 동작합니다. 그래서 rebase에서도 같은 이유로 충돌이 납니다.

## 충돌한 파일에서 세 버전을 읽습니다

내 PC의 같은 셸에서 상태를 봅니다. 출력은 Git 2.98 소스의 `git status` 문구를 따른 예시입니다.

```console
$ git status
On branch main
You are currently reverting commit 4b2e9a1.
  (fix conflicts and run "git revert --continue")
  (use "git revert --skip" to skip this patch)
  (use "git revert --abort" to cancel the revert operation)

Unmerged paths:
  (use "git restore --staged <file>..." to unstage)
  (use "git add <file>..." to mark resolution)
	both modified:   values.yaml

no changes added to commit (use "git add" and/or "git commit -a")
```

`both modified`는 ours와 theirs가 모두 이 파일을 바꿨다는 뜻입니다. 같은 셸에서 파일을 엽니다. 충돌 표시의 이름은 sequencer.c가 붙이는 이름표 형식을 따랐습니다.

```console
$ cat values.yaml
image: web:1.0
replicas: 2
<<<<<<< HEAD
cacheSize: 256Mi
||||||| 4b2e9a1 (캐시 켜기)
cacheSize: 64Mi
=======
>>>>>>> parent of 4b2e9a1 (캐시 켜기)
```

`<<<<<<< HEAD` 아래가 ours, `|||||||` 아래가 base인 되돌릴 커밋, `=======` 아래가 theirs인 그 부모입니다. theirs 칸이 비어 있으니 부모 버전에는 이 줄이 없었습니다.

## 취소하거나, 고쳐서 마칩니다

결정을 미루려면 같은 셸에서 `git revert --abort`로 시작 전으로 돌아갑니다. 출력은 Git 매뉴얼의 동작을 따른 예시입니다.

```console
$ git revert --abort
$ git status --short
$ cat values.yaml
image: web:1.0
replicas: 2
cacheSize: 256Mi
```

`git status --short`에 아무것도 나오지 않으니 작업 중인 변경도 없습니다.

이번에는 캐시를 끄기로 하고 끝까지 갑니다. 같은 셸에서 다시 되돌리기를 시작해 같은 충돌을 만듭니다. 파일에서 캐시 줄을 뺀 뒤 `git add`로 해결했다고 표시합니다. `--continue`에 `--no-edit`를 붙이면 편집기를 열지 않고 기본 메시지로 커밋합니다.

```console
$ git revert --no-edit cache-on
...
$ printf 'image: web:1.0\nreplicas: 2\n' > values.yaml
$ git add values.yaml
$ git revert --no-edit --continue
[main 9d1c7e3] Revert "캐시 켜기"
 1 file changed, 1 deletion(-)
$ git log --format=%s
Revert "캐시 켜기"
캐시 크기 늘리기
캐시 켜기
처음 설정
```

이력은 그대로 두고 되돌린 커밋이 하나 더 생겼습니다. 실제 GitOps 저장소라면 이 커밋을 원격 저장소에 올려야 [Argo CD](/posts/argo-cd-gitops/)가 가져갑니다.

## 병합 커밋은 기준 부모를 골라야 합니다

병합 커밋은 부모가 둘입니다. 어느 부모를 기준으로 되돌릴지 정해야 하므로 `-m`이 필요합니다. 내 PC의 같은 셸에서 `timeout` 브랜치를 만들어 `main`에 병합합니다.

```bash
git switch -q -c timeout &&
echo 'timeout: 30s' >> values.yaml &&
git commit -qam '타임아웃 30초' &&
git switch -q main &&
git merge -q --no-ff --no-edit timeout
```

같은 셸에서 병합 커밋을 그냥 되돌리려 하면 거절됩니다. 메시지는 sequencer.c와 builtin/revert.c의 문구를 따른 예시입니다.

```console
$ git revert --no-edit HEAD
error: commit 3d69492fa09fd929fe5ad0260d219785a58e2da3 is a merge but no -m option was given.
fatal: revert failed
$ git show -s --format='%p %s' HEAD
9d1c7e3 3b8e0f4 Merge branch 'timeout'
```

`%p`는 부모 커밋 번호를 순서대로 보여 줍니다. `git merge`를 실행할 때 있던 브랜치인 `main`이 첫째 부모입니다.

```map
title: 병합 커밋의 두 부모
size: [10, 5]
nodes:
  - { id: p1, x: 0, y: 0, w: 3.6, h: 1.6, t: 부모 1, d: "main 9d1c7e3", tone: blue }
  - { id: p2, x: 0, y: 3.4, w: 3.6, h: 1.6, t: 부모 2, d: "timeout 3b8e0f4" }
  - { id: m, x: 6.4, y: 1.7, w: 3.6, h: 1.6, t: 병합 커밋, d: "3d69492", tone: ink }
edges:
  - { from: p1, to: m, tone: blue }
  - { from: p2, to: m }
foot: "-m 1이면 부모 1과 병합 커밋 사이의 차이를 거꾸로 적용합니다."
```

`-m 1`로 `main` 쪽을 기준으로 삼으면 병합이 들여온 변경만 빠집니다. 같은 셸에서 되돌리고 파일을 확인합니다. 출력은 Git 매뉴얼 형식의 예시입니다.

```console
$ git revert --no-edit -m 1 HEAD
[main 5a8f3c2] Revert "Merge branch 'timeout'"
 1 file changed, 1 deletion(-)
$ cat values.yaml
image: web:1.0
replicas: 2
```

> [!WARNING]
> 병합을 되돌려도 병합했다는 이력은 남습니다. [git-revert 매뉴얼](https://git-scm.com/docs/git-revert/2.98.0/)에 따르면 이후의 병합은 되돌린 병합에 이미 들어간 커밋을 다시 가져오지 않습니다. `timeout`을 고쳐 다시 병합해도 '타임아웃 30초'의 변경은 돌아오지 않습니다.

그 변경이 다시 필요하면 되돌림 커밋을 되돌립니다. Git 2.43부터는 이때 제목이 `Reapply`로 시작합니다. 내 PC의 같은 셸에서 실행합니다.

```console
$ git revert --no-edit HEAD
[main b3e7d94] Reapply "Merge branch 'timeout'"
 1 file changed, 1 insertion(+)
$ tail -n 1 values.yaml
timeout: 30s
```

실습이 끝나면 같은 셸에서 `cd / && rm -rf -- "$work"`로 연습용 폴더를 지웁니다. Git이 저장한 객체 파일은 읽기 전용이라 `-f`가 없으면 파일마다 지울지 묻습니다.
