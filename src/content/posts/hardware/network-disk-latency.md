---
title: "클라우드 디스크에 둔 DB는 왜 커밋이 느릴까"
description: "커밋마다 기다리는 디스크 쓰기가 네트워크를 오가면 느려집니다. 지연, IOPS, 큐 깊이를 나눠 재고, 읽기만 로컬 SSD로 돌리는 md 구성을 봅니다."
category: hardware
level: 2
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "PlanetScale이 든 왕복 시간은 로컬 NVMe가 약 50µs, 네트워크 블록 스토리지가 약 250µs입니다. AWS 문서는 gp3의 지연을 한 자릿수 밀리초라고만 밝힙니다."
  - "커밋을 하나씩 차례로 기다리면 큐 깊이가 1이라 지연이 한계를 정합니다. 쓰기 한 번에 250µs면 초당 4,000번입니다."
  - "md RAID 1에서 네트워크 디스크를 write-mostly로 두면 읽기는 로컬 SSD에서 합니다. write-behind를 켜지 않으면 쓰기는 여전히 두 장치를 모두 기다립니다."
tags: [EBS, 네트워크 디스크, IOPS, fio, mdadm, write-mostly]
needs: [latency-numbers, disk-await, disk-interfaces]
next: [page-cache-fsync, raid-not-backup]
sources:
  - { t: "PlanetScale, IO devices and latency", u: "https://planetscale.com/blog/io-devices-and-latency" }
  - { t: "Discord, How Discord Supercharges Network Disks for Extreme Low Latency", u: "https://discord.com/blog/how-discord-supercharges-network-disks-for-extreme-low-latency" }
  - { t: "AWS EBS 문서, gp3의 IOPS·처리량과 지연", u: "https://docs.aws.amazon.com/ebs/latest/userguide/general-purpose.html" }
  - { t: "AWS EBS 문서, I/O 크기와 큐 길이", u: "https://docs.aws.amazon.com/ebs/latest/userguide/ebs-io-characteristics.html" }
  - { t: "Linux 매뉴얼 md(4), write-mostly와 write-behind", u: "https://man7.org/linux/man-pages/man4/md.4.html" }
---

같은 데이터베이스를 두 서버에 띄웠습니다. 하나는 서버에 꽂힌 NVMe SSD에, 다른 하나는 클라우드의 네트워크 디스크에 데이터를 둡니다. 조회는 둘 다 빠른데 값을 바꾸는 쿼리만 네트워크 디스크 쪽이 늦습니다. 쓰기 한 번의 시간을 재고, 그 시간이 처리량을 어떻게 묶는지 계산해 봅니다.

## 쓰기 한 번이 네트워크를 다녀옵니다

자주 읽는 데이터는 메모리 캐시에서 답합니다. 커밋은 다릅니다. 데이터베이스는 변경 기록이 디스크에 남았다는 답(`fsync`)을 받은 뒤에 성공을 알립니다([write()와 fsync 글](/posts/page-cache-fsync/)).

AWS EBS나 Google Cloud의 Persistent Disk 같은 네트워크 블록 스토리지는 서버 밖의 저장 장치를 디스크처럼 붙여 줍니다. PlanetScale 글에 따르면 읽고 쓸 때마다 데이터센터 안의 네트워크를 왕복합니다.

```bars
title: CPU에서 출발해 데이터를 받기까지
desc: PlanetScale 글의 어림값입니다. 막대는 로그 눈금입니다.
scale: log
rows:
  - { t: 메모리, v: 100, label: 약 100ns, tone: green }
  - { t: 로컬 NVMe SSD, v: 50000, label: 약 50µs, tone: green }
  - { t: 네트워크 블록 스토리지, v: 250000, label: 약 250µs, tone: orange }
  - { t: HDD 무작위 읽기, v: 2000000, label: 1~3ms, tone: red }
foot: "250 ÷ 50 = 5배입니다. 실제 값은 제품과 설정에 따라 다릅니다."
```

