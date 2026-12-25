---
title: "부팅하다가 왜 initramfs 셸에서 멈출까"
description: "루트 장치가 없다는 경고가 뜨면 커널이 받은 root= 값과 디스크, LVM 볼륨을 차례로 대조합니다."
category: linux
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "initramfs에서 `root=`가 가리키는 장치를 찾지 못하면 디스크의 루트 파일 시스템으로 넘어가지 못하고 비상 셸이 뜰 수 있습니다."
  - "디스크가 안 보이면 연결과 드라이버부터 확인합니다."
  - "디스크가 보이고 루트가 LVM에 있다면 활성화된 논리 볼륨과 `root=`가 가리키는 장치가 같은지 봅니다."
tags: [initramfs, dracut, 부팅, "root=", LVM, UUID]
needs: [mount-path, fstab-uuid]
next: [grub-ubuntu-fedora, journal-boots, kernel-module]
sources:
  - { t: "리눅스 6.12 커널 문서, Ramfs, rootfs and initramfs", u: "https://docs.kernel.org/6.12/filesystems/ramfs-rootfs-initramfs.html" }
  - { t: "Microsoft Learn, 리눅스 가상 머신이 dracut 셸에서 멈춘 사례", u: "https://learn.microsoft.com/en-us/troubleshoot/azure/virtual-machines/linux/linux-no-boot-dracut" }
  - { t: "dracut.cmdline(7), 루트 장치 지정과 LVM 활성화", u: "https://man7.org/linux/man-pages/man7/dracut.cmdline.7.html" }
  - { t: "systemd 매뉴얼, bootup(7)의 /sysroot 마운트와 루트 전환", u: "https://man7.org/linux/man-pages/man7/bootup.7.html" }
  - { t: "LVM 매뉴얼, lvs(8)의 논리 볼륨 상태 표시", u: "https://man7.org/linux/man-pages/man8/lvs.8.html" }
---

서버를 켜니 리눅스 커널이 시작됐다는 메시지가 지나갑니다. 한참 뒤에 장치를 찾지 못했다는 경고가 뜹니다. 로그인 화면 대신 명령을 입력할 수 있는 셸이 나타납니다. 운영체제가 있는 장치를 못 찾았다면 이 셸은 어디서 읽어 왔을까요?

## 경고에 나온 이름을 root=와 대조합니다

부팅 초기에 쓸 프로그램과 드라이버를 한데 묶은 파일이 `initramfs`입니다. 커널은 이 파일을 메모리에 풀어 둡니다. 덕분에 운영체제를 설치한 디스크를 아직 읽지 못해도 메모리에서 셸을 띄울 수 있습니다.

