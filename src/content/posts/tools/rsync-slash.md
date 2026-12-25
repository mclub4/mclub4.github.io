---
title: "rsync 원본 경로 끝의 / 하나가 뭘 바꿀까"
description: "배포 뒤 app 안에 app이 또 생긴 이유를 찾고, rsync 미리보기로 복사할 경로와 지워질 파일을 확인합니다."
category: tools
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "대상 폴더 `site/app/`이 이미 있으면 `rsync -r app site/app/`은 `site/app/app/`에 파일을 복사합니다."
  - "원본 끝에 `/`를 붙인 `rsync -r app/ site/app/`은 `app` 안의 내용을 `site/app/`에 바로 복사합니다."
  - "원본 끝의 `/`에 따라 `--delete`의 삭제 범위도 달라지니 미리보기에서 `*deleting`이 붙은 경로를 확인합니다."
tags: [rsync, 파일 복사, 슬래시, 심볼릭 링크, "--delete"]
needs: [directories, file-links]
next: [backup-restore]
sources:
  - { t: "rsync 프로젝트의 안정판과 지원 범위", u: "https://download.samba.org/pub/unpacked/rsync/rsync-web/security.html" }
  - { t: "rsync 3.5.2 매뉴얼, Usage와 Options", u: "https://raw.githubusercontent.com/RsyncProject/rsync/v3.5.2/rsync.1.md" }
  - { t: "rsync 3.5.2 소스, 변경 표시와 링크 경로를 출력하는 log.c", u: "https://raw.githubusercontent.com/RsyncProject/rsync/v3.5.2/log.c" }
  - { t: "POSIX 매뉴얼, ls의 -1과 -F", u: "https://man7.org/linux/man-pages/man1/ls.1p.html" }
---

새 홈페이지를 배포했는데 첫 화면이 열리지 않습니다. 웹 서버가 찾는 파일은 `site/app/index.html`입니다. 복사한 파일을 찾아보니 `site/app/app/index.html`에 있습니다. `app` 폴더 안에 `app`이 하나 더 생겼습니다.

## 파일이 어느 폴더에 들어갈까

`rsync`는 원본과 대상을 비교해 파일을 복사하는 도구입니다. 배포 전으로 돌아가 봅니다. 원본 폴더 `app`에는 첫 화면으로 쓸 `index.html`이 있습니다. 대상 폴더 `site/app`에는 따로 관리하는 공지 페이지 `notice.html`만 있습니다.

rsync 3.5.2가 설치된 리눅스 PC의 Bash에서 임시 작업 폴더를 만듭니다. 파일 위치만 확인할 테니 `touch`로 빈 파일 두 개를 준비합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
mkdir -p app site/app &&
touch app/index.html site/app/notice.html
```

`-r`은 하위 폴더까지 복사하는 옵션입니다. `--dry-run`을 붙이면 파일을 바꾸지 않고 어떤 일이 일어날지 미리 볼 수 있습니다. `--itemize-changes`는 바뀔 항목을 한 줄씩 보여 줍니다.

같은 PC의 작업 폴더에서 먼저 원본에 `app`을 쓰고, 두 번째에는 끝에 `/`를 붙입니다. 아래는 rsync(1) 매뉴얼의 출력 형식을 따른 예시입니다.

```console
$ rsync -r --dry-run --itemize-changes app site/app/
cd+++++++++ app/
>f+++++++++ app/index.html
$ rsync -r --dry-run --itemize-changes app/ site/app/
>f+++++++++ index.html
```

`+`가 줄지어 있으면 새로 만들 항목입니다. 여기서 `cd`는 폴더를 만들고 `>f`는 일반 파일을 복사한다는 표시입니다.

실제로 파일이 놓일 곳을 찾으려면 출력에 나온 경로 앞에 **대상 경로**를 붙여 봅니다. 첫 명령에서는 `site/app/` 뒤에 `app/index.html`이 붙습니다. 둘째 명령에서는 `index.html`만 붙습니다.

```compare
title: 이미 있는 site/app/에 rsync -r로 복사할 때
panels:
  - t: 원본이 app
    tone: orange
    code: |
      site/app/
      ├── app/
      │   └── index.html
      └── notice.html
  - t: 원본이 app/
    tone: green
    code: |
      site/app/
      ├── index.html
      └── notice.html
