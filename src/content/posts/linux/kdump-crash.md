---
title: "커널 패닉으로 재부팅된 서버에서 원인을 남기려면"
description: "kdump가 패닉 순간의 커널 메시지와 메모리를 /var/crash에 남기는 원리를 보고, Ubuntu와 RHEL에서 준비 상태와 남은 파일을 확인합니다."
category: linux
level: 2
date: 2026-12-28
checked: 2026-12-28
tldr:
  - "커널이 패닉하면 저널에 마지막 메시지가 남지 않기 쉽습니다. kdump는 부팅 때 `crashkernel=`로 떼어 둔 메모리에서 덤프용 커널을 띄워, 죽은 커널의 메모리를 `/var/crash`에 저장합니다."
  - "준비 상태는 `/sys/kernel/kexec_crash_loaded`가 1인지, Ubuntu의 `kdump-config show`와 RHEL의 `kdumpctl status`로 봅니다."
  - "덤프가 남으면 커널 메시지 파일에서 `RIP` 줄과 호출 스택의 대괄호 안 모듈 이름부터 찾습니다. 메모리 덤프는 같은 판의 디버그 vmlinux와 함께 crash로 엽니다."
tags: [kdump, kexec, crashkernel, vmcore, crash, 커널 패닉]
needs: [journal-boots, bmc-sel]
next: [crisis-tools, use-after-free]
sources:
  - { t: "리눅스 v6.12 문서, Documentation for Kdump", u: "https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/kdump/kdump.rst" }
  - { t: "Ubuntu Server 문서, Kernel crash dump", u: "https://ubuntu.com/server/docs/how-to/software/kernel-crash-dump/" }
  - { t: "kdump-utils v1.0.61 소스, 덤프용 커널이 파일을 저장하는 순서", u: "https://github.com/rhkdump/kdump-utils/blob/v1.0.61/dracut/99kdumpbase/kdump.sh#L155-L230" }
  - { t: "crash 유틸리티 도움말, bt 명령", u: "https://crash-utility.github.io/help_pages/bt.html" }
  - { t: "리눅스 v6.12 문서, Bug hunting", u: "https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/bug-hunting.rst" }
---

새벽 4시에 서버가 저절로 다시 켜졌습니다. [이전 부팅의 저널](/posts/journal-boots/)은 평범한 서비스 로그에서 끊겼고 종료 기록도 없습니다. [BMC의 SEL](/posts/bmc-sel/)에도 운영체제가 멈췄다는 기록뿐입니다.

커널이 치명적인 오류를 만나 스스로 멈추는 것을 커널 패닉이라고 합니다. 패닉 메시지는 메모리의 커널 로그 버퍼에 쌓이지만, 이를 디스크로 옮기는 `systemd-journald`는 패닉 뒤에 실행되지 않습니다.

## 떼어 둔 메모리에서 두 번째 커널이 뜹니다

kdump는 패닉 순간의 커널 메모리를 파일로 남기는 기능입니다. [커널 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/kdump/kdump.rst)가 설명하는 순서는 이렇습니다.

```flow
title: 패닉한 커널의 메모리가 파일이 되기까지
steps:
  - 부팅 | "`crashkernel=` 크기만큼 메모리를 떼어 둡니다"
  - t: kexec -p
    d: 덤프용 커널을 그 메모리에 미리 올립니다
    tone: blue
  - t: 패닉
    d: kexec로 덤프용 커널을 곧바로 띄웁니다
    tone: red
  - t: 덤프용 커널
    d: "`/proc/vmcore`를 `/var/crash`에 씁니다"
    tone: green
```

떼어 둔 영역은 원래 커널이 쓰지 않습니다. 장치가 메모리에 직접 쓰는 DMA가 덤프용 커널을 덮어쓰지 않게 하려는 것입니다. 덤프용 커널은 죽은 커널의 메모리를 ELF 형식 파일 `/proc/vmcore`로 보여 줍니다. 저장은 보통 `makedumpfile`이 맡고, 끝나면 서버는 평소처럼 다시 부팅합니다.

