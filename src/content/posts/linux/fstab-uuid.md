---
title: "재부팅 뒤 /data에 쓴 파일이 왜 루트 디스크를 채울까"
description: "임시 fstab에서 UUID와 마운트 경로를 확인하고, 데이터 디스크가 늦게 잡혀도 서비스가 먼저 쓰지 않게 설정합니다."
category: linux
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "재부팅 뒤 `/data`가 루트 파일 시스템에 속해 있으면 그 폴더에 새로 쓴 파일은 루트 디스크에 쌓입니다."
  - "systemd가 부팅 때 다시 연결하도록 `/etc/fstab`에 데이터 파일 시스템의 고유한 UUID와 경로 `/data`를 적습니다."
  - "`nofail`을 쓸 때도 업로드 서비스가 `/data` 마운트를 기다리게 하려면 `Requires=data.mount`와 `After=data.mount`를 함께 둡니다."
tags: [fstab, UUID, 마운트, findmnt, systemd, nofail]
needs: [mount-path]
next: [boot-root]
sources:
  - { t: "util-linux 매뉴얼, fstab(5)의 여섯 칸과 UUID 예시", u: "https://man7.org/linux/man-pages/man5/fstab.5.html" }
  - { t: "util-linux 매뉴얼, findmnt(8)의 경로 조회와 설정 검사", u: "https://man7.org/linux/man-pages/man8/findmnt.8.html" }
  - { t: "systemd-fstab-generator(8), 마운트 유닛 생성과 검사 순서", u: "https://www.freedesktop.org/software/systemd/man/latest/systemd-fstab-generator.html" }
  - { t: "systemd.mount(5), 마운트 이름과 nofail의 동작", u: "https://www.freedesktop.org/software/systemd/man/latest/systemd.mount.html" }
  - { t: "systemd.unit(5), 서비스의 시작 조건과 순서", u: "https://www.freedesktop.org/software/systemd/man/latest/systemd.unit.html" }
---

어제 데이터 디스크를 `/data`에 연결하고 사진을 올렸습니다. 오늘 서버를 껐다 켰더니 어제 올린 사진이 한 장도 안 보입니다. 새 사진은 잘 올라갑니다. 그런데 사진을 올릴수록 운영체제가 설치된 루트 디스크의 빈 공간이 줄어듭니다.

## 지금 /data에 쓰면 어디에 저장될까

사진을 받는 프로그램은 여전히 `/data`에 파일을 씁니다. 프로그램을 실행하는 리눅스 서버에서 이 폴더가 속한 파일 시스템을 확인합니다. 이 글의 출력은 따로 적은 것 말고는 모두 findmnt(8)와 lsblk(8)의 형식을 따른 예시입니다.

```console
$ findmnt -r -T /data -o TARGET,SOURCE
TARGET SOURCE
/ /dev/sda2
```

`-T` 뒤에 적은 경로는 `/data`인데 **`TARGET`에는 `/`만 나옵니다.** 지금 `/data`는 최상위 폴더 `/`와 같은 파일 시스템에 있습니다. 새 사진을 저장한 곳도 `SOURCE`에 나온 루트 디스크의 파티션 `/dev/sda2`입니다.

파일 시스템을 폴더에 연결하는 일을 마운트라고 합니다. 터미널에서 한 번 마운트해도 다음 부팅에 쓸 설정은 생기지 않습니다. 부팅 때 연결할 파일 시스템과 경로는 `/etc/fstab`에 적어 둡니다. 이 서버에는 `/data` 항목이 빠졌습니다.

> [!WARNING]
> 지금 데이터 디스크를 연결하면 [그동안 루트 디스크에 쓴 사진이 가려집니다](/posts/mount-path/). 가려진 사진은 그대로 루트 디스크 공간을 차지합니다. 먼저 업로드를 멈추고 새 사진을 다른 저장 공간에 백업한 뒤 사본이 열리는지 확인합니다.

## 장치 이름이 바뀌어도 같은 디스크를 찾으려면

`/dev/sdb1` 같은 장치 이름은 리눅스가 디스크를 발견한 순서에 따라 달라질 수 있습니다. UUID는 파일 시스템에 기록된 식별자입니다. 같은 파일 시스템이라면 장치 이름이 바뀌어도 이 값으로 찾을 수 있습니다.

