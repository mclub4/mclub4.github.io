---
title: "blacklist에 넣은 usb-storage는 누가 올렸을까"
description: "USB 저장 장치 모듈을 blacklist로 막았는데도 lsmod에 보이는 이유를 udev, 별칭, 의존성 순서로 따라갑니다."
category: linux
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "장치를 연결하면 커널이 uevent로 MODALIAS를 보냅니다. udev는 depmod가 만든 별칭 목록에서 장치에 맞는 모듈을 찾아 의존 모듈과 함께 올립니다."
  - "kmod 34.4에서 blacklist는 별칭으로 찾은 모듈을 걸러 냅니다. 의존 모듈을 올릴 때나 modprobe에서 -b 없이 이름을 직접 지정할 때는 이 설정이 적용되지 않습니다."
  - "USB 저장 장치를 막으려면 install usb-storage /bin/false도 추가합니다. modprobe -c로 설정을 확인하고 lsmod로 모듈이 올라왔는지 확인합니다."
tags: [커널 모듈, modprobe, udev, blacklist, modalias, depmod]
needs: [boot-root]
next: [iommu-sriov]
sources:
  - { t: "kmod 34.4 매뉴얼: modprobe.d(5)", u: "https://github.com/kmod-project/kmod/blob/v34.4/man/modprobe.d.5.scd" }
  - { t: "kmod 34.4 소스: blacklist와 install을 처리하는 부분", u: "https://github.com/kmod-project/kmod/blob/v34.4/libkmod/libkmod-module.c#L1030-L1117" }
  - { t: "systemd v263: 80-drivers.rules", u: "https://github.com/systemd/systemd/blob/v263/rules.d/80-drivers.rules" }
  - { t: "systemd v263 소스: udev가 모듈을 올리는 함수", u: "https://github.com/systemd/systemd/blob/v263/src/shared/module-util.c#L58-L96" }
  - { t: "리눅스 6.12 소스: uas 드라이버의 장치 표", u: "https://github.com/torvalds/linux/blob/v6.12/drivers/usb/storage/uas.c#L930-L936" }
---

보안 점검표에 USB 저장 장치를 차단하라는 항목이 있습니다. 서버의 `/etc/modprobe.d/` 아래 설정 파일에 `blacklist usb-storage` 한 줄을 추가했습니다. 며칠 뒤 누군가 그 서버에 USB 외장 디스크를 꽂았습니다. 서버는 디스크를 인식했고 `lsmod`에도 `usb_storage`가 보였습니다.

## lsmod의 Used by 칸에서 단서를 찾습니다

커널 모듈은 실행 중인 커널이 불러오는 코드 파일입니다. 드라이버 대부분이 모듈입니다. `lsmod`는 현재 올라온 모듈을 보여 줍니다.

