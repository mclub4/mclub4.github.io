---
title: "Git은 차이가 아니라 스냅샷을 저장합니다"
description: "음료 하나만 바꾼 메뉴를 Git이 어떻게 저장하는지 .git 안을 열어 보고, 실수로 되돌린 커밋을 찾습니다."
category: tools
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "커밋은 그때 Git에 기록한 폴더 전체의 모습인 스냅샷을 가리킵니다. 내용이 그대로인 파일은 다시 저장하지 않습니다."
  - "reset을 실행한 저장소의 reflog에 이전 커밋 번호가 남아 있다면 그 커밋에 새 브랜치를 만들 수 있습니다."
tags: [Git, 스냅샷, git reset, reflog, 브랜치]
needs: []
next: [github-actions, argo-cd-gitops, secret-leak-response]
sources:
  - { t: "Git 매뉴얼: 커밋과 파일을 저장하는 방식", u: "https://git-scm.com/docs/gitdatamodel/2.98.0/" }
  - { t: "Git 파일 형식: pack과 델타 압축", u: "https://git-scm.com/docs/gitformat-pack/2.98.0/" }
  - { t: "Git 매뉴얼: git reset", u: "https://git-scm.com/docs/git-reset/2.98.0/" }
  - { t: "Git 매뉴얼: reflog 기록과 만료 기준", u: "https://git-scm.com/docs/git-reflog/2.98.0/" }
  - { t: "Git 매뉴얼: 커밋할 파일과 작성자 정보", u: "https://git-scm.com/docs/git-commit/2.98.0/" }
---

메뉴판에서 차를 커피로 바꾸고 Git에 저장했습니다. 그런데 실수로 한 단계 전으로 되돌렸더니 메뉴판에 다시 차가 나옵니다. 기록을 열어 봐도 커피로 바꾼 내역이 없습니다. 커피 메뉴를 다시 써야 할까요?

## 음료만 바꾸면 음식도 다시 저장할까

음식은 전에 저장한 내용을 그대로 씁니다. 음료와 음식을 따로 적고 두 파일을 함께 저장해 봅니다. 이렇게 한 번에 남긴 기록을 커밋이라고 합니다.

Git을 설치한 내 PC의 Bash에서 빈 연습용 저장소를 만듭니다. 예시는 Git 2.98 기준입니다. Git 2.44 미만이면 `--ref-format` 옵션을 뺍니다. 이후 명령도 같은 터미널에서 차례로 실행합니다.

```console
$ work=$(mktemp -d) || exit 1
$ cd "$work" || exit 1
$ git init -q -b main --ref-format=files --object-format=sha1 || exit 1
```

커밋에는 작성자 이름과 이메일이 들어갑니다. 내 PC의 연습용 저장소에만 예시 값을 설정하고 확인합니다. 출력은 Git 매뉴얼의 형식을 따랐습니다.

```console
$ git config --local user.name app
$ git config --local user.email app@example.com
$ git config --local user.name
app
$ git config --local user.email
app@example.com
```

`git add`는 파일의 현재 내용을 다음 커밋에 넣도록 준비합니다. `git commit`은 준비한 내용을 기록합니다. 내 PC의 연습용 저장소에서 첫 메뉴를 기록합니다.

```console
$ echo tea > drink.txt
$ echo cake > food.txt
$ git add drink.txt food.txt
$ git commit -qm '메뉴 작성'
```

내 PC의 연습용 저장소에서 편집기로 `drink.txt`의 `tea`를 `coffee`로 바꿉니다. 마지막 줄바꿈은 남겨 둡니다. 이번에는 음료만 준비해 커밋하고 기록을 봅니다. 출력은 Git 매뉴얼 형식에 맞춘 예시입니다.

```console
$ git add drink.txt
$ git commit -qm '커피로 변경'
$ git log --oneline --no-decorate
a655bf0 커피로 변경
33410fd 메뉴 작성
```

맨 위가 가장 최근 커밋입니다. 앞에 붙은 `a655bf0`은 Git이 커밋을 구별하는 번호의 앞부분입니다. 커밋 번호는 실행할 때마다 달라질 수 있습니다. `HEAD`는 현재 커밋을 가리킵니다.

Git은 저장소 안의 `.git` 폴더에 기록을 보관합니다. `git cat-file`의 `-t`는 자료의 종류를, `-p`는 내용을 보여 줍니다. 내 PC에서 현재 커밋을 읽어 봅니다. 출력은 Git 데이터 모델 문서의 형식을 따랐습니다.

```console
$ git cat-file -t HEAD
commit
$ git cat-file -p HEAD
tree 62ffe8cd6570374aafe9d3ff6f977aa7c688ae5a
parent 33410fd0d9c8a79e70134d1769add5ac87b41b05
...

커피로 변경
```

`parent`는 바로 앞 커밋입니다. `tree`는 폴더 안의 파일과 하위 폴더를 이름과 번호로 적어 둔 목록입니다. 내 PC에서 `HEAD^{tree}`로 그 목록을 열고 `HEAD:drink.txt`로 음료를 읽습니다. 출력은 Git 데이터 모델 문서의 형식을 따랐습니다.

