---
title: "GRUB 설정은 왜 Ubuntu와 Fedora가 다를까"
description: "부팅 메시지를 더 보려고 quiet 하나를 뺄 때 Ubuntu는 왜 메뉴를 다시 만들고 Fedora는 커널별 설정을 고칠까요?"
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "Ubuntu는 `update-grub`으로 설치된 커널을 찾아 부팅 메뉴를 한 파일에 다시 씁니다."
  - "Fedora는 부팅할 때 커널마다 따로 둔 파일을 읽어 메뉴를 만듭니다. 커널 옵션만 바꿀 때는 `grubby`를 씁니다."
tags: [GRUB, Ubuntu, Fedora, grubby, BLS, 커널 옵션]
needs: []
next: [systemd-service]
sources:
  - { t: "Ubuntu 공식 문서, GRUB2 설정 파일과 부팅 과정", u: "https://ubuntu.com/os/docs/latest/explanation/system-management/boot-process/about-grub2/" }
  - { t: "Ubuntu 공식 블로그, 커널 옵션 설정과 /proc/cmdline 출력", u: "https://ubuntu.com/blog/minimising-latency-in-your-edge-cloud-with-real-time-kernel" }
  - { t: "Canonical, GRUB 메뉴에서 커널 옵션 바꾸기", u: "https://github.com/canonical/real-time-ubuntu-docs/blob/main/docs/how-to/modify-kernel-boot-parameters.rst" }
  - { t: "Fedora 프로젝트, GRUB 2와 grubby 사용법", u: "https://fedoraproject.org/wiki/GRUB_2" }
  - { t: "Fedora 프로젝트, 커널별 부팅 항목을 기본으로 바꾼 이유", u: "https://fedoraproject.org/wiki/Changes/BootLoaderSpecByDefault" }
---

컴퓨터를 켜면 한참 동안 로고만 보입니다. 어디서 이렇게 오래 걸릴까요? 부팅 중에 무슨 일이 일어나는지 화면에 띄우는 법을 검색합니다. 다들 `quiet` 한 단어를 지우라는데, Ubuntu에서는 `update-grub`을 쓰고 Fedora에서는 `grubby`를 씁니다.

## 이번에 부팅할 때 quiet가 들어갔을까

리눅스에서 메모리와 장치를 관리하는 프로그램이 커널입니다. 커널은 시작할 때 옵션을 한 줄로 받습니다. 그중 `quiet`는 화면에 찍는 커널 메시지를 줄이라는 뜻입니다.

`/proc/cmdline`을 열면 지금 실행 중인 커널이 받은 한 줄을 볼 수 있습니다. Ubuntu 공식 블로그에 나온 예에서 `quiet`만 골라 봅니다.

```console
$ grep -ow quiet /proc/cmdline
quiet
```

여기서 `quiet`를 빼려면 **누가 커널에 이 한 줄을 건넸는지** 알아야 합니다.

## 커널보다 먼저 GRUB이 뜹니다

전원을 켜면 컴퓨터에 내장된 펌웨어가 부트로더를 찾습니다. 부트로더는 운영체제를 불러오는 프로그램입니다. 여기서는 GRUB을 부트로더로 쓰는 Ubuntu 데스크톱과 Fedora Workstation을 살펴봅니다.

```flow
title: 전원을 켜고 로그인 화면이 뜨기까지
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

커널을 업데이트해도 이전 버전이 남아 있으면 부팅할 때 둘 중 하나를 고를 수 있습니다. 새 버전은 언제 메뉴에 들어갈까요?

```compare
title: 새 커널이 메뉴에 들어가는 과정
panels:
  - t: Ubuntu
    tone: blue
    sub: 커널 설치 때 메뉴를 다시 씁니다
    steps:
      - update-grub | 새 커널과 이전 커널을 모두 찾습니다
      - /boot/grub/grub.cfg | 두 버전의 메뉴 항목을 함께 씁니다
    note: 부팅 때 GRUB이 완성된 메뉴를 읽습니다.
  - t: Fedora
    tone: green
    sub: 커널 설치 때 파일 하나를 더 둡니다
    steps:
      - /boot/loader/entries/ | 이전 커널의 .conf 파일은 그대로 둡니다
      - 새 커널의 .conf | 새 버전의 파일 이름과 옵션을 씁니다
    note: 부팅 때 GRUB이 두 파일을 읽어 메뉴를 만듭니다.