커널이 오류(oops)를 기록하고도 계속 돌 때가 있습니다. 일반 프로세스에서 난 oops라면 `panic_on_oops`가 1일 때만 덤프가 남습니다. Ubuntu의 kdump-tools는 덤프용 커널을 올릴 때 [이 값을 1로 바꿉니다](https://salsa.debian.org/debian/kdump-tools/-/blob/1%251.10.7/debian/kdump-config.in#L618-L627).

## 이 서버가 지금 덤프를 남길 수 있는지 봅니다

서버에서 커널이 받은 인자를 봅니다. 출력은 Ubuntu Server 문서의 예시이고, 문서가 한 줄을 세 줄로 접어 실었습니다.

```console
$ cat /proc/cmdline
BOOT_IMAGE=/vmlinuz-6.18.0-8-generic
 root=UUID=0a86b691-f733-4cb0-9c5c-b88e0ef9e212 ro console=tty1 console=ttyS0
 crashkernel=2G-4G:320M,4G-32G:512M,32G-64G:1024M,64G-128G:2048M,128G-:4096M
```

메모리가 2G 이상 4G 미만이면 320M, 4G 이상 32G 미만이면 512M를 떼어 둡니다. 2G보다 작으면 떼어 두지 않습니다. Ubuntu 26.04 kdump-tools의 amd64 기본값입니다.

실제로 떼어 뒀는지는 부팅 메시지에서 확인합니다. 같은 문서의 메모리 3GB 서버 예시입니다.

```console
$ sudo dmesg | grep -i crash
[    0.004623] crashkernel reserved: 0x0000000060000000 - 0x0000000074000000 (320 MB)
```

끝 주소에서 시작 주소를 빼면 0x14000000바이트, 즉 320MiB입니다. 3GB 서버라면 메모리가 10% 조금 넘게 줄어듭니다.

덤프용 커널이 올라가 있으면 `cat /sys/kernel/kexec_crash_loaded`가 [1을 출력](https://github.com/torvalds/linux/blob/v6.12/kernel/ksysfs.c#L131-L136)하고, 아니면 0을 출력합니다. Ubuntu 서버에서는 `kdump-config show`로 한 번에 봅니다. Ubuntu Server 문서의 출력에서 일부 줄을 줄였습니다.

```console
$ kdump-config show
DUMP_MODE:                kdump
USE_KDUMP:                1
KDUMP_COREDIR:                /var/crash
crashkernel addr: 0x60000000
...
current state:    ready to kdump
crashkernel suggested size: 417M
...
```

`current state`는 `kexec_crash_loaded`가 1이면 `ready to kdump`, 아니면 `Not ready to kdump`입니다. `suggested size`는 지금 커널이 부팅 때 쓴 메모리로 계산한 권장 크기입니다. 떼어 둔 크기보다 크면 `/etc/default/grub.d/kdump-tools.cfg`를 복사해 둔 뒤 값을 늘리고 `sudo update-grub` 뒤 재부팅합니다.

RHEL 10 서버에서는 `kdumpctl status`를 씁니다. 출력은 [kdump-utils v1.0.61 소스](https://github.com/rhkdump/kdump-utils/blob/v1.0.61/kdumpctl#L2246-L2259)의 문구입니다. 설정에 따라 시험 결과를 알리는 줄이 더 나올 수 있습니다.

```console
$ sudo kdumpctl status
kdump: Kdump is operational
```

준비가 안 됐으면 `Kdump is not operational`이 나오고 종료 코드는 3입니다.

## 커널 메시지 파일이 먼저 저장됩니다

패닉 뒤 다시 켜진 서버의 `/var/crash`에는 시각을 붙인 폴더가 생깁니다. 파일 이름과 순서는 Ubuntu [문서의 저장 기록](https://ubuntu.com/server/docs/how-to/software/kernel-crash-dump/#testing-the-crash-dump-mechanism)과 kdump-utils 소스에 나옵니다.

```dirs
title: 패닉 뒤 /var/crash에 남는 파일
items:
  - t: "Ubuntu: 202601210724/"
    d: 저장을 시작한 연월일시분
    children:
      - "dmesg.202601210724 | 커널 메시지, 먼저 저장"
      - "dump.202601210724 | makedumpfile로 줄인 메모리"
  - t: "RHEL: 127.0.0.1-날짜-시각/"
    d: 로컬 디스크에 저장할 때
    children:
      - "vmcore-dmesg.txt | 커널 메시지, 먼저 저장"
      - "vmcore | 메모리 덤프"
      - "kexec-dmesg.log | 덤프용 커널의 기록"
```

두 배포판 모두 메모리 덤프보다 커널 메시지를 먼저 저장합니다. 덤프는 `dump-incomplete`나 `vmcore-incomplete`라는 이름으로 쓰고 다 쓴 뒤에 이름을 바꿉니다. 이 이름이 남아 있다면 저장이 중간에 끊긴 것입니다.

## RIP 줄과 대괄호 안 모듈 이름을 찾습니다

Ubuntu 서버에서 메시지 파일의 네 가지 줄을 찾습니다. RHEL 계열이라면 파일 이름을 `vmcore-dmesg.txt`로 바꿉니다.

```bash
sudo grep -n -E 'Kernel panic|RIP:|Call Trace:|Modules linked in:' /var/crash/*/dmesg.*
```

`Kernel panic - not syncing:` 뒤의 문구가 패닉 이유입니다. x86_64의 `RIP:` 줄은 오류가 난 순간 CPU가 실행하던 함수를 [`함수+오프셋/함수 크기`](https://github.com/torvalds/linux/blob/v6.12/arch/x86/kernel/dumpstack.c#L142) 형식으로 보여 줍니다. 함수가 모듈 안에 있으면 끝에 `[모듈 이름]`이 붙습니다.

호출 스택(`Call Trace:`)에서는 대괄호가 붙은 첫 줄을 찾습니다. 아래는 [커널 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/bug-hunting.rst)의 예시에서 고른 두 줄입니다.

```text
 [<f80ca4d0>] ? gp8psk_fe_set_frontend+0x460/0x460 [dvb_usb_gp8psk]
 [<f80bc9ca>] ? dvb_usb_adapter_frontend_exit+0x3a/0x70 [dvb_usb]
```

이 예에서는 `dvb_usb_gp8psk` 모듈부터 의심합니다. 줄 앞의 `?`는 스택에서 찾은 주소가 실제 호출 경로인지 확실하지 않다는 표시입니다.

## 메모리 덤프는 crash로 엽니다

crash는 메모리 덤프를 읽는 도구이고, 두 배포판 모두 `crash` 꾸러미로 설치합니다. 덤프를 남긴 커널과 판이 같은 디버그 vmlinux, 즉 압축하지 않고 디버그 정보를 남긴 커널 파일이 필요합니다.

Ubuntu에서는 문서대로 디버그 꾸러미 저장소(ddeb)를 등록하고 `sudo apt-get install linux-image-$(uname -r)-dbgsym`을 실행합니다. 파일은 `/usr/lib/debug/boot/vmlinux-<판>`에 생깁니다. RHEL 10에서는 `sudo dnf debuginfo-install kernel-$(uname -r)`이 `kernel-debuginfo`를 설치하고, 파일은 `/usr/lib/debug/lib/modules/<판>/vmlinux`에 생깁니다.

같은 서버에서 crash를 엽니다. Ubuntu Server 문서의 출력에서 일부 줄만 남겼습니다.

```console
$ sudo crash /usr/lib/debug/boot/vmlinux-6.18.0-8-generic \
    /var/crash/202601210724/dump.202601210724
...
    DUMPFILE: /var/crash/202601210724/dump.202601210724  [PARTIAL DUMP]
...
       PANIC: "Kernel panic - not syncing: sysrq triggered crash"
         PID: 1567
     COMMAND: "bash"
...
crash>
```

`[PARTIAL DUMP]`는 일부 페이지를 빼고 저장했다는 뜻입니다. 두 배포판의 기본값 `makedumpfile -d 31`은 0으로 찬 페이지, 페이지 캐시, 사용자 프로세스 데이터, 빈 페이지를 [뺍니다](https://github.com/makedumpfile/makedumpfile/blob/1.8.0/makedumpfile.8.in#L181-L193). 처음에는 네 명령이면 충분합니다.

| 명령 | 보여 주는 것 |
| --- | --- |
| `sys` | 열 때 나온 요약. 커널 판, 시각, 패닉 문구 |
| `log` | 덤프 안의 커널 로그 버퍼 |
| `ps` | 프로세스 목록. 줄 앞의 `>`는 CPU마다 실행 중이던 태스크 |
| `bt` | 패닉한 태스크의 커널 호출 스택. `-a`를 붙이면 모든 CPU |

아래는 [crash 도움말](https://crash-utility.github.io/help_pages/bt.html)에 실린 x86_64 예시입니다. SysRq `c`로 패닉한 태스크만 남겼습니다.

```console
crash> bt -a -n idle
...
PID: 150773  TASK: ffff889fe85a1680  CPU: 13  COMMAND: "bash"
 #0 [ffffc9000d35bcd0] machine_kexec at ffffffff8105a407
 #1 [ffffc9000d35bd28] __crash_kexec at ffffffff8113033d
 #2 [ffffc9000d35bdf0] panic at ffffffff81081930
 #3 [ffffc9000d35be70] sysrq_handle_crash at ffffffff814e38d1
 #4 [ffffc9000d35be78] __handle_sysrq.cold.12 at ffffffff814e4175
 #5 [ffffc9000d35bea8] write_sysrq_trigger at ffffffff814e404b
...
```

번호가 클수록 먼저 불린 함수입니다. `#0`부터 `#2`까지는 패닉한 뒤 덤프용 커널로 넘어가는 과정입니다. 원인은 `panic` 바로 아래의 `sysrq_handle_crash`입니다.

> [!WARNING]
> 시험 패닉은 서버를 멈추고 재부팅하므로 운영 서버가 아닌 시험 VM에서만 합니다. 먼저 `kexec_crash_loaded`가 1인지 봅니다. 0이면 덤프 없이 재부팅되거나, `kernel.panic`이 0인 서버는 [멈춘 채로 남습니다](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/sysctl/kernel.rst#panic). 콘솔을 연 채로 `echo c | sudo tee /proc/sysrq-trigger`를 실행합니다. RHEL 계열은 kdump-utils 1.0.45부터 확인을 묻는 `sudo kdumpctl test`도 씁니다. 다시 켜진 뒤 `sudo ls /var/crash`에 새 폴더가 있는지 봅니다.

kdump가 꺼져 있다면 Ubuntu는 `sudo apt install kdump-tools`(설치 중 묻는 화면에서 Yes), RHEL은 `sudo kdumpctl reset-crashkernel`과 `sudo systemctl enable kdump`로 켜고 재부팅합니다. 떼어 둔 메모리를 돌려받을 때 Ubuntu는 `sudo apt purge kdump-tools && sudo update-grub`, RHEL은 `sudo systemctl disable --now kdump` 뒤 `sudo grubby --update-kernel=ALL --remove-args=crashkernel`을 실행합니다. 재부팅 뒤 `/proc/cmdline`에 `crashkernel=`이 없고 `kexec_crash_loaded`가 0이면 원래대로 돌아온 것입니다.