디스크를 꽂은 서버에서 두 모듈만 골라 봅니다. 예시는 [kmod 34.4의 lsmod 소스](https://github.com/kmod-project/kmod/blob/v34.4/tools/lsmod.c#L96-L117)의 출력 형식을 따랐습니다. 크기와 사용 횟수는 `...`로 줄였습니다.

```console
$ lsmod | grep -E '^(uas|usb_storage) '
uas                      ...  ...
usb_storage              ...  ... uas
```

`Used by` 칸에는 사용 횟수와 이 모듈을 쓰는 다른 모듈의 이름이 나옵니다. `usb_storage` 줄 끝에 `uas`가 보입니다. `uas`는 USB Attached SCSI 방식의 저장 장치 드라이버입니다. `usb_storage`는 `uas`가 필요로 해서 먼저 올라왔습니다. 이런 관계를 의존성이라고 합니다.

커널 모듈을 관리하는 도구인 kmod는 모듈 이름에서 `-`와 `_`를 같은 문자로 취급합니다. 파일 이름은 `usb-storage.ko`이고 `lsmod`에는 `usb_storage`로 나옵니다.

## 장치를 꽂으면 udev가 별칭으로 모듈을 찾습니다

USB 디스크를 꽂으면 커널이 사용자 공간에 uevent를 보냅니다. uevent는 장치 연결이나 분리를 알리는 메시지입니다. `MODALIAS` 항목에는 장치 종류를 나타내는 별칭이 한 줄로 들어 있습니다.

USB 장치의 별칭은 [리눅스 6.12의 `usb_if_uevent()`](https://github.com/torvalds/linux/blob/v6.12/drivers/usb/core/message.c#L1837-L1850) 함수가 만듭니다. Bulk-Only SCSI 방식의 USB 디스크라면 별칭에 `ic08isc06ip50`이 들어갑니다. `ic08`은 인터페이스 클래스 08(대용량 저장 장치)을 뜻합니다. `isc06`은 서브클래스 06(SCSI), `ip50`은 프로토콜 50(Bulk-Only)을 나타냅니다.

udev의 장치 관리 프로그램 `systemd-udevd`는 uevent를 받으면 [`80-drivers.rules`](https://github.com/systemd/systemd/blob/v263/rules.d/80-drivers.rules)의 규칙을 따릅니다. 장치 추가를 알리는 `add` 이벤트에 `MODALIAS`가 있으면 udev에 내장된 `kmod load` 명령을 부릅니다. 이 명령은 `modprobe`와 마찬가지로 libkmod를 써서 별칭에 맞는 모듈을 모두 찾아 올립니다.

```seq
title: USB 디스크를 꽂은 뒤 모듈이 올라오기까지
actors: [커널, systemd-udevd, libkmod]
msgs:
  - { from: 커널, to: systemd-udevd, t: "uevent(add, MODALIAS)" }
  - { from: systemd-udevd, to: libkmod, t: 별칭으로 모듈 찾기 }
  - { note: "modules.alias 조회 결과: uas, usb_storage", at: libkmod, tone: blue }
  - { from: libkmod, to: 커널, t: "usb_storage 올리기(uas의 의존성)", tone: red }
  - { from: libkmod, to: 커널, t: uas 올리기 }
  - { note: usb_storage 차례에는 이미 올라와 있음, at: systemd-udevd, tone: orange }
```

같은 서버에서 별칭에 맞는 모듈을 확인합니다. `/sys/bus/usb/devices/` 아래의 인터페이스 폴더마다 `modalias` 파일이 있습니다. `2-1:1.0`은 예시입니다. 출력은 [modprobe 소스](https://github.com/kmod-project/kmod/blob/v34.4/tools/modprobe.c#L555-L566)에 나온 형식을 따랐습니다.

```console
$ cat /sys/bus/usb/devices/2-1:1.0/modalias
usb:v...p...d...dc...dsc...dp...ic08isc06ip50in00
$ modprobe -R "$(cat /sys/bus/usb/devices/2-1:1.0/modalias)"
uas
usb_storage
```

`-R`은 모듈을 올리지 않고 별칭에 맞는 모듈 이름만 출력합니다. 디스크는 하나인데 `uas`와 `usb_storage`가 모두 나옵니다. [`uas`의 장치 표](https://github.com/torvalds/linux/blob/v6.12/drivers/usb/storage/uas.c#L930-L936)에도 Bulk-Only 항목이 있기 때문입니다.

`depmod`는 커널 빌드 때 만든 `modules.order`를 기준으로 출력 순서를 정합니다. udev도 이 순서대로 모듈을 올리므로 여기서는 `uas`부터 처리합니다.

모듈을 올리는 길은 이것 말고도 있습니다. 커널은 필요한 기능이 없으면 `/proc/sys/kernel/modprobe`에 적힌 프로그램(기본값 `/sbin/modprobe`)을 직접 실행합니다. 부팅할 때는 `systemd-modules-load`가 `/etc/modules-load.d/`의 모듈을 올리고, 루트 디스크 드라이버처럼 [initramfs](/posts/boot-root/)에서 올라오는 모듈도 있습니다.

## depmod가 별칭과 의존성을 미리 정리합니다

드라이버를 빌드하면 소스의 장치 표가 모듈 파일에 별칭 문자열로 저장됩니다. 같은 서버에서 `modinfo`로 두 모듈의 Bulk-Only SCSI 별칭만 확인합니다. 아래 예시는 리눅스 6.12의 [별칭 생성 규칙](https://github.com/torvalds/linux/blob/v6.12/scripts/mod/file2alias.c#L168-L229)에 장치 표의 값을 넣어 만들었습니다.

```console
$ modinfo -F alias usb-storage | grep isc06ip50
usb:v*p*d*dc*dsc*dp*ic08isc06ip50in*
$ modinfo -F alias uas | grep isc06ip50
usb:v*p*d*dc*dsc*dp*ic08isc06ip50in*
```

`*` 자리에는 어떤 값이 와도 됩니다. 두 패턴 모두 이 디스크의 별칭과 일치합니다.

[depmod](https://github.com/kmod-project/kmod/blob/v34.4/man/depmod.8.scd)는 `/lib/modules/커널 버전/` 아래의 모듈을 모두 읽어 여러 목록을 만듭니다. `modules.alias`에는 별칭과 모듈을 짝지어 적습니다. `modules.dep`에는 모듈마다 먼저 올려야 할 의존 모듈을 기록합니다.

`uas`는 `usb-storage`가 내보낸 기호(함수와 변수)를 씁니다. 그래서 `modules.dep`의 `uas` 줄에 `usb-storage`가 나옵니다.

커널 패키지는 설치할 때 `depmod`를 실행합니다. 모듈 파일을 직접 복사했다면 서버에서 `sudo depmod -a`를 실행합니다.

## blacklist는 별칭으로 찾을 때만 막습니다

[modprobe.d(5)](https://github.com/kmod-project/kmod/blob/v34.4/man/modprobe.d.5.scd)에 따르면 `blacklist`는 모듈의 별칭을 무시하라는 설정입니다. udev도 별칭으로 찾은 `usb_storage`를 직접 올릴 때는 이 설정을 따릅니다.

문제는 `uas`입니다. libkmod는 `uas`를 올리기 전에 의존 모듈 목록을 만듭니다. [kmod 34.4 소스](https://github.com/kmod-project/kmod/blob/v34.4/libkmod/libkmod-module.c#L1030-L1059)에서 blacklist 검사는 udev가 고른 모듈 자신에게만 합니다. udev는 의존 모듈까지 걸러 내는 옵션을 쓰지 않습니다.

그래서 libkmod는 `uas`에 필요한 `usb_storage`를 먼저 올립니다. 별칭 목록에서 `usb_storage` 차례가 오면 이미 올라와 있으므로 udev는 건너뜁니다.

```compare
title: uas를 올릴 때 의존 모듈 usb_storage는
panels:
  - t: blacklist만 적음
    tone: red
    steps:
      - 별칭으로 uas | 의존 목록을 만듦
      - usb_storage | 의존성이라 올림
      - 별칭으로 usb_storage | 이미 올라와 있음
  - t: install /bin/false도 적음
    tone: green
    steps:
      - 별칭으로 uas | 의존 목록을 만듦
      - usb_storage | /bin/false가 실패해 uas도 멈춤
      - 별칭으로 usb_storage | blacklist라 건너뜀
```

`modprobe usb-storage`처럼 모듈 이름을 직접 지정할 때도 [`-b` 옵션](https://github.com/kmod-project/kmod/blob/v34.4/man/modprobe.8.scd)을 생략하면 `blacklist`가 적용되지 않습니다.

## install로 의존 모듈까지 차단합니다

`install 모듈 명령`은 모듈을 올리는 대신 지정한 명령을 실행하라는 설정입니다. libkmod는 의존 모듈을 올릴 때도 이 명령을 실행합니다. 명령의 종료 코드가 0이 아니면 libkmod는 [그 자리에서 멈춥니다](https://github.com/kmod-project/kmod/blob/v34.4/libkmod/libkmod-module.c#L1064-L1117).

`usb_storage` 대신 실행할 명령으로 `/bin/false`를 지정합니다. `/bin/false`의 종료 코드는 항상 1이므로 `uas`도 올라가지 않습니다.

USB 디스크를 뽑은 뒤 서버에서 두 모듈을 내립니다. 같은 이름의 설정 파일이 없는지 확인한 뒤 새 파일에 두 줄을 씁니다.

```bash
conf=/etc/modprobe.d/block-usb-storage.conf
(
set -e
for m in uas usb_storage; do
  if lsmod | grep -q "^$m "; then sudo modprobe -r "$m"; fi
done
test ! -e "$conf"
printf '%s\n' 'blacklist usb-storage' 'install usb-storage /bin/false' |
  sudo tee "$conf"
)
```

반복문은 올라온 모듈만 내립니다. 다른 장치가 아직 쓰고 있으면 [`Module uas is in use.`](https://github.com/kmod-project/kmod/blob/v34.4/tools/modprobe.c#L447-L457)처럼 찍고 멈춥니다. 같은 서버에서 kmod가 읽은 설정을 확인하고 `uas`를 직접 올려 봅니다. 아래 예시는 [modprobe 소스의 설정 출력](https://github.com/kmod-project/kmod/blob/v34.4/tools/modprobe.c#L160-L194)과 [install 명령의 오류 메시지](https://github.com/kmod-project/kmod/blob/v34.4/libkmod/libkmod-module.c#L779-L803)를 따랐습니다.

```console
$ modprobe -c | grep -E '^(blacklist|install) usb_storage'
blacklist usb_storage
install usb_storage /bin/false
$ sudo modprobe uas
modprobe: ERROR: Error running install command '/bin/false' for module usb_storage: retcode 1
modprobe: ERROR: could not insert 'uas': Invalid argument
$ lsmod | grep -E '^(uas|usb_storage) '
```

`modprobe -c` 출력에 두 설정이 보입니다. `/bin/false`가 종료 코드 1을 반환해 `modprobe`는 `uas`를 올리지 못했습니다. `lsmod`에도 두 모듈이 보이지 않습니다. udev도 libkmod를 쓰므로 디스크를 다시 꽂아도 같은 단계에서 멈춥니다.

차단을 풀려면 `sudo rm "$conf"`로 지우고 `modprobe -c`로 확인합니다.

> [!WARNING]
> initramfs에서 올라오는 모듈의 설정을 바꿨다면 initramfs도 다시 만들어야 합니다.
>
> dracut은 호스트 전용(hostonly) 모드에서 initramfs를 만들 때 `/etc/modprobe.d/`의 설정 파일을 함께 넣습니다. 이 모드는 [dracut-ng 113](https://github.com/dracut-ng/dracut-ng/blob/113/modules.d/80base/module-setup.sh#L93-L95)의 기본값입니다. 서버에서 `sudo dracut -f`로 initramfs를 다시 만듭니다. `sudo lsinitrd -f etc/modprobe.d/block-usb-storage.conf`로 설정 파일이 들어갔는지 확인합니다.
>
> Debian과 Ubuntu의 initramfs-tools도 [`/etc/modprobe.d/`의 `.conf` 파일을 넣습니다](https://salsa.debian.org/kernel-team/initramfs-tools/-/blob/v0.151/mkinitramfs#L409-414). 서버에서 `sudo update-initramfs -u`로 initramfs를 다시 만듭니다.
