---
title: "정전 뒤 ext4가 복구를 마쳤는데 왜 파일이 비었을까"
description: "빈 파일을 만들고 나중에 점검 결과를 쓰는 예로, ext4가 부팅 중에 어떤 기록을 골라 다시 쓰는지 따라갑니다."
category: linux
level: 3
date: 2026-12-25
checked: 2026-12-24
tldr:
  - "정전 뒤 저널을 재생할 때 ext4는 어디까지 변경을 확정했는지 먼저 찾고, 폴더와 inode 같은 관리 정보를 복구합니다."
  - "기본 모드인 `data=ordered`에서는 일반 파일의 데이터 블록을 저널에 복사하지 않습니다."
  - "빈 파일을 만든 기록만 확정됐다면, 나중에 쓴 내용이 디스크에 닿았어도 복구한 파일의 크기는 0바이트입니다."
tags: [ext4, 저널, JBD2, 정전, 커밋, inode]
needs: [page-cache-fsync, disk-filesystem]
next: [backup-restore]
sources:
  - { t: "리눅스 6.12 커널 문서, Journal (jbd2)", u: "https://github.com/torvalds/linux/blob/v6.12/Documentation/filesystems/ext4/journal.rst" }
  - { t: "리눅스 6.12 커널 문서, ext4 General Information", u: "https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/ext4.rst" }
  - { t: "리눅스 6.12 소스, ext4가 복구를 마칠 때 남기는 메시지", u: "https://github.com/torvalds/linux/blob/v6.12/fs/ext4/super.c#L5573-L5574" }
  - { t: "리눅스 6.12 소스, JBD2가 커밋을 기록하는 순서", u: "https://github.com/torvalds/linux/blob/v6.12/fs/jbd2/commit.c#L540-L885" }
  - { t: "리눅스 6.12 소스, JBD2가 저널을 읽고 재생하는 순서", u: "https://github.com/torvalds/linux/blob/v6.12/fs/jbd2/recovery.c#L275-L314" }
---

서버 점검 프로그램은 시작할 때 빈 파일을 만듭니다. 점검을 마치면 그 파일에 결과를 한 줄 쓰고 화면에도 보여 줍니다. 화면에 ‘정상’이 뜬 직후 정전으로 서버가 꺼졌습니다. 다시 켜 보니 복구를 마쳤다는 메시지가 뜨는데 결과 파일은 비어 있습니다.

## 부팅할 때 무엇을 복구했을까

이 서버는 디스크 `sdb`에 ext4 파일 시스템을 씁니다. 부팅할 때 리눅스 커널이 이 파일 시스템을 `/data`에 연결합니다. 이때 커널이 남긴 메시지를 `dmesg`로 읽어 봅니다.

