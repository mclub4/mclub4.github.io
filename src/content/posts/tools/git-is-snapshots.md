---
title: "Git은 차이가 아니라 스냅샷을 저장합니다"
description: "음료 하나만 바꾼 메뉴를 Git이 어떻게 저장하는지 .git 안을 열어 보고, 실수로 되돌린 커밋을 찾습니다."
category: tools
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "커밋은 그때 Git에 기록한 폴더 전체를 가리킵니다. 내용이 같은 파일은 여러 커밋이 함께 씁니다."
  - "실수로 reset을 해서 커밋이 안 보이면 git reflog에서 커밋 번호를 찾아 새 브랜치를 만듭니다."
tags: [Git, 스냅샷, git reset, reflog, 브랜치]
needs: []
next: [github-actions, argo-cd-gitops]
sources:
  - { t: "Git 매뉴얼: 커밋과 파일을 저장하는 방식", u: "https://git-scm.com/docs/gitdatamodel" }
  - { t: "Git 파일 형식: pack과 델타 압축", u: "https://git-scm.com/docs/gitformat-pack" }
  - { t: "Git 매뉴얼: git reset", u: "https://git-scm.com/docs/git-reset" }
  - { t: "Git 매뉴얼: reflog 기록과 만료 기준", u: "https://git-scm.com/docs/git-reflog" }
  - { t: "GitHub 문서: 저장소에서 민감한 정보 삭제하기", u: "https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository" }
---

메뉴판에서 차를 커피로 바꾸고 Git에 저장했습니다. 그런데 실수로 `git reset --hard HEAD~1`을 쳤더니 메뉴판에 다시 차가 나옵니다. 기록을 열어 봐도 커피로 바꾼 내역이 없습니다. 커피 메뉴를 다시 써야 할까요?

## 음료만 바꾸면 음식도 다시 저장할까

빈 폴더에 Git 저장소를 만듭니다. 음료와 음식을 따로 적고 두 파일을 함께 저장합니다. 이렇게 한 번에 남긴 기록을 커밋이라고 합니다. 두 번째 커밋에서는 음료만 바꿉니다.

```console
$ git init -q -b main
$ echo tea > drink.txt
$ echo cake > food.txt
$ git add drink.txt food.txt
$ git commit -qm '메뉴 작성'
$ echo coffee > drink.txt
$ git commit -qam '커피로 변경'
$ git log --oneline
a655bf0 커피로 변경
33410fd 메뉴 작성
```

맨 위가 가장 최근 커밋입니다. 앞에 붙은 `a655bf0`은 Git이 커밋을 구별하는 번호의 앞부분입니다. 직접 해 보면 번호가 다르니 자기 화면에 나온 번호를 씁니다.

Git은 저장소 안의 `.git` 폴더에 기록을 보관합니다. `git cat-file`로 그 안에 든 자료를 읽어 봅니다. `-t`는 종류를, `-p`는 내용을 보여 줍니다.

```console
$ git cat-file -t a655bf0
commit
$ git cat-file -p a655bf0
tree 62ffe8cd6570374aafe9d3ff6f977aa7c688ae5a
parent 33410fd0d9c8a79e70134d1769add5ac87b41b05
...

커피로 변경
```

`parent`는 바로 앞 커밋입니다. `tree`는 폴더 안의 파일과 하위 폴더를 이름과 번호로 적어 둔 목록입니다. 첫 줄의 번호를 따라가 봅니다.

```console
$ git cat-file -t 62ffe8c
tree
$ git cat-file -p 62ffe8c
100644 blob 32e1a738d6860b81d732b8f652f2bc2426da2e5b	drink.txt
100644 blob 8b9b4845e11fb1dc50bf86df516a2cb4931496e4	food.txt
$ git cat-file -t 32e1a73
blob
$ git cat-file -p 32e1a73
coffee
```

`blob`에는 파일 내용만 들어 있습니다. `drink.txt`라는 이름은 한 단계 위인 `tree`에 있습니다.

음료만 고쳤는데도 목록에 **음식 파일까지** 나옵니다. 첫 커밋의 목록과 견줘 봅니다. 번호 뒤에 `^{tree}`를 붙이면 그 커밋의 목록을 바로 볼 수 있습니다.

```console
$ git cat-file -p '33410fd^{tree}'
100644 blob a01ebc374d00a6e64f55100ae31cf6aef8858f10	drink.txt
100644 blob 8b9b4845e11fb1dc50bf86df516a2cb4931496e4	food.txt
```

```map
title: 두 메뉴가 함께 쓰는 케이크 한 줄
size: [10, 8]
nodes:
  - { id: first, x: 1, y: 0, w: 3, h: 1.6, t: 메뉴 작성, d: 33410fd }
  - { id: second, x: 6, y: 0, w: 3, h: 1.6, t: 커피로 변경, d: a655bf0, tone: blue }
  - { id: old, x: 1, y: 3, w: 3, h: 1.6, t: tree, d: 47c1181 }
  - { id: new, x: 6, y: 3, w: 3, h: 1.6, t: tree, d: 62ffe8c, tone: blue }
  - { id: tea, x: 0, y: 6.3, w: 2.6, h: 1.7, t: tea, d: a01ebc3 }
  - { id: cake, x: 3.7, y: 6.3, w: 2.6, h: 1.7, t: cake, d: 8b9b484, tone: green }
  - { id: coffee, x: 7.4, y: 6.3, w: 2.6, h: 1.7, t: coffee, d: 32e1a73, tone: blue }
edges:
  - { from: first, to: old }
  - { from: second, to: new }
  - { from: old, to: tea }
  - { from: old, to: cake, tone: green }
  - { from: new, to: cake, tone: green }
  - { from: new, to: coffee }
```