서버에서 [`lsblk`](https://man7.org/linux/man-pages/man8/lsblk.8.html)로 디스크와 파티션 목록을 봅니다. UUID는 fstab(5)의 예시 값입니다.

```console
$ sudo lsblk -r -o NAME,FSTYPE,UUID
NAME FSTYPE UUID
...
sdb1 ext4 3e6be9de-8139-11d1-9106-a43f08d823a6
```

디스크를 처음 연결할 때 기록해 둔 UUID와 일치하는 줄을 찾습니다. 여기서는 `sdb1`이고 파일 시스템 종류는 `ext4`입니다. 디스크를 통째로 복제했다면 [UUID까지 같을 수 있습니다](https://man7.org/linux/man-pages/man8/mount.8.html). 같은 값이 두 줄에 나오면 UUID만으로 원본을 고를 수 없습니다.

## fstab 한 줄을 여섯 칸으로 읽습니다

UUID를 맞게 적고도 사진이 엉뚱한 곳에 쌓일 수 있습니다. 두 번째 칸에 `/data`를 `/date`로 잘못 적어 봅니다. 공백이나 탭으로 칸을 나눕니다.

이 실습에는 데이터 디스크가 없어도 됩니다. 리눅스 PC에서 새 Bash를 열고 빈 작업 폴더에 임시 파일을 만듭니다.

```bash
work=$(mktemp -d) && cd "$work" &&
set -C &&
cat > fstab.bad <<'EOF'
UUID=3e6be9de-8139-11d1-9106-a43f08d823a6 /date ext4 defaults,nofail 0 2
EOF
```

`set -C`는 같은 이름의 파일이 있으면 `>`로 덮어쓰지 못하게 합니다. `findmnt`에 `--fstab`을 붙이면 현재 마운트 목록 대신 설정을 읽습니다. `--tab-file`로 읽을 파일을 고릅니다.

같은 PC의 작업 폴더에서 여섯 칸을 순서대로 출력합니다. `-r`은 열을 공백 하나로 구분합니다([util-linux 2.42.4의 findmnt](https://github.com/util-linux/util-linux/blob/v2.42.4/misc-utils/findmnt.c)).

```console
$ findmnt --fstab --tab-file fstab.bad -r -o SOURCE,TARGET,FSTYPE,OPTIONS,FREQ,PASSNO
SOURCE TARGET FSTYPE OPTIONS FREQ PASSNO
UUID=3e6be9de-8139-11d1-9106-a43f08d823a6 /date ext4 defaults,nofail 0 2
```

| 칸 | 이 줄에서 읽은 뜻 |
| --- | --- |
| `SOURCE` | 이 UUID를 가진 파일 시스템을 찾습니다. |
| `TARGET` | 사진을 받을 `/data`와 한 글자 다른 `/date`에 연결합니다. |
| `FSTYPE` | 파일 시스템 종류는 `ext4`입니다. |
| `OPTIONS` | 기본 옵션(`defaults`)에 `nofail`을 더해 부팅 때 이 마운트를 기다리지 않게 합니다. |
| `FREQ` | `0`이면 백업 도구 `dump`가 이 파일 시스템을 건너뜁니다. |
| `PASSNO` | 부팅 때 `fsck`로 검사한다면 루트에 `1`, 나머지 파일 시스템에 `2`를 적습니다. |

마지막 두 열은 [util-linux 2.23](https://www.kernel.org/pub/linux/utils/util-linux/v2.23/v2.23-ReleaseNotes)부터 볼 수 있습니다. `PASSNO`의 `2`는 마운트 순번이 아닙니다. 부팅을 관리하는 systemd는 이 값이 0보다 크면 [부팅 때 연결할 파일 시스템의 검사를 요청합니다](https://www.freedesktop.org/software/systemd/man/latest/systemd-fsck@.service.html).

같은 PC의 작업 폴더에서 `sed`로 경로를 고친 결과를 새 파일에 씁니다.

```bash
sed 's| /date | /data |' fstab.bad > fstab.ok
```

같은 폴더에서 파일 이름만 바꿔 다시 확인합니다.

```console
$ findmnt --fstab --tab-file fstab.ok -r -o SOURCE,TARGET,FSTYPE,OPTIONS,FREQ,PASSNO
SOURCE TARGET FSTYPE OPTIONS FREQ PASSNO
UUID=3e6be9de-8139-11d1-9106-a43f08d823a6 /data ext4 defaults,nofail 0 2
```

이제 `TARGET`이 `/data`입니다. `/date`도 경로로는 쓸 수 있어서 오타가 있어도 여섯 칸이 다 나옵니다. 그래서 **프로그램이 쓰는 경로와 `TARGET`을 대조**합니다. PC의 작업 폴더는 `cd / && rm -r -- "$work"`로 지웁니다.

## 디스크보다 서비스가 먼저 뜬다면

경로가 맞아도 업로드 서비스가 너무 일찍 뜨면 같은 일이 생깁니다. [systemd 263](https://github.com/systemd/systemd/releases/tag/v263)에서 부팅 순서를 따라가 봅니다.

부팅 초기에 systemd가 `systemd-fstab-generator`를 실행합니다. 이 프로그램은 `/etc/fstab`을 읽고 마운트마다 설정 파일을 만듭니다. systemd가 마운트 하나를 관리하는 단위를 마운트 유닛이라고 합니다. 이름은 연결할 경로에서 따오므로 `/data`라면 `data.mount`가 됩니다.

`local-fs.target`은 서버에 달린 디스크의 마운트 작업을 묶습니다. 네 번째 칸이 `defaults`뿐이면 `data.mount`가 성공해야 이 단계를 마칩니다. 디스크가 잡히지 않으면 systemd는 [기본 90초](https://www.freedesktop.org/software/systemd/man/latest/systemd-system.conf.html#DefaultDeviceTimeoutSec=) 동안 장치를 기다린 뒤 마운트를 실패로 처리하고 응급 모드로 들어갑니다. `nofail`을 더하면 마운트는 시도하되 결과를 기다리지 않고 다음 단계로 넘어갑니다.

```compare
title: nofail을 썼고 데이터 디스크가 늦게 잡힌다면
desc: 서비스 계정은 루트 디스크의 /data에도 쓸 수 있습니다.
panels:
  - t: 먼저 뜬 서비스
    tone: red
    steps:
      - 서비스 시작 | 디스크를 아직 찾는 중입니다
      - 사진 저장 | 루트 디스크에 씁니다
      - 마운트 성공 | 방금 쓴 사진이 가려집니다
  - t: 기다린 서비스
    tone: green
    steps:
      - 시작 요청 | 디스크를 기다립니다
      - 마운트 성공 | 서비스를 시작합니다
      - 사진 저장 | 데이터 디스크에 씁니다
```

## 업로드 서비스만 디스크를 기다리게 합니다

디스크가 없어도 서버에는 접속해서 원인을 찾아야 합니다. 이때는 `nofail`을 남겨 두고 업로드 서비스에 시작 조건을 둡니다.

재부팅해도 되는 시험 서버에서 진행합니다. 서버에 [등록해 둔 업로드 서비스](/posts/systemd-service/) 이름은 `upload.service`로 가정합니다. 업로드를 멈추고 새 사진을 백업한 뒤 기존 `/etc/fstab`도 별도로 백업합니다.

루트 디스크에 쌓인 사진은 마운트 전에 옆으로 치웁니다. 처음의 `findmnt`가 아직 `/`를 보여 줄 때 시험 서버에서 실행합니다. 같은 파일 시스템 안의 `mv`는 이름만 바꿔 공간이 더 들지 않습니다.

```bash
if [ -e /data.root ]; then
  echo "/data.root가 이미 있습니다" >&2
else
  sudo mv /data /data.root && sudo mkdir /data
fi
```

시험 서버에서 `sudoedit /etc/fstab`으로 파일을 엽니다. `/data` 폴더가 있고 같은 장치나 경로를 적은 항목이 없는지 봅니다. 데이터 파티션이 `ext4`라면 `fstab.ok`의 한 줄을 추가하되 UUID는 서버에서 확인한 값으로 바꿉니다.

같은 서버에서 [`sudo systemctl edit upload.service`](https://www.freedesktop.org/software/systemd/man/latest/systemctl.html)로 서비스 설정을 엽니다. 편집기 위쪽의 안내선 사이에 다음 내용을 덧붙입니다.

```ini
[Unit]
Requires=data.mount
After=data.mount
```

`Requires`로 마운트도 함께 요청하고 `After`로 그 결과를 기다립니다. 그래서 `data.mount`가 실패하면 systemd가 업로드 서비스를 시작하지 않습니다. 두 줄 대신 [`RequiresMountsFor=/data`](https://www.freedesktop.org/software/systemd/man/latest/systemd.unit.html) 한 줄을 써도 두 의존성이 함께 들어갑니다.

## 재부팅 뒤 같은 경로를 다시 확인합니다

`/etc/fstab`을 고쳤으니 시험 서버에서 `sudo systemctl daemon-reload`를 실행해 마운트 유닛을 다시 만들게 합니다. 이어서 [util-linux 2.29부터 지원하는 `--verify`](https://www.kernel.org/pub/linux/utils/util-linux/v2.29/v2.29-ReleaseNotes)로 `/etc/fstab`을 검사합니다. 아래는 [findmnt 검사 코드](https://github.com/util-linux/util-linux/blob/v2.42.4/misc-utils/findmnt-verify.c)에 나온 영문 성공 메시지입니다.

```console
$ sudo env LC_ALL=C findmnt --verify
Success, no errors or warnings detected
```

오류나 경고가 나오면 재부팅 전에 원인을 확인합니다. 검사를 통과해도 현재 마운트는 그대로입니다. 시험 서버를 재부팅하고 다시 접속해 처음 명령을 실행한 뒤 UUID도 확인합니다.

```console
$ findmnt -r -T /data -o TARGET,SOURCE
TARGET SOURCE
/data /dev/sdb1
$ sudo findmnt -n -T /data -o UUID
3e6be9de-8139-11d1-9106-a43f08d823a6
```

처음에 `/`가 나왔던 자리에 `/data`가 나옵니다. 마지막 줄의 UUID도 사진을 보관하던 파일 시스템과 일치합니다.

이제 치워 둔 사진을 데이터 디스크로 복사하고 두 폴더의 합계를 비교합니다. `-n`은 같은 이름의 파일을 덮어쓰지 않습니다.

```bash
sudo cp -an /data.root/. /data/
sudo du -sh /data.root /data
```

`/data`의 합계가 `/data.root`보다 작지 않고 사진이 열리면 `sudo rm -r /data.root`로 루트 쪽 사본을 지웁니다. `df -h /`의 `Avail`이 그만큼 늘었는지 봅니다.