[AWS 문서](https://docs.aws.amazon.com/ebs/latest/userguide/general-purpose.html)는 gp3 볼륨의 지연을 "한 자릿수 밀리초"라고만 적습니다. Discord 글은 Persistent Disk의 평균 지연이 몇 밀리초, 직접 붙은 디스크가 약 0.5ms라고 적습니다.

## 지연, IOPS, 처리량은 다른 질문입니다

지연은 요청 한 건이 끝나기까지 걸린 시간입니다. IOPS는 1초에 끝난 요청 수이고, 처리량은 1초에 옮긴 바이트 수입니다. 큐 깊이는 장치에 동시에 걸어 둔 요청 수입니다. 넷은 이렇게 이어집니다.

- IOPS ≈ 큐 깊이 ÷ 지연
- 처리량 = IOPS × 블록 크기

연결 하나가 커밋을 하나씩 기다리면 큐 깊이는 1입니다. 지연이 250µs면 1초 ÷ 250µs = 초당 4,000번, 50µs면 20,000번이 한계입니다. 연결이 많으면 큐가 깊어져 IOPS는 오르지만 커밋 한 건의 시간은 줄지 않습니다.

네트워크 디스크에는 상한도 붙습니다. gp3의 기본값은 3,000 IOPS와 125MiB/s입니다. 16KiB씩 쓰면 3,000 × 16KiB ≈ 46.9MiB/s라 IOPS 상한에 먼저 닿습니다. 64KiB씩 쓰면 125MiB/s ÷ 64KiB = 2,000 IOPS에서 처리량 상한에 닿습니다.

상한보다 많이 보내면 요청은 줄을 섭니다. 평균 8건이 걸려 있는데 1초에 3,000건만 끝나면 한 건은 평균 8 ÷ 3,000 ≈ 2.7ms가 걸립니다. AWS는 성능을 가장 고르게 내려면 프로비저닝한 1,000 IOPS마다 평균 큐 깊이 1을 유지하라고 적습니다. 3,000 IOPS를 다 쓴다면 큐 깊이 3이고, 한 건의 지연은 3 ÷ 3,000 = 1ms입니다.

## 서버에서 쓰기 한 번의 시간을 잽니다

서버에서 `iostat`로 장치별 평균 지연을 봅니다. 아래는 sysstat 12.8.1 시험 코드에 든 `iostat -x` 예상 출력에서 고른 열입니다. 장애 중에는 `iostat -dxy 1`로 1초마다 봅니다.

```console
$ iostat -x
...
Device       r/s ... r_await ...     w/s ... w_await ...  aqu-sz  %util
sda         6.90 ...   12.58 ...    1.69 ...    9.61 ...    0.10   0.46
...
```

`r_await`와 `w_await`는 읽기와 쓰기 한 건의 평균 시간(ms)입니다([디스크 사용률 글](/posts/disk-await/)). 초당 건수에 한 건의 시간을 곱하면 평균 큐 길이가 됩니다. (6.90 × 12.58 + 1.69 × 9.61) ÷ 1,000 ≈ 0.10으로 `aqu-sz`와 같습니다.

커밋과 비슷한 쓰기만 재려면 그 디스크가 붙은 서버에서 fio로 4KiB를 쓸 때마다 `fdatasync`를 불러 기다립니다. `sync` 엔진은 한 번에 하나씩 보내므로 큐 깊이는 1입니다. `/mnt/data`는 잴 디스크의 마운트 위치로 바꾸고, `findmnt -T /mnt/data`의 `SOURCE`로 장치를 확인합니다. 아래 출력은 fio 3.43 소스에 있는 형식입니다. 숫자는 디스크마다 다르므로 `...`로 비웠습니다.

```console
$ work=$(mktemp -d /mnt/data/fio.XXXXXX) && cd "$work"
$ fio --name=commit --directory="$work" --size=64m --bs=4k --rw=write \
    --ioengine=sync --fdatasync=1 --runtime=30 --time_based
commit: (groupid=0, jobs=1): err= 0: pid=...
  write: IOPS=..., BW=...
...
  fsync/fdatasync/sync_file_range/syncfs:
    sync (usec): min=..., max=..., avg=..., stdev=...
    sync percentiles (usec):
...
     | 99.00th=[...], 99.50th=[...], 99.90th=[...], 99.95th=[...],
...
```

`sync percentiles`의 99.00th는 `fdatasync` 100번 중 99번이 이 시간 안에 끝났다는 뜻입니다. 단위는 fio가 골라 괄호에 적습니다. 로컬 NVMe와 네트워크 디스크에서 각각 재서 견주고, 같은 셸에서 `cd / && rm -r -- "$work"`로 지웁니다.

> [!WARNING]
> fio는 30초 동안 쓰기를 쏟아 같은 볼륨의 IOPS 한도를 데이터베이스와 나눠 씁니다. 운영 데이터베이스가 쓰는 디스크가 아니라 같은 종류의 시험용 볼륨에서 잽니다.

## 읽기만 로컬 SSD로 보낸 설계

Discord는 2022년 글에서 Google Cloud의 ScyllaDB 서버 디스크를 바꾼 과정을 밝혔습니다. 로컬 SSD는 빠르지만 서버가 다른 하드웨어로 옮겨지면 데이터가 지워지고, 디스크째 스냅샷을 뜰 수 없습니다.

그래서 로컬 SSD 여러 개를 리눅스 소프트웨어 RAID인 md로 RAID 0으로 묶고, 이것과 Persistent Disk를 다시 RAID 1로 묶었습니다. Persistent Disk에는 write-mostly 표시를 했습니다. [md(4)](https://man7.org/linux/man-pages/man4/md.4.html)에 따르면 이 표시를 한 장치는 다른 방법이 없을 때만 읽습니다.

```compare
title: write-mostly로 묶은 RAID 1에서 요청이 가는 곳
panels:
  - t: 읽기
    tone: green
    steps:
      - 로컬 SSD 묶음 | 평소에는 여기서만 읽습니다
      - 네트워크 디스크 | 로컬 쪽에서 못 읽을 때만 읽습니다
  - t: 쓰기
    tone: orange
    steps:
      - 두 장치에 함께 | 같은 내용을 씁니다
      - 둘 다 끝나야 완료 | write-behind를 켜지 않았을 때
```

쓰기는 두 장치가 모두 끝나야 완료로 알립니다. write-behind는 네트워크 디스크의 쓰기를 기다리지 않게 합니다. 이 기능은 write-intent bitmap과 mdadm의 `--write-behind`가 함께 있어야 켜집니다. 그래서 이 구성만으로는 커밋이 빨라지지 않습니다. Discord는 자기 서비스에서 쓰기 지연이 중요하지 않았다고 적었습니다.

dm-cache, lvm-cache, bcache는 쓰지 않았습니다. 시험한 방식은 로컬 쪽 불량 섹터를 다른 사본으로 고치지 못하거나 설정이 복잡했습니다. md RAID 1은 읽기 오류가 나면 다른 장치의 데이터로 그 블록을 덮어 고칩니다.

## 이미지 파일로 구성을 따라 해 봅니다

`mdadm`이 있는 시험용 리눅스 서버에서 256MiB 이미지 파일 두 개를 루프 장치(파일을 디스크처럼 쓰게 하는 장치)로 붙입니다. `ssd.img`를 로컬 SSD, `netdisk.img`를 네트워크 디스크로 칩니다. 속도 차이는 없고 구성만 봅니다.

```bash
work=$(mktemp -d /var/tmp/mdlab.XXXXXX) && cd "$work" &&
truncate -s 256M ssd.img netdisk.img &&
ssd=$(sudo losetup -f --show ssd.img) &&
net=$(sudo losetup -f --show netdisk.img) &&
echo "$ssd $net"
```

같은 셸에서 RAID 1을 만듭니다. `/dev/md/lab`이 이미 있으면 만들지 않고 `$md`를 빈 값으로 둡니다. 그래서 뒤의 명령이 기존 배열을 건드리지 않습니다. `--run`은 확인 질문을 건너뛰고, `--write-mostly`는 뒤에 적은 장치에만 표시를 합니다. 출력은 mdadm 4.6 소스의 메시지 형식을 따른 예시입니다.

```console
$ md= && test ! -e /dev/md/lab && sudo mdadm --create /dev/md/lab --run --level=1 \
    --raid-devices=2 --bitmap=none "$ssd" --write-mostly "$net" && md=/dev/md/lab
...
mdadm: array /dev/md/lab started.
$ sudo mdadm --wait "$md"
$ sudo mdadm --detail "$md" | grep -E 'State :|/dev/loop'
             State : clean
...      active sync   /dev/loop0
...      active sync writemostly   /dev/loop1
```

`--wait`로 처음 복사가 끝나길 기다린 뒤 보니 네트워크 디스크 쪽에 `writemostly`가 붙었습니다. `/dev/loop0`과 `/dev/loop1`은 예시이고, 실제로는 `echo`가 보여 준 이름이 나옵니다.

md(4)에 따르면 md는 쓰기 오류가 난 장치를 고장으로 표시하고 남은 장치로 계속 돕니다. 네트워크 디스크가 빠지면 데이터는 사라질 수 있는 로컬 SSD에만 남습니다. `State :`에 `degraded`가 보이면 바로 알려야 합니다.

로컬 SSD를 빼서 원래처럼 네트워크 디스크에서 읽게 해 봅니다. 실제 서버라면 네트워크 디스크가 `active sync`인지 먼저 확인합니다. 복사 중에 로컬 쪽을 빼면 온전한 사본이 없어집니다.

```console
$ sudo mdadm "$md" --fail "$ssd" --remove "$ssd"
mdadm: hot removed /dev/loop0 from /dev/md/lab
$ sudo mdadm --detail "$md" | grep -E 'State :|/dev/loop'
             State : clean, degraded
...      active sync writemostly   /dev/loop1
```

남은 장치가 write-mostly뿐이라 이제 읽기도 여기서 합니다. 빈 자리를 없애려면 mdadm(8)대로 `--grow --raid-devices=1 --force`를 씁니다. 끝나면 같은 셸에서 배열을 멈추고 루프 장치와 폴더를 지웁니다.

```console
$ sudo mdadm --stop "$md"
mdadm: stopped /dev/md/lab
$ sudo losetup -d "$ssd" "$net"
$ cd / && rm -r -- "$work"
```

> [!WARNING]
> `mdadm --create`는 장치에 RAID 정보를 새로 씁니다. 실제 디스크로 만들 때는 `lsblk`로 장치 이름과 크기를 확인하고 비어 있는 디스크에만 씁니다.