두 목록에서 `food.txt`의 번호는 똑같이 `8b9b484`로 시작합니다. 케이크 한 줄은 한 번만 저장하고 두 목록에 같은 번호를 적었습니다.

커밋할 때 Git이 기록한 폴더 전체의 모습을 **스냅샷**이라고 합니다. 그래서 두 번째 메뉴는 그 커밋의 목록만 따라가면 읽을 수 있습니다. 첫 메뉴를 꺼내서 차를 지우고 커피를 넣을 필요가 없습니다.

디스크 공간을 아낄 때는 차이도 씁니다. Git은 여러 자료를 `pack`이라는 파일 하나로 묶습니다. 이때 내용이 비슷하면 하나를 기준으로 삼고 다른 하나는 차이만 저장하기도 합니다.

## 커밋이 사라진 것처럼 보이는 이유

브랜치는 커밋 하나를 가리키는 이름입니다. 방금 만든 저장소에서 `main`은 작은 파일 하나입니다.

```console
$ cat .git/refs/heads/main
a655bf04343f99405b5ef7d7af895220922eb72c
```

커피로 바꾼 커밋 번호가 적혀 있습니다. 새 브랜치를 만들 때도 파일을 전부 복사할 필요 없이 번호만 기록하면 됩니다. 그래서 큰 저장소에서도 브랜치를 만드는 일은 빠릅니다.

> [!WARNING]
> 아래 명령은 연습용 저장소에서만 실행하세요. `--hard`는 작업 중인 파일도 덮어씁니다. 커밋하지 않은 수정 내용은 커밋 기록에서 찾을 수 없습니다.

`HEAD`는 지금 작업 중인 커밋을, `HEAD~1`은 그 부모 커밋을 가리킵니다. 첫 메뉴로 돌아가 봅니다.

```console
$ git reset --hard HEAD~1
HEAD is now at 33410fd 메뉴 작성
$ git log --oneline
33410fd 메뉴 작성
```

`git log`는 현재 커밋부터 부모를 따라 과거로 거슬러 올라갑니다. 이제 `main`이 첫 커밋을 가리키니 그 뒤에 만든 커밋은 보이지 않습니다.

## 커피 메뉴를 다시 꺼내 봅니다

Git은 `HEAD`나 브랜치가 가리키는 커밋이 바뀔 때마다 그 내역을 따로 적어 둡니다. 이 기록이 `reflog`입니다. 먼저 이 저장소의 `HEAD` 기록을 봅니다.

```console
$ git reflog --no-decorate
33410fd HEAD@{0}: reset: moving to HEAD~1
a655bf0 HEAD@{1}: commit: 커피로 변경
33410fd HEAD@{2}: commit (initial): 메뉴 작성
```

맨 위는 되돌린 뒤의 기록입니다. 바로 아래 줄에 찾던 번호가 있습니다. 음료부터 확인하고 그 커밋에 `rescue`라는 이름을 붙입니다.

```console
$ git show a655bf0:drink.txt
coffee
$ git branch rescue a655bf0
$ git branch -v
* main   33410fd 메뉴 작성
  rescue a655bf0 커피로 변경
```

```compare
title: 브랜치를 만든 뒤 각 메뉴에서 보이는 파일
panels:
  - t: main
    sub: 33410fd
    list:
      - drink.txt → tea
      - food.txt → cake
  - t: rescue
    sub: a655bf0
    tone: green
    list:
      - drink.txt → coffee
      - food.txt → cake
```

별표가 붙은 `main`이 지금 작업 중인 브랜치입니다. 폴더에 있는 파일도 아직 첫 메뉴 그대로입니다. `rescue`로 옮겨 가면 커피가 나옵니다.

```console
$ cat drink.txt
tea
$ git switch rescue
Switched to branch 'rescue'
$ cat drink.txt
coffee
```

`git rebase`로 작업의 출발점을 바꿨을 때도 이전 커밋을 찾을 수 있습니다. Git은 새 출발점에 변경 내용을 차례로 적용해 새 커밋을 만듭니다. 이때 원래 브랜치가 가리키던 번호는 그 브랜치의 `reflog`에서 찾습니다.

기본 설정에서는 `reflog`에 남긴 지 90일이 지난 항목이 정리 대상입니다. 그 브랜치가 지금 가리키는 커밋에서 부모 커밋을 따라가 봅니다. 이렇게 해도 닿지 않는 커밋은 기록을 정리하는 시점이 더 이릅니다. 이런 커밋의 기록은 30일이 지나면 정리할 수 있습니다. 그때까지 복구를 보장한다는 뜻은 아닙니다.

Git 2.50부터 2.56까지는 두 기간이 뒤바뀐 버그가 있습니다. 이 버전에서는 모든 기록이 30일만 지나도 정리 대상이 됩니다. [2.98에서 고쳤습니다](https://github.com/git/git/blob/v2.98.0/Documentation/RelNotes/2.98.0.adoc).

> [!WARNING]
> 비밀번호를 커밋했다면 다음 커밋에서 그 줄을 지워도 예전 스냅샷에 남습니다. 저장소를 공유했다면 비밀번호부터 바꾸세요.