```console
$ git cat-file -t 'HEAD^{tree}'
tree
$ git cat-file -p 'HEAD^{tree}'
100644 blob 32e1a738d6860b81d732b8f652f2bc2426da2e5b	drink.txt
100644 blob 8b9b4845e11fb1dc50bf86df516a2cb4931496e4	food.txt
$ git cat-file -t HEAD:drink.txt
blob
$ git cat-file -p HEAD:drink.txt
coffee
```

`blob`에는 파일 내용만 들어 있습니다. `drink.txt`라는 이름은 한 단계 위인 `tree`에 있습니다.

음료만 고쳤는데도 목록에 **음식 파일까지** 나옵니다. `HEAD~1`은 바로 앞 커밋을 가리킵니다. 내 PC에서 첫 커밋의 목록도 열어 봅니다. 출력은 같은 문서의 형식을 따랐습니다.

```console
$ git cat-file -p 'HEAD~1^{tree}'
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

브랜치는 커밋 하나를 가리키는 이름입니다. 방금 만든 저장소에서 `main` 브랜치의 커밋 번호는 작은 파일 하나에 들어 있습니다. 내 PC에서 `main` 파일을 읽습니다. 출력은 Git 데이터 모델 문서의 형식을 따른 예시입니다.

```console
$ cat .git/refs/heads/main
a655bf04343f99405b5ef7d7af895220922eb72c
```

앞에서 본 `a655bf0`으로 시작합니다. 새 브랜치를 만들 때도 메뉴 파일을 복사할 필요가 없습니다.

> [!WARNING]
> 아래 명령은 연습용 저장소에서만 실행합니다. `--hard`는 작업 중인 파일도 덮어씁니다. 커밋하지 않은 수정 내용은 커밋 기록에서 찾을 수 없습니다.

내 PC에서 연습용 폴더가 맞는지 확인합니다. `git status --short`로 변경 사항을 확인합니다. 출력이 없을 때만 `git reset --hard`를 실행해 첫 메뉴로 돌아갑니다. 출력 예시는 Git 공식 입문서 형식을 따릅니다.

```console
$ [ "$PWD" = "$work" ] || exit 1
$ changes=$(git status --short) || exit 1
$ [ -z "$changes" ] || exit 1
$ git reset --hard HEAD~1
HEAD is now at 33410fd 메뉴 작성
$ git log --oneline --no-decorate
33410fd 메뉴 작성
```

`git log`는 현재 커밋부터 부모를 따라 과거로 거슬러 올라갑니다. 이제 `main`이 첫 커밋을 가리키니 그 뒤에 만든 커밋은 보이지 않습니다.

## 커피 메뉴를 다시 꺼내 봅니다

`reflog`는 `HEAD`나 브랜치가 어떤 커밋을 가리켰는지 보여 주는 기록입니다. 이 기록은 다른 곳에 저장소를 복제해도 따라가지 않습니다. 내 PC에서 `reset`을 실행한 바로 그 저장소의 `HEAD` 기록을 봅니다. 출력은 Git 공식 입문서의 형식을 따랐습니다.

```console
$ git reflog --no-decorate
33410fd HEAD@{0}: reset: moving to HEAD~1
a655bf0 HEAD@{1}: commit: 커피로 변경
33410fd HEAD@{2}: commit (initial): 메뉴 작성
```

맨 위는 되돌린 뒤의 기록입니다. 이 예시에서는 바로 아래 `HEAD@{1}`이 되돌리기 직전의 커밋입니다. 내 PC에서 음료를 확인하고 그 커밋에 `rescue` 브랜치를 만듭니다. 출력은 Git 매뉴얼 형식에 맞춘 예시입니다.

```console
$ git show 'HEAD@{1}:drink.txt'
coffee
$ git branch rescue 'HEAD@{1}'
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

별표가 붙은 `main`이 지금 작업 중인 브랜치입니다. 폴더에 있는 파일도 아직 첫 메뉴 그대로입니다. 내 PC에서 `rescue`로 전환하기 전후에 음료를 확인합니다. 출력 예시는 Git 매뉴얼의 형식을 따릅니다.

```console
$ cat drink.txt
tea
$ git switch rescue
Switched to branch 'rescue'
$ cat drink.txt
coffee
```

> [!NOTE]
> `reflog`도 시간이 지나면 정리됩니다. Git 2.98의 기본 설정에서는 90일이 지난 항목이 정리 대상입니다. 브랜치의 현재 커밋에서 부모를 따라가도 닿지 않는 커밋의 기록은 30일 뒤부터 정리할 수 있습니다. Git 2.50~2.56에서는 [두 기본값이 뒤바뀌어](https://github.com/git/git/blob/v2.98.0/Documentation/RelNotes/2.98.0.adoc) 모든 항목이 30일 뒤부터 정리 대상입니다. 그전에도 복구가 보장되지는 않습니다.