다시 켠 리눅스 서버에서 [`-t`로 시각을 빼고](https://man7.org/linux/man-pages/man1/dmesg.1.html) `grep`으로 ext4의 복구 완료 메시지만 고릅니다. 출력은 [커널 소스](https://github.com/torvalds/linux/blob/v6.12/fs/ext4/super.c#L991)의 형식을 따른 예시입니다.

```console
$ sudo dmesg -t | grep 'EXT4-fs .*: recovery complete'
EXT4-fs (sdb): recovery complete
```

앞에 붙은 `EXT4-fs (sdb)`를 봅니다. **복구를 마친 쪽은 `sdb`의 파일 시스템입니다.** ext4는 점검 프로그램이 파일에 몇 줄을 써야 하는지 모릅니다.

부팅 중에 `fsck`가 마운트보다 먼저 저널을 재생했다면 이 줄은 나오지 않습니다. 그때는 `fsck`의 기록에 [`recovering journal`](https://github.com/tytso/e2fsprogs/blob/v1.47.4/e2fsck/journal.c#L1698)이 남습니다.

같은 서버에서 GNU `stat`으로 결과 파일의 크기를 확인합니다. `/data/report.txt`는 실제 점검 결과 파일의 경로로 바꿉니다. 출력은 빈 파일을 예로 들어 [stat 매뉴얼](https://man7.org/linux/man-pages/man1/stat.1.html)의 형식에 맞췄습니다.

```console
$ stat -c %s /data/report.txt
0
```

`%s`는 파일 크기를 바이트로 표시합니다. `report.txt`라는 이름으로 파일을 찾았고, 크기는 0바이트입니다. 점검을 시작할 때 만든 빈 파일과 같은 상태입니다.

## 빈 파일 하나를 만들어도 여러 곳이 바뀝니다

ext4는 [폴더에 파일 이름과 inode 번호를 짝지어 적습니다](/posts/disk-filesystem/). inode는 파일 크기와 권한 등을 담는 자리입니다. 이런 관리 정보를 메타데이터라고 합니다.

새 파일을 만들려면 비어 있는 inode를 골라 사용 중이라고 표시합니다. 그 자리에 파일 크기를 0으로 적고 권한도 기록합니다. 폴더에는 `report.txt`와 방금 고른 inode 번호를 넣습니다.

이 변경들을 디스크에 따로따로 쓴다고 해 봅니다. 폴더에 이름과 번호만 쓴 순간에 전기가 끊기면 어떻게 될까요? `report.txt`가 가리키는 inode는 아직 비어 있다고 표시돼 있습니다. 다음에 다른 파일을 만들 때 같은 자리를 내줄 수도 있습니다.

ext4는 이런 모순을 막으려고 [파일을 만들 때](https://github.com/torvalds/linux/blob/v6.12/fs/ext4/namei.c#L2820-L2853) 바뀌는 메타데이터를 한데 묶습니다. 함께 확정할 변경 묶음을 트랜잭션이라고 합니다. 이 묶음을 디스크의 각 자리에 쓰기 전에 먼저 기록해 두는 공간이 저널입니다.

## 저널에 어디까지 적어야 복구할 수 있을까

리눅스 커널에서 ext4의 저널을 관리하는 코드가 JBD2입니다. JBD2가 트랜잭션을 확정하는 일을 커밋(commit)이라고 합니다.

ext4는 디스크 공간을 블록 단위로 나눕니다. 여기서는 바뀐 부분만 기록하는 빠른 커밋(fast commit) 기능이 꺼져 있습니다. 그래서 폴더에 이름 하나를 추가해도 JBD2는 그 이름이 든 블록 전체를 저널에 복사합니다.

사본 앞에는 각 블록을 나중에 어디에 쓸지 적어 둡니다. 이 목적지 목록이 디스크립터 블록입니다. 맨 끝에는 트랜잭션을 확정했다는 표시로 **커밋 블록**을 씁니다.

여기까지 온전히 기록했다면 폴더와 inode를 제자리에 다 쓰지 못해도 복구할 수 있습니다. 저널에 남은 사본을 제자리에 다시 쓰는 일을 재생(replay)이라고 합니다.

아래 그림에서는 커밋을 마친 뒤 inode 표에 새 inode를 썼습니다. 폴더를 쓰기 직전에 전기가 끊깁니다.

```seq
title: 빈 파일을 만드는 트랜잭션을 커밋한 뒤 정전이 난 예
actors: [JBD2, 저널, inode 표, 폴더]
msgs:
  - { from: JBD2, to: 저널, t: 목적지 목록 }
  - { from: JBD2, to: 저널, t: 바뀐 블록 사본들 }
  - { from: JBD2, to: 저널, t: 커밋 블록, tone: green }
  - { from: JBD2, to: inode 표, t: 새 inode가 든 블록 }
  - { note: 폴더를 쓰기 전에 정전, tone: red }
  - { gap: 부팅 중 저널 검사 }
  - { from: 저널, to: JBD2, t: 재생할 사본과 목적지, tone: blue }
  - { from: JBD2, to: inode 표, t: 같은 블록을 다시 씀, tone: blue }
  - { from: JBD2, to: 폴더, t: report.txt가 든 블록, tone: green }
foot: 전체 블록을 기록하는 예입니다. inode 사용 표시 등은 그림에서 뺐습니다.
```

그림에서 inode 표로 가는 화살표가 두 개입니다. 사본에 크기와 권한이 그대로 들어 있으니 같은 블록을 두 번 써도 결과가 같습니다. 폴더까지 쓰고 나면 `report.txt`라는 이름으로 새 inode를 찾을 수 있습니다.

정전이 조금 더 일찍 났다면 결과가 달라집니다. 저널에 폴더와 inode 사본이 다 있어도 커밋 블록이 빠졌다면 그 묶음을 재생하지 않습니다. 이때는 폴더에 `report.txt`도 없습니다.

## 사본을 읽자마자 쓰지 않는 이유

커밋 블록까지 온전히 남았어도 건너뛰어야 할 사본이 있습니다. 예를 들어 기본 모드에서 폴더를 지운 뒤 그 폴더가 쓰던 블록에 사진을 저장했다고 해 봅니다. 옛 폴더 사본을 그 자리에 쓰면 사진이 망가집니다.

그래서 폴더가 쓰던 블록을 반납할 때 옛 사본을 재생하지 말라는 기록을 남깁니다. 이 기록을 revoke라고 합니다. 저널에는 폴더 사본이 먼저 나오고 revoke는 나중에 나옵니다. JBD2가 재생에 앞서 revoke부터 모으는 이유입니다.

```flow
title: 복구할 저널이 있을 때 JBD2가 읽는 순서
steps:
  - t: PASS_SCAN
    d: 유효한 커밋이 어디까지인지 찾습니다
  - t: PASS_REVOKE
    d: 그 범위에서 재생 금지 기록을 모읍니다
    tone: orange
  - t: PASS_REPLAY
    d: 제외할 사본을 건너뛰며 순서대로 씁니다
    tone: green
```

[리눅스 6.12](https://github.com/torvalds/linux/blob/v6.12/fs/jbd2/recovery.c#L310-L314)의 `jbd2_journal_recover()`에서 이 순서를 볼 수 있습니다.

## 점검 결과 한 줄은 어디로 갔을까

점검은 한 번이지만 파일을 만드는 일과 결과를 쓰는 일은 서로 다른 트랜잭션에 들어갈 수 있습니다.

점검 도중에 빈 파일을 만드는 트랜잭션이 커밋됐다고 해 봅니다. 그 뒤에 프로그램이 ‘정상’을 씁니다. ext4는 기본적으로 [지연 할당](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/ext4.rst?plain=1#L279-L282)을 사용합니다. 이때 ‘정상’은 우선 메모리의 페이지 캐시에만 저장됩니다. 커널이 이 내용을 디스크에 쓸 때 ext4가 새 블록을 할당하고 [inode에 적힌 파일 크기도 늘립니다](https://github.com/torvalds/linux/blob/v6.12/fs/ext4/inode.c#L2305-L2321).

파일 내용까지 저널에 들어갈지는 ext4를 연결할 때 쓰는 옵션에 따라 다릅니다. 여기서는 암호화하지 않은 일반 파일에 별도 데이터 블록을 할당하는 경우를 봅니다.

| 모드 | 암호화하지 않은 파일에 새 블록을 할당할 때 | 커밋 직후 저널에서 재생할 수 있는 정보 |
| --- | --- | --- |
| `data=ordered`(기본값) | 관련 메타데이터를 커밋하기 전에 ‘정상’을 데이터 블록에 씁니다. | 파일 크기와 블록 위치 같은 메타데이터 |
| `data=journal` | ‘정상’을 저널에 먼저 쓰고 커밋한 뒤 제자리에 씁니다. | 메타데이터와 파일 내용 |

새로 할당한 블록에는 예전 파일의 내용이 남아 있을 수 있습니다. inode가 그 블록을 가리키도록 먼저 커밋하면 정전 뒤에 엉뚱한 내용이 보일 수 있습니다. 그래서 `data=ordered`에서는 [새 데이터를 다 쓸 때까지 커밋을 미룹니다](https://github.com/torvalds/linux/blob/v6.12/fs/jbd2/commit.c#L742-L885).

블록 크기가 페이지 크기 이하면 기본으로 켜지는 [`dioread_nolock`](https://github.com/torvalds/linux/blob/v6.12/fs/ext4/super.c#L4370-L4371)에서는 방법이 다릅니다. 새 블록을 [‘아직 쓰지 않음’으로 표시해 커밋하고](https://github.com/torvalds/linux/blob/v6.12/fs/ext4/inode.c#L2204-L2217), 데이터를 다 쓴 뒤에 [그 표시를 지웁니다](https://github.com/torvalds/linux/blob/v6.12/fs/ext4/page-io.c#L174-L185).

그런데 ‘정상’을 다 쓰고 **파일 크기를 늘린 트랜잭션을 커밋하기 직전**에 전기가 끊길 수도 있습니다. 이때까지 확정된 건 빈 파일을 만든 일뿐입니다. 복구한 inode에 적힌 파일 크기는 0입니다. 디스크에 글자가 남아 있어도 `report.txt`를 열면 한 글자도 읽을 수 없습니다.

`data=journal`을 써도 트랜잭션을 커밋하지 못하면 그 한 줄은 복구할 수 없습니다. 리눅스 커널 문서에서는 [7.3부터](https://github.com/torvalds/linux/blob/v7.3/Documentation/admin-guide/ext4.rst?plain=1#L172-L176) 이 옵션을 폐기 예정으로 표시합니다. 문서에 따르면 2028년 1월에 지원을 종료할 예정입니다.

점검 프로그램은 점검만 끝나도 ‘정상’을 띄울 수 있습니다. 새 파일에 저장까지 마쳤다고 알리려면 [파일과 상위 폴더의 `fsync()`](/posts/page-cache-fsync/)가 차례로 성공할 때까지 기다립니다.

> [!WARNING]
> 실수로 `report.txt`를 지우고 그 변경까지 커밋했다면 재생할 때도 폴더에서 그 이름을 뺍니다. 블록을 제자리에 다 쓰고 나면 JBD2는 그 사본이 차지하던 저널 공간을 다시 씁니다. 삭제 전의 파일은 [지우기 전에 만든 백업](/posts/backup-restore/)에서 찾습니다.