```

원본에 `app`을 쓰면 rsync는 폴더 이름까지 복사합니다. `app/`을 쓰면 그 안의 내용부터 복사합니다. 여기서 **대상 경로** 끝의 `/`만 떼면 어떻게 될까요? `site/app` 폴더가 이미 있으니 복사 위치는 그림과 같습니다.

## 공지 페이지는 언제 지워질까

`--delete`를 붙이면 rsync는 원본과 내용을 맞출 폴더 안에서 대상에만 있는 파일을 지웁니다. 여기서는 삭제 대상에서 따로 빼 둔 파일이 없습니다.

같은 PC의 작업 폴더에서 두 명령에 `--delete`를 더해 미리 봅니다. 출력은 rsync(1) 매뉴얼과 rsync 3.5.2 소스의 형식을 따른 예시입니다.

```console
$ rsync -r --dry-run --itemize-changes --delete app site/app/
cd+++++++++ app/
>f+++++++++ app/index.html
$ rsync -r --dry-run --itemize-changes --delete app/ site/app/
*deleting   notice.html
>f+++++++++ index.html
```

첫 명령에서 원본 `app`과 짝을 이루는 폴더는 `site/app/app`입니다. `notice.html`은 그보다 한 단계 위에 있으니 삭제 범위 밖입니다.

둘째 명령에서는 원본 `app`과 `site/app`의 내용을 맞춥니다. 대상에는 `notice.html`이 있는데 원본에는 없습니다. 그래서 **`*deleting`** 옆에 공지 페이지가 나옵니다. 아직 미리보기라 파일은 그대로 있습니다.

> [!WARNING]
> 이미 `site/app/app`이 생겼다면 원본 끝에 `/`를 붙여 다시 복사해도 기존 폴더는 남습니다. 그 폴더만 지우려고 `--delete`를 붙이면 공지 페이지까지 지워집니다.

## 링크를 복사할까, 파일을 복사할까

첫 화면을 `start.html`이라는 이름으로도 열 수 있게 해 봅니다. 같은 PC의 작업 폴더에서 `index.html`을 가리키는 [심볼릭 링크](/posts/file-links/)를 만듭니다.

```bash
ln -s index.html app/start.html
```

작업 폴더에서 `-r`만 쓰면 rsync는 원본 폴더 안의 심볼릭 링크를 건너뛰고 아래 줄을 남깁니다. [rsync 3.5.2 소스](https://github.com/RsyncProject/rsync/blob/v3.5.2/generator.c#L2150-L2155)의 메시지 형식을 따른 예시입니다.

```console
$ rsync -r --dry-run app/ site/app/
skipping non-regular file "start.html"
```

대문자 `-L`을 더하면 링크를 따라가서 파일을 복사합니다. 소문자 `-l`을 더하면 링크에 적힌 경로를 그대로 써서 링크를 만듭니다.

공지 페이지를 남기기 위해 `--delete`는 뺍니다. 같은 PC의 작업 폴더에서 두 경우를 미리 봅니다. 출력은 rsync(1) 매뉴얼과 rsync 3.5.2 소스의 형식을 따른 예시입니다.

```console
$ rsync -rL --dry-run --itemize-changes app/ site/app/
>f+++++++++ index.html
>f+++++++++ start.html
$ rsync -rl --dry-run --itemize-changes app/ site/app/
>f+++++++++ index.html
cL+++++++++ start.html -> index.html
```

첫 명령에서는 `start.html` 앞에도 `>f`가 붙습니다. 일반 파일이 두 개라서 나중에 대상에서 `index.html`만 고치면 `start.html`에는 예전 내용이 남습니다.

둘째 명령에서 `cL`은 새 링크를 뜻합니다. 화살표 오른쪽에는 링크가 가리킬 `index.html`이 보입니다. 두 이름으로 같은 파일을 열려면 이쪽이 맞습니다.

같은 PC의 임시 작업 폴더에서 둘째 명령의 `--dry-run`을 빼고 복사합니다. 이어서 `ls -1F`로 대상 폴더를 확인합니다. 아래는 rsync(1)과 POSIX `ls` 매뉴얼의 형식을 따른 예시입니다.

```console
$ rsync -rl --itemize-changes app/ site/app/
>f+++++++++ index.html
cL+++++++++ start.html -> index.html
$ ls -1F site/app/
index.html
notice.html
start.html@
```

`ls -1F`는 이름을 한 줄에 하나씩 보여 주고 폴더 뒤에 `/`, 심볼릭 링크 뒤에 `@`를 붙입니다. `site/app/` 바로 아래에 `index.html`이 있고 공지 페이지도 남았습니다. `start.html` 끝에는 링크 표시가 붙었습니다.
