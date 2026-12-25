---
title: "GRUB 설정은 왜 Ubuntu와 Fedora가 다를까"
description: "부팅 메시지를 보려고 quiet를 뺄 때 Ubuntu는 왜 메뉴를 다시 만들고 Fedora는 커널별 설정을 고칠까요?"
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "GRUB을 쓰는 Ubuntu 데스크톱에서는 `update-grub`이 커널별 메뉴 항목을 한 파일에 모아 씁니다."
  - "Fedora Workstation의 기본 BLS 구성에서는 GRUB이 부팅할 때 커널별 파일을 읽어 메뉴를 만듭니다."
  - "한 번만 메시지를 보려면 두 배포판 모두 GRUB 메뉴에서 `quiet`와 로고 옵션을 뺍니다."
tags: [GRUB, Ubuntu, Fedora, grubby, BLS, 커널 옵션]
needs: []
next: [systemd-service]
sources:
  - { t: "Ubuntu 공식 문서, GRUB2 설정 파일과 부팅 과정", u: "https://ubuntu.com/os/docs/latest/explanation/system-management/boot-process/about-grub2/" }
  - { t: "Ubuntu 26.04 매뉴얼, Plymouth의 splash와 rhgb 옵션", u: "https://manpages.ubuntu.com/manpages/resolute/man8/plymouth.8.html" }
  - { t: "Canonical, GRUB 메뉴에서 커널 옵션 바꾸기", u: "https://ubuntu.com/real-time/docs/how-to/modify-kernel-boot-parameters/" }
  - { t: "Fedora 프로젝트, GRUB 2와 grubby 사용법", u: "https://fedoraproject.org/wiki/GRUB_2" }
  - { t: "Fedora 프로젝트, 커널별 부팅 항목을 기본으로 바꾼 이유", u: "https://fedoraproject.org/wiki/Changes/BootLoaderSpecByDefault" }
---

컴퓨터를 켜면 한참 동안 로고만 보입니다. 어디서 오래 걸리는지 보려고 부팅 메시지를 켜는 법을 찾아봅니다. 같은 `quiet` 옵션을 빼는데도 Ubuntu에서는 `update-grub`을 쓰고 Fedora에서는 `grubby`를 씁니다.

## 이번에 부팅할 때 quiet가 들어갔을까

리눅스에서 메모리와 장치를 관리하는 프로그램이 커널입니다. 커널은 시작할 때 옵션을 한 줄로 받습니다. 그중 `quiet`는 화면에 찍는 커널 메시지를 줄이라는 뜻입니다.

지금 켠 PC에서 `/proc/cmdline`을 읽으면 커널이 받은 옵션을 볼 수 있습니다. 아래는 Canonical의 GRUB 예시에서 `quiet`와 로고 옵션만 골라낸 결과입니다.

```console
$ tr ' ' '\n' < /proc/cmdline | grep -Ex 'quiet|splash|rhgb'
quiet
splash
```

공백마다 줄을 바꾸고 `-x`로 한 줄 전체가 일치할 때만 출력합니다. 그래서 `foo=quiet`는 나오지 않습니다. 이 예에서는 커널 메시지를 줄이는 `quiet`와 로고를 띄우는 `splash`가 함께 보입니다.

여기서 `quiet`를 빼려면 **누가 커널에 이 한 줄을 건넸는지** 알아야 합니다.

## 커널보다 먼저 GRUB이 뜹니다

전원을 켜면 컴퓨터에 내장된 펌웨어가 부트로더를 찾습니다. 부트로더는 운영체제를 불러오는 프로그램입니다. 여기서는 GRUB을 부트로더로 쓰는 Ubuntu 데스크톱과 Fedora Workstation을 살펴봅니다.

```flow
title: quiet를 넣어 부팅할 때
dir: down
steps:
  - t: 펌웨어
    d: 부팅할 디스크에서 부트로더를 찾습니다
  - t: GRUB
    d: 메뉴에서 고른 커널과 initramfs를 읽습니다
    next: quiet가 든 옵션 한 줄
    tone: blue
  - t: 리눅스 커널
    d: 옵션을 읽고 initramfs를 풉니다
  - t: initramfs
    d: 디스크에서 루트 파일 시스템을 찾습니다
  - t: systemd
    d: 로그인에 필요한 서비스를 시작합니다
    tone: ink
```