initramfs를 만드는 도구 중 하나가 `dracut`입니다. 아래는 [Microsoft 문서의 리눅스 부팅 실패 사례](https://learn.microsoft.com/en-us/troubleshoot/azure/virtual-machines/linux/linux-no-boot-dracut)에서 가져온 화면입니다. 장치 이름은 예시용으로 바꾸고 경고와 셸만 남겼습니다.

```console
...
Warning: /dev/mapper/demo-old does not exist
...
dracut:/#
```

위 화면은 Red Hat Enterprise Linux의 예입니다. 같은 문서의 Ubuntu 사례에서는 마지막에 `(initramfs)`가 뜹니다. 두 화면에서 먼저 볼 곳은 **경고에 나온 장치 이름**입니다.

이제 dracut을 쓰는 시험 서버에서 원인을 좁혀 봅니다. 서버 콘솔에 뜬 dracut 셸은 이미 관리자 권한으로 열려 있습니다. 이 셸에서 이번 부팅 때 커널이 받은 옵션을 읽습니다. 이 글의 시험 서버 출력은 모두 명령마다 링크한 매뉴얼 형식의 예시입니다(여기서는 [proc_cmdline(5)](https://man7.org/linux/man-pages/man5/proc_cmdline.5.html)과 dracut.cmdline(7)).

```console
$ cat /proc/cmdline
... root=/dev/mapper/demo-old ro ... rd.lvm.lv=demo/root ...
```

부팅을 마친 뒤 최상위 폴더 `/`로 쓸 파일 시스템을 루트 파일 시스템이라고 합니다. `root=`는 그 파일 시스템이 있는 장치를 가리킵니다. 여기서는 **경고에 나온 경로가 `root=` 뒤에 그대로 있습니다.** 이 서버가 기다리던 장치는 루트 장치입니다.

Microsoft 문서에는 스왑 장치를 기다리다 같은 셸이 뜬 사례도 있습니다. 셸만 보고는 어느 장치를 기다렸는지 알 수 없습니다.

## 셸에서 보이는 /는 아직 메모리에 있습니다

GRUB은 커널과 initramfs를 읽어 오는 부트로더입니다. 커널을 읽어 왔어도 디스크의 어느 파일 시스템을 `/`로 쓸지는 따로 알아내야 합니다.

커널은 메모리에 풀어 둔 프로그램 중 [`/init`을 실행합니다](https://github.com/torvalds/linux/blob/v6.12/init/main.c#L1494-L1500). 이 서버에서는 [프로그램을 띄우고 관리하는 systemd](/posts/systemd-service/)가 이때부터 동작합니다.

```flow
title: GRUB과 systemd를 쓰는 이 서버에서 루트가 바뀌는 순간
steps:
  - 펌웨어 | 전원을 켜면 부트로더를 찾습니다
  - t: 부트로더 GRUB
    d: 커널과 initramfs를 메모리에 올립니다
    next: "커널에 `root=` 옵션 전달"
  - t: 리눅스 커널
    d: "메모리에 파일을 풀고 `/init`을 실행합니다"
  - t: initramfs
    d: "루트 장치를 기다리다 여기서 멈췄습니다"
    tone: orange
    next: 장치를 찾으면
  - t: 루트 마운트
    d: "찾은 파일 시스템을 `/sysroot`에 연결합니다"
    tone: blue
  - t: 루트 전환
    d: "`/sysroot`가 새 `/`가 됩니다"
    tone: green
```

지금 셸에서 `/etc/fstab`을 열면 어느 쪽 파일이 보일까요? 이 경로에 파일이 있다면 initramfs 안의 파일입니다. 아직 디스크에 있는 [마운트 설정](/posts/fstab-uuid/)은 읽을 수 없습니다.

디스크의 루트 파일 시스템을 `/sysroot`에 [마운트](/posts/mount-path/)하면 비로소 그 설정이 `/sysroot/etc/fstab`에 보입니다.

## 디스크가 보이면 그 안의 볼륨을 봅니다

시험 서버는 [가상 머신](/posts/vm-create-button/)입니다. 이 가상 머신에 디스크 한 대를 virtio 블록 장치로 연결했습니다. 장치 이름은 `/dev/vda`입니다. 이 장치를 다루는 드라이버는 [`virtio_blk`](https://github.com/torvalds/linux/blob/v6.12/drivers/block/virtio_blk.c#L1510-L1516)입니다. 이 서버에서는 드라이버를 모듈로 씁니다. 모듈은 필요할 때 커널에 불러올 수 있는 코드입니다.

서버의 dracut 셸에서 장치와 모듈을 확인합니다([커널의 모듈 목록](https://www.kernel.org/doc/html/v6.12/admin-guide/abi-stable.html#symbols-under-sys-module)과 [ls(1)](https://man7.org/linux/man-pages/man1/ls.1.html)).

```console
$ ls -1d /dev/vda /sys/module/virtio_blk
/dev/vda
/sys/module/virtio_blk
```

`-1d`는 지정한 경로만 한 줄씩 보여 줍니다. 두 경로가 모두 나왔습니다. 커널이 드라이버 모듈을 불러왔고 디스크도 잡혔습니다.

디스크가 안 보인다면 가상 머신 설정에서 어떤 디스크를 어떤 방식으로 연결했는지 확인합니다. 드라이버가 모듈이라면 initramfs에 그 모듈이 들어 있는지도 봅니다. 모듈이 디스크에만 있으면 그 디스크를 처음 읽을 때 쓸 수 없습니다.

목록은 이전 커널로 부팅한 뒤에 읽습니다. `<버전>`은 문제의 커널 버전입니다. dracut은 `sudo lsinitrd /boot/initramfs-<버전>.img | grep virtio_blk`, Ubuntu는 `lsinitramfs /boot/initrd.img-<버전> | grep virtio_blk`입니다. 아무 줄도 없으면 `sudo dracut -f /boot/initramfs-<버전>.img <버전>`이나 `sudo update-initramfs -u -k <버전>`으로 다시 만듭니다.

이 서버는 LVM으로 디스크 공간을 나눠 씁니다. LVM은 디스크나 파티션을 묶어 볼륨 그룹(VG)을 만듭니다. 그 안에서 떼어 만든 장치가 논리 볼륨(LV)이고, 활성화해야 읽고 쓸 수 있습니다.

앞에서 본 `rd.lvm.lv=demo/root`는 dracut이 활성화할 논리 볼륨을 지정합니다. `demo`는 그룹 이름이고 `root`는 볼륨 이름입니다.

LVM 도구가 들어 있는 이 서버의 dracut 셸에서 볼륨 목록을 읽습니다. 형식은 lvs(8)과 [LVM 보고서 예시](https://man7.org/linux/man-pages/man7/lvmreport.7.html)입니다.

```console
$ lvm lvs -o vg_name,lv_name,lv_attr
  VG   LV   Attr
  demo root -wi-a-----
```

`Attr`은 볼륨의 속성을 한 글자씩 표시합니다. 왼쪽에서 다섯 번째가 `a`이므로 `demo/root`는 활성 상태입니다. 이 자리가 `-`라면 부팅 옵션에 LVM 탐색을 끄는 `rd.lvm=0`이 있는지 봅니다. `rd.lvm.lv=`로 대상을 제한했다면 루트 볼륨도 거기에 들어 있어야 합니다.

장치 이름은 그룹과 볼륨 이름을 붙인 `demo-root`인데 `root=`에는 `/dev/mapper/demo-old`가 있습니다. 디스크도 보이고 볼륨도 활성 상태인데 계속 기다린 이유입니다.

## 이번 부팅에서만 루트 경로를 바꿉니다

이름이 `root`인 볼륨에 운영체제가 들어 있다고 단정할 수는 없습니다. 설치할 때 기록해 둔 루트 파일 시스템의 식별자(UUID)와 대조합니다. 디스크를 통째로 복제해 붙이면 UUID가 같은 볼륨이 둘 생길 수 있습니다. 이 서버에는 그런 디스크가 없습니다.

같은 dracut 셸에서 [blkid(8)](https://man7.org/linux/man-pages/man8/blkid.8.html)로 볼륨의 UUID만 읽습니다. UUID는 dracut.cmdline(7)의 예시 값입니다.

```console
$ blkid -s UUID -o value /dev/mapper/demo-root
3f5ad593-4546-4a94-a374-bcfb68aa11f7
```

`root=UUID=...`로 부팅하는 서버라면 이 값을 `root=UUID=` 뒤와 비교합니다. [dracut 매뉴얼의 예](https://man7.org/linux/man-pages/man8/dracut.8.html)처럼 `blkid`는 LVM에 내준 파티션에도 UUID를 표시합니다. 여기서 비교할 값은 **논리 볼륨에 만든 파일 시스템의 UUID**입니다.

이 서버에서는 방금 읽은 UUID가 설치 기록과 일치합니다. 경고와 기존 부팅 옵션을 기록해 둔 뒤 시험 서버를 재부팅합니다. [GRUB 메뉴](/posts/grub-ubuntu-fedora/)에서 같은 커널을 고르고 `e`를 누릅니다. `linux`로 시작하는 줄에서 `root=/dev/mapper/demo-old`를 찾습니다. 이 값만 `root=/dev/mapper/demo-root`로 바꿉니다. `rd.lvm.lv=demo/root`는 그대로 둡니다.

`Ctrl+X`를 누르면 바꾼 경로로 이번 한 번만 부팅합니다.

시험 서버에 로그인한 뒤 커널 옵션을 다시 읽고, 실제로 `/`에 연결한 파일 시스템을 [findmnt(8)](https://man7.org/linux/man-pages/man8/findmnt.8.html)로 확인합니다.

```console
$ cat /proc/cmdline
... root=/dev/mapper/demo-root ro ... rd.lvm.lv=demo/root ...
$ sudo findmnt -n -T / -o UUID
3f5ad593-4546-4a94-a374-bcfb68aa11f7
```

커널이 받은 경로가 `/dev/mapper/demo-root`로 바뀌었습니다. `findmnt`가 보여 준 UUID도 dracut 셸에서 읽은 값과 같습니다. 부팅 초기에 찾던 그 파일 시스템이 이제 이 서버의 `/`입니다.

## 다음 부팅에도 같은 경로를 쓰게 합니다

메뉴에서 바꾼 값은 저장되지 않아 다음 재부팅에서 같은 셸이 뜹니다. RHEL·Fedora 계열은 `grubby`로 부팅 항목을 고칩니다. 모든 항목을 저장하고 지금 커널의 옵션을 봅니다.

```bash
work=$(mktemp -d) &&
sudo grubby --info=ALL > "$work/grubby-before.txt" &&
sudo grubby --info="/boot/vmlinuz-$(uname -r)"
```

`args=` 줄에 `root=/dev/mapper/demo-old`가 있으면 이 커널의 항목만 고칩니다. [grubby(8)](https://github.com/rhboot/grubby/blob/8.40-1/grubby.8)에 따르면 `--args`에 이미 있는 옵션을 적으면 새 값이 옛 값을 대신합니다.

```bash
sudo grubby --update-kernel="/boot/vmlinuz-$(uname -r)" --args="root=/dev/mapper/demo-root"
sudo grubby --info="/boot/vmlinuz-$(uname -r)"
```

`root=`가 바뀌었으면 메뉴를 편집하지 않고 재부팅합니다. 로그인한 뒤 `cat /proc/cmdline`에 `root=/dev/mapper/demo-root`가 나오면 고친 것입니다. 되돌릴 때는 저장한 파일의 `args=` 값을 같은 명령으로 다시 적습니다. Ubuntu 서버라면 [GRUB 글](/posts/grub-ubuntu-fedora/)의 순서를 따릅니다.