```

Ubuntu에서는 커널 패키지를 설치하면 설치 스크립트가 `update-grub`을 실행합니다. 이 명령은 `/etc/default/grub`의 설정과 `/etc/grub.d/`의 스크립트로 메뉴를 만듭니다. 그래서 `/boot/grub/grub.cfg`를 직접 고치면 다음 커널 업데이트 때 수정한 내용이 사라집니다.

Fedora 30부터는 커널마다 부팅 항목을 별도 파일에 둡니다. 이 파일의 형식은 부팅 항목을 적는 규격인 BLS(Boot Loader Specification)를 바탕으로 합니다. `/boot/grub2/grub.cfg`에는 이 파일들을 읽으라는 명령인 `blscfg`가 들어 있습니다. 그래서 새 커널을 설치할 때마다 이 파일을 다시 만들 필요가 없습니다.

## quiet 하나를 빼려면 어디를 고칠까

**Ubuntu**에서는 `sudoedit /etc/default/grub`으로 파일을 엽니다. 일반 부팅에 쓸 옵션은 다음처럼 적을 수 있습니다.

```bash
GRUB_CMDLINE_LINUX_DEFAULT="quiet splash"
```

`quiet`만 지워서 `GRUB_CMDLINE_LINUX_DEFAULT="splash"`로 저장합니다. 다른 옵션이 더 있다면 그대로 둡니다. `splash`가 남아 있으면 로고가 메시지를 가릴 수 있습니다. 이제 `sudo update-grub`을 실행하면 다음 부팅에 쓸 메뉴가 바뀝니다.

**Fedora**에서는 `/boot/loader/entries/*.conf`의 `options` 줄에 커널 옵션이 들어 있습니다. `grubby`를 쓰면 파일을 하나씩 열 필요가 없습니다. 아래 두 명령 중 바꿀 범위에 맞는 하나만 실행합니다. 모든 커널에서 빼려면 `ALL`을 씁니다.

```bash
sudo grubby --update-kernel=ALL --remove-args=quiet
```

`ALL`에는 이전 커널도 들어갑니다. 한 버전만 시험하려면 `ALL` 대신 해당 커널 파일의 경로를 줍니다. 지금 실행 중인 버전이라면 다음과 같습니다.

```bash
sudo grubby --update-kernel="/boot/vmlinuz-$(uname -r)" --remove-args=quiet
```

그럼 검색할 때 같이 나오는 `grub2-mkconfig`는 언제 쓸까요? Fedora에서 디스크를 교체한 뒤처럼 GRUB 설정 파일 자체를 다시 만들 때 씁니다.

```bash
sudo grub2-mkconfig -o /boot/grub2/grub.cfg
```

> [!WARNING]
> Fedora 34부터는 `/boot/efi/EFI/fedora/grub.cfg`에 위 명령의 결과를 쓰지 마세요. UEFI 방식으로 부팅할 때 GRUB이 먼저 읽는 파일입니다. 이 파일은 GRUB에 `/boot/grub2/grub.cfg`를 읽으라고 알려 줍니다. 덮어쓰면 이 지시가 사라집니다. 이후에 `/boot/grub2/grub.cfg`를 고쳐도 부팅 메뉴에 반영되지 않을 수 있습니다.

두 배포판 모두 설정을 바꾼 직후에는 `/proc/cmdline`에 여전히 `quiet`가 남아 있습니다. 이미 부팅할 때 받은 값이기 때문입니다. 옵션을 바꾼 커널로 다시 부팅한 뒤 처음의 `grep` 명령을 실행해 아무것도 찍히지 않는지 확인합니다.

## 새 커널로 부팅이 안 된다면

GRUB 메뉴가 보이지 않으면 전원을 켠 직후 왼쪽 Shift 키를 계속 누릅니다. UEFI 방식으로 부팅하는 컴퓨터에서 이 방법이 안 통하면 다시 켜면서 Esc 키를 몇 번 눌러 봅니다. Ubuntu에서는 `Advanced options for Ubuntu`를 열면 이전 커널이 보입니다. Fedora에서는 메뉴에 적힌 버전 번호를 보고 이전 커널을 고릅니다. Enter를 누르면 그 버전으로 부팅합니다.

어디서 멈추는지 보려면 새 커널에 커서를 놓고 Enter 대신 `e`를 누릅니다. `linux`로 시작하는 줄에서 `quiet`를 지웁니다. 같은 줄에 로고를 띄우는 옵션이 있으면 함께 지웁니다. Ubuntu에서는 `splash`, Fedora에서는 `rhgb`입니다.

`Ctrl+X`를 누르면 방금 고친 옵션으로 부팅합니다. 디스크에는 저장하지 않으니 다음에 켜면 원래 옵션으로 돌아갑니다.