`initramfs`는 부팅 초기에 쓸 도구와 드라이버를 모아 둔 파일입니다. 가령 디스크가 암호화돼 있으면 그 안의 도구로 잠금을 풉니다. 그래야 최상위 폴더 `/`가 있는 루트 파일 시스템을 읽을 수 있습니다. 이후에는 서비스 관리 프로그램인 systemd가 네트워크와 로그인 같은 서비스를 시작합니다.

두 배포판 모두 `/etc/default/grub`에 GRUB 설정을 적습니다. 그런데 부팅할 때 GRUB이 이 파일을 열어 `quiet`를 찾지는 않습니다. **부팅 메뉴에서 고른 항목**에 커널 파일 이름과 옵션이 함께 들어 있습니다.

## 새 커널을 설치하면 차이가 보입니다

커널을 업데이트해도 이전 버전이 남아 있으면 부팅할 때 둘 중 하나를 고를 수 있습니다. 배포판에 따라 메뉴를 만드는 시점이 다릅니다.

```compare
title: 이전 커널을 남겨 두고 새 커널을 설치할 때
panels:
  - t: Ubuntu
    tone: blue
    sub: 커널 설치 때 메뉴를 다시 씁니다
    steps:
      - update-grub | 새 커널과 이전 커널을 모두 찾습니다
      - /boot/grub/grub.cfg | 두 버전의 메뉴 항목을 함께 씁니다
    note: 부팅 때 GRUB이 완성된 메뉴를 읽습니다.
  - t: Fedora (BLS)
    tone: green
    sub: 커널 설치 때 파일 하나를 더 둡니다
    steps:
      - /boot/loader/entries/ | 이전 커널의 .conf 파일은 그대로 둡니다
      - 새 커널의 .conf | 새 버전의 파일 이름과 옵션을 씁니다
    note: 부팅 때 GRUB이 두 파일을 읽어 메뉴를 만듭니다.
```

Ubuntu에서는 커널 패키지를 설치하면 설치 스크립트가 `update-grub`을 실행합니다. 이 명령은 `/etc/default/grub`의 설정과 `/etc/grub.d/`의 스크립트로 메뉴를 만듭니다. 그래서 `/boot/grub/grub.cfg`를 직접 고치면 다음 커널 업데이트 때 수정한 내용이 사라집니다.

Fedora는 30 버전부터 커널별로 부팅 항목 파일을 두는 방식을 기본으로 씁니다. 이 파일의 형식은 부팅 항목을 적는 규격인 BLS(Boot Loader Specification)를 바탕으로 합니다.

Ubuntu PC에서 `sudo grep -w linux /boot/grub/grub.cfg`로 커널을 불러오는 줄을 찾습니다. 아래는 Canonical의 GRUB 예시에서 `linux` 줄의 일부를 생략한 결과입니다.

```text
linux /boot/vmlinuz-... root=UUID=... ro quiet splash ...
```

지금 지원되는 Fedora 44나 45를 쓰는 PC에서는 먼저 부팅 메뉴를 만드는 명령을 확인합니다. 그다음에는 커널별 옵션을 살펴봅니다. 아래 출력은 Fedora grub2 패키지의 [메뉴 생성 스크립트](https://src.fedoraproject.org/rpms/grub2/blob/ece02aed214451eb7a1285eb138e104146c5a42f/f/0053-Add-BLS-support-to-grub-mkconfig.patch)와 Fedora의 [BLS 전환 문서](https://fedoraproject.org/wiki/Changes/BootLoaderSpecByDefault)에 나온 옵션으로 만든 예시입니다.

```console
$ sudo grep -w blscfg /boot/grub2/grub.cfg
...
insmod blscfg
blscfg
$ sudo find /boot/loader/entries -name '*.conf' -exec grep -h '^options ' {} +
...
options root=UUID=... ro ... rhgb quiet
...
```

부팅할 때 GRUB은 `insmod`로 `blscfg` 모듈을 불러옵니다. 이어서 `blscfg` 명령이 커널별 파일을 읽어 메뉴 항목을 만듭니다. 그래서 새 커널을 설치해도 `grub.cfg`를 다시 만들 필요가 없습니다. `options $kernelopts`처럼 변수가 보이면 실제 옵션은 GRUB 환경 변수에 들어 있습니다.

## 이번 한 번만 부팅 메시지를 보려면

작업을 저장하고 PC를 다시 켭니다. GRUB 메뉴가 숨겨져 있으면 부팅 초기에 Shift 키를 누르고 있습니다. 메뉴가 안 뜨면 다시 켜면서 Esc 키를 여러 번 눌러 봅니다.

부팅할 항목에 커서를 놓고 `e`를 누릅니다. `linux`로 시작하는 줄에서 `quiet`를 지웁니다. 같은 줄에 로고를 띄우는 옵션이 있으면 함께 지웁니다. Ubuntu에서는 `splash`, Fedora에서는 `rhgb`입니다. `root=`로 시작하는 값과 나머지 옵션은 그대로 둡니다.

`Ctrl+X`를 누르면 방금 고친 옵션으로 부팅합니다. 디스크에는 저장하지 않으니 다음에 켜면 원래 옵션으로 돌아갑니다.

로그인한 PC에서 처음과 같은 명령을 실행합니다. 앞의 예에서 두 옵션을 모두 뺐다면 아무 줄도 나오지 않습니다.

```bash
tr ' ' '\n' < /proc/cmdline | grep -Ex 'quiet|splash|rhgb'
```

## 다음 부팅에도 메시지를 보려면

**Ubuntu PC**에서는 먼저 `grep -r GRUB_CMDLINE_LINUX_DEFAULT /etc/default/grub /etc/default/grub.d/`로 이 변수를 정하는 파일을 모두 찾습니다. [클라우드 이미지처럼](https://bugs.launchpad.net/cloud-images/+bug/1812752) `grub.d` 아래 파일이 같은 변수를 다시 정하면 그 파일의 값이 쓰입니다. 그런 파일이 있으면 그 파일을, 없으면 `/etc/default/grub`을 `sudoedit`로 엽니다. 아래는 일반 부팅 옵션의 설정 예시입니다. 이렇게 적혀 있다면 따옴표 안의 두 단어만 지웁니다.

```bash
GRUB_CMDLINE_LINUX_DEFAULT="quiet splash"
```

다른 옵션이 없으면 `GRUB_CMDLINE_LINUX_DEFAULT=""`로 저장합니다. 다른 옵션이 있으면 남겨 둡니다. 같은 PC에서 `sudo sh -n /etc/default/grub`으로 문법을 확인합니다. 오류가 없으면 `sudo update-grub`으로 메뉴를 다시 만듭니다.

**Fedora PC**에서는 `sudo grubby --info=ALL`로 커널 경로와 옵션을 먼저 확인합니다. 방금 시험한 커널의 항목에 `rhgb quiet`가 남아 있다면 같은 PC에서 그 버전만 고칩니다.

```bash
sudo grubby --update-kernel="/boot/vmlinuz-$(uname -r)" --remove-args="rhgb quiet"
```

`--update-kernel=ALL`로 바꾸면 이전 커널까지 바뀝니다. 이전 커널의 설정을 남겨 두려면 위처럼 경로를 지정합니다.

> [!WARNING]
> 검색으로 찾은 옛 안내에 따라 `grub2-mkconfig`로 `/boot/efi/EFI/fedora/grub.cfg`를 덮어쓰지 마세요. Fedora 34부터 UEFI로 부팅할 때는 이 작은 파일이 GRUB에 `/boot/grub2/grub.cfg`를 읽으라고 알려 줍니다.

설정을 저장해도 지금 실행 중인 커널의 `/proc/cmdline`은 바뀌지 않습니다. 이번에는 메뉴를 편집하지 않고 바꾼 커널로 다시 부팅합니다. 로그인한 PC에서 처음과 같은 명령을 실행합니다. 앞의 예처럼 두 옵션이 모두 빠졌다면 이번에도 아무 줄도 나오지 않습니다.

```bash
tr ' ' '\n' < /proc/cmdline | grep -Ex 'quiet|splash|rhgb'
```

## 새 커널로 부팅이 안 된다면

PC를 다시 켜고 GRUB 메뉴에서 이전 커널을 고릅니다. Ubuntu에서는 `Advanced options for Ubuntu`를 열면 이전 커널이 보입니다. Fedora에서는 메뉴에 적힌 버전 번호를 보고 고릅니다. Enter를 누르면 그 버전으로 부팅합니다.
