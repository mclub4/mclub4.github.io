---
title: "ring buffer가 가득 차면 버릴까, 덮어쓸까"
description: "dmesg에서 부팅 기록이 사라지거나 랜카드가 새 패킷을 놓칠 수 있는 이유를 여덟 칸짜리 배열로 살펴봅니다."
category: linux
level: 3
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "커널은 로그를 담는 ring buffer에 자리가 모자라면 가장 오래된 기록부터 덮어씁니다."
  - "랜카드는 받을 자리가 모자라면 새로 온 패킷을 버릴 수 있습니다."
  - "쓰는 쪽이 기다릴 수 있다면 한 칸이 빌 때까지 새 값을 보류할 수도 있습니다."
tags: [ring buffer, dmesg, printk, RX ring, circ_buf]
needs: []
next: [nic-rx-path, ebpf, xdp]
sources:
  - { t: "Linux 매뉴얼: dmesg(1)", u: "https://man7.org/linux/man-pages/man1/dmesg.1.html" }
  - { t: "리눅스 커널 문서: /dev/kmsg에서 커널 로그 읽기", u: "https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/testing/dev-kmsg" }
  - { t: "리눅스 커널 문서: Circular Buffers", u: "https://docs.kernel.org/core-api/circular-buffers.html" }
  - { t: "리눅스 6.12 소스: printk의 로그 저장과 읽기", u: "https://github.com/torvalds/linux/blob/v6.12/kernel/printk/printk_ringbuffer.c" }
  - { t: "리눅스 커널 문서: 수신 버퍼 부족과 패킷 손실", u: "https://docs.kernel.org/networking/statistics.html" }
---

서버를 켤 때 디스크를 찾는 데 한참 걸렸습니다. 다음 날 원인을 알아보려고 `dmesg`로 리눅스 커널이 남긴 기록을 봅니다. 로그가 수없이 많지만 맨 위까지 올라가도 디스크를 찾던 때의 기록은 없습니다.

서버에서 `dmesg` 출력의 첫 줄만 봅니다. `sed`로 첫 번째 닫는 대괄호 뒤를 잘라 냅니다. [`dmesg` 소스 코드](https://github.com/util-linux/util-linux/blob/v2.42.4/sys-utils/dmesg.c#L1236-L1241)의 출력 형식을 따른 예시입니다.

```console
$ sudo dmesg | sed -n '1s/].*/]/p'
[65563.159086]
```

대괄호 안의 숫자는 부팅 후 몇 초가 지났을 때 로그가 찍혔는지 알려 줍니다. 첫 줄부터 약 65,563초입니다. 18시간이 64,800초(18 × 3,600초)니까 가장 오래된 로그도 **부팅하고 18시간이 지나서** 찍혔습니다.

커널은 `printk()`라는 함수로 로그를 남깁니다. 로그를 담아 두는 메모리 공간은 크기가 정해져 있습니다. 자리가 모자라면 가장 오래된 기록부터 덮어씁니다. 그래서 같은 경고가 쉴 새 없이 쌓이면 조금 전까지 보이던 부팅 기록이 밀려날 수 있습니다.

## 7번 칸 다음은 0번입니다

커널은 로그를 **ring buffer**에 담습니다. 크기가 정해진 배열을 끝까지 쓰면 다시 첫 칸으로 돌아오는 구조입니다. 여덟 칸짜리 배열이라면 7번 칸 다음에 쓸 자리는 0번입니다.

어디까지 썼고 어디까지 읽었는지는 두 숫자로 표시할 수 있습니다. 여기서는 다음에 쓸 칸을 `head`, 다음에 읽을 칸을 `tail`이라고 부릅니다.

```ring
title: 6번 칸부터 A, B, C, D를 차례로 넣었습니다
size: 8
cells:
  - { t: C, tone: blue }
  - { t: D, tone: blue }
  - { t: "2", tone: green }
  - "3"
  - "4"
  - "5"
  - { t: A, tone: orange }
  - { t: B, tone: blue }
marks:
  - { at: 6, t: tail, tone: orange }
  - { at: 2, t: head, tone: green }
center: "맨 위가 0번\n시계 방향"
foot: 빈칸에는 칸 번호를 적었습니다.
```

배열을 0번부터 훑으면 C와 D가 먼저 보입니다. 그래도 꺼낼 때는 `tail`이 가리키는 A부터 읽습니다. A를 꺼내면 `tail`만 7로 바꿉니다. B, C, D를 한 칸씩 앞으로 옮길 필요가 없습니다.

## 끝에 닿으면 어떻게 돌아갈까

칸 번호가 7일 때 1을 더하면 8입니다. 8을 8로 나눈 나머지는 0이니 첫 칸으로 돌아옵니다. 셸에서 나머지를 구하는 연산자는 `%`입니다.

내 PC의 Bash에서 `% 8`과 `& 7`을 비교합니다. [Bash 매뉴얼](https://man7.org/linux/man-pages/man1/bash.1.html)의 산술 규칙으로 계산한 예시입니다.

```console
$ for i in 6 7 8 9 10; do echo "$i $((i % 8)) $((i & 7))"; done
6 6 6
7 7 7
8 0 0
9 1 1
10 2 2
```

첫 번째 열은 원래 수입니다. 두 번째는 8로 나눈 나머지, 세 번째는 원래 수에 `& 7`을 적용한 값입니다. 오른쪽 두 열이 똑같습니다.

`&`는 두 수를 2진수로 놓고 같은 자리의 숫자가 둘 다 1일 때만 1을 남깁니다. 10은 2진수로 `1010`, 7은 `0111`입니다. 둘을 한 자리씩 비교하면 `0010`, 곧 2가 됩니다.

2진수의 각 자리는 오른쪽부터 1, 2, 4, 8, 16을 뜻합니다. 네 번째 자리부터는 모두 8의 배수입니다. 그래서 오른쪽 세 자리만 남기면 8로 나눈 나머지가 됩니다. 7처럼 남길 자리를 고르는 값을 마스크라고 합니다.

칸 수가 8, 16, 32처럼 **2의 거듭제곱**이면 칸 수에서 1을 뺀 값을 마스크로 씁니다. 커널 예제에서 `size`는 칸 수입니다. 한 칸을 채울 때마다 `head`를 `(head + 1) & (size - 1)`로 바꿉니다.

## 아홉 번째가 들어오면 무엇이 사라질까

이번에는 그림에서 A를 꺼내지 않고 E부터 H까지 마저 넣습니다. 여덟 칸이 다 찼으니 가득 찼다는 표시를 따로 해 둡니다. 다음에 쓸 칸도, 다음에 읽을 칸도 A가 있는 6번입니다.

**I로 덮어쓰면 A가 사라집니다.** 이제 B부터 I까지 남습니다. 커널 로그가 이 방식을 씁니다. 그래야 부팅 때 로그가 꽉 찼더라도 방금 난 오류를 남길 수 있습니다. 실제 로그는 길이가 제각각이라 긴 메시지 하나가 오래된 기록 여러 개를 밀어낼 수도 있습니다.

**새로 온 I를 버리면 A부터 H까지 남습니다.** 랜카드가 패킷을 받을 때 이런 일이 생깁니다. 패킷은 네트워크로 주고받는 데이터 조각입니다. 예를 들어 [`igb` 드라이버](https://github.com/torvalds/linux/blob/v6.12/drivers/net/ethernet/intel/igb/igb_main.c#L9067-L9135)는 패킷을 저장할 메모리 주소를 링 버퍼에 적어 둡니다. 이 버퍼를 수신 링(RX ring)이라고 합니다. 드라이버가 다음 패킷을 받을 자리를 마련하기 전에 수신 공간이 다 차면 새로 온 패킷을 놓칠 수 있습니다.

```widget
title: 가득 채운 다음 하나 더 넣어 보세요
desc: 맨 처음 넣은 값과 방금 넣은 값 중 어느 쪽이 남는지 보세요.
name: ringbuffer
```

쓰는 쪽이 기다릴 수 있다면 A와 I를 모두 살릴 수 있습니다. 읽는 쪽이 A를 꺼낼 때까지 기다렸다가 그 자리에 I를 씁니다. 이렇게 자리가 날 때까지 쓰기를 멈추는 방식을 블로킹이라고 합니다.

## 한 칸을 왜 비워 둘까

앞에서 A부터 H까지 넣었을 때 `head`와 `tail`은 모두 6이었습니다. 여기서 여덟 개를 다 꺼내면 `tail`이 한 바퀴 돌아 다시 6입니다. 두 숫자만 보면 가득 찼는지 비었는지 알 수 없습니다.

리눅스 커널의 [`circ_buf` 예제](https://docs.kernel.org/core-api/circular-buffers.html)는 한 칸을 늘 비워 둡니다. 그러면 `head`와 `tail`이 같을 때는 비어 있습니다. `head` 바로 다음 칸에 `tail`이 있으면 가득 찼습니다.

```compare
title: 6번 칸부터 넣어서 가득 찬 두 배열
desc: 맨 윗줄은 칸 번호입니다. 빈칸은 점으로 표시했습니다.
panels:
  - t: 가득 찼다고 표시
    tone: blue
    code: |2
           0 1 2 3 4 5 6 7
           C D E F G H A B
      head             ^
      tail             ^
    note: "8개를 넣으면 `head`와 `tail`이 모두 6입니다."
  - t: 한 칸 비우기
    tone: green
    code: |2
           0 1 2 3 4 5 6 7
           C D E F G . A B
      head           ^
      tail             ^
    note: "7개를 넣으면 `head`는 5, `tail`은 6입니다."
```

한 칸을 비우는 쪽은 4번 칸에 G를 넣고 멈춥니다. 5번 칸에 H를 넣으면 `head`가 6이 돼서 `tail`과 같아지기 때문입니다.

## 쓰는 쪽과 읽는 쪽이 동시에 움직여도 될까

한 칸을 비워 두고 **가득 차면 쓰기를 멈추는** 커널 예제에서는 양쪽이 동시에 일할 수 있습니다. 값을 넣는 쪽을 생산자, 꺼내는 쪽을 소비자라고 합니다. 한 번에 생산자 하나만 `head`를 바꾸고 소비자 하나만 `tail`을 바꿉니다.

두 숫자를 각자 바꿔도 **메모리에 접근하는 순서**가 중요합니다. 첫 그림에서 생산자는 2번 칸에 E를 쓰고 `head`를 3으로 바꿉니다. 다른 CPU에서 일하는 소비자에게는 `head`가 바뀐 사실이 먼저 보일 수 있습니다. 그러면 소비자는 E가 들어온 줄 알고 2번 칸에 남아 있던 예전 값을 읽을 수 있습니다.

[커널 문서의 예제](https://docs.kernel.org/core-api/circular-buffers.html#the-consumer)를 여덟 칸에 맞춰 줄인 의사 코드입니다. 생산자와 소비자는 서로 다른 잠금을 씁니다. 생산자는 `CIRC_SPACE()`로 더 넣을 수 있는 칸 수를 확인합니다.

```c
/* 생산자 */
spin_lock(&producer_lock);
int head = ring.head;
int tail = READ_ONCE(ring.tail);
if (CIRC_SPACE(head, tail, 8) >= 1) {
    ring.buf[head] = value;
    smp_store_release(&ring.head, (head + 1) & 7);
}
spin_unlock(&producer_lock);
```

생산자는 E를 쓴 뒤 `smp_store_release()`로 `head`를 갱신합니다. 소비자가 `smp_load_acquire()`로 새 `head`를 읽으면 E도 볼 수 있습니다. 소비자는 `CIRC_CNT()`로 읽을 값이 있는지 확인합니다.

```c
/* 소비자 */
spin_lock(&consumer_lock);
int head = smp_load_acquire(&ring.head);
int tail = ring.tail;
if (CIRC_CNT(head, tail, 8) >= 1) {
    consume(ring.buf[tail]);
    smp_store_release(&ring.tail, (tail + 1) & 7);
}
spin_unlock(&consumer_lock);
```

앞에서 G까지 넣었을 때는 `CIRC_SPACE(5, 6, 8)`이 0입니다. 소비자는 A를 다 읽은 뒤 `smp_store_release()`로 `tail`을 7로 옮깁니다. 생산자가 `READ_ONCE()`로 7을 읽으면 `CIRC_SPACE(5, 7, 8)`은 1입니다.

이때도 `head`는 여전히 5입니다. 생산자는 5번 칸에 H를 쓰고 소비자가 방금 읽은 6번 칸을 비워 둡니다. 6번 칸에 쓰려면 소비자가 B까지 꺼내야 합니다. 늘 한 칸이 비어 있으니 생산자는 두 번 써야 소비자가 읽던 칸에 닿고, 그 사이에 잠금을 한 번 풀었다가 다시 잡습니다. [커널 문서](https://docs.kernel.org/core-api/circular-buffers.html)의 생산자 코드에는 이 `spin_unlock()`과 다음 `spin_lock()`이 필요한 순서를 지켜 준다는 주석이 있습니다. 그래서 소비자가 칸을 비웠다는 `tail` 값을 읽는 일이 같은 칸에 새로 쓰는 일보다 먼저 일어납니다.

여덟 칸을 다 쓰고 덮어쓰는 방식에는 별도의 동기화가 필요합니다. 소비자가 6번 칸의 A를 읽는 도중에 생산자가 그 자리에 I를 쓸 수 있기 때문입니다. 실제로 [커널 로그를 읽는 코드](https://github.com/torvalds/linux/blob/v6.12/kernel/printk/printk_ringbuffer.c#L1901-L1943)는 내용을 복사한 뒤 기록의 상태와 일련번호를 다시 확인합니다.

## 부팅 기록은 어디서 다시 찾을까

잠시 뒤 같은 서버에서 처음 쓴 명령을 두 번 연달아 실행해 봅니다. `dmesg` 소스 코드의 출력 형식을 따른 예시입니다.

```console
$ sudo dmesg | sed -n '1s/].*/]/p'
[65613.201888]
$ sudo dmesg | sed -n '1s/].*/]/p'
[65613.201888]
```

처음에는 약 65,563초였는데 이제는 약 65,613초입니다. 맨 앞에 보이는 기록이 약 50초 뒤로 밀렸습니다. 그런데 방금 연달아 실행한 두 명령은 같은 시각을 보여 줍니다. `dmesg`로 로그를 읽기만 하면 그 자리가 비지 않습니다.

첫 줄의 시각만으로 덮어쓰기가 원인이라고 단정할 수는 없습니다. 누군가 커널 로그를 지운 뒤에도 첫 줄이 달라질 수 있습니다.

systemd를 쓰는 서버에서는 [`sudo journalctl -k`](https://man7.org/linux/man-pages/man1/journalctl.1.html)로 이번 부팅 때 커널이 남긴 로그를 찾아봅니다. [`systemd-journald`](https://man7.org/linux/man-pages/man8/systemd-journald.service.8.html)는 커널 로그를 읽어 따로 저장하는 서비스입니다. 이 서비스가 미리 받아 둔 로그가 남아 있다면 디스크를 찾던 때의 기록도 여기서 볼 수 있습니다. `-k`는 따로 정하지 않으면 이번 부팅(`-b 0`)만 보여 줍니다. 서버를 그사이 다시 켰다면 `sudo journalctl -k -b -1`로 직전 부팅을 봅니다. 직전 부팅의 기록은 저널을 디스크(`/var/log/journal`)에 저장하는 서버에만 남습니다.

부팅 때마다 로그가 밀린다면 커널 로그 버퍼를 키웁니다. 부팅 옵션 [`log_buf_len=`](https://www.kernel.org/doc/html/v6.12/admin-guide/kernel-parameters.html)은 printk ring buffer의 크기를 바이트로 정합니다. 값은 2의 거듭제곱이어야 하고, 커널 설정 `LOG_BUF_SHIFT`로 정한 최소 크기보다 커야 합니다. 예를 들어 `log_buf_len=4M`처럼 씁니다.

랜카드 쪽은 서버에서 `ethtool -g <장치>`로 수신 링의 크기를, `ethtool -S <장치>`로 드라이버가 센 버린 패킷 수를 봅니다. 자세한 확인 순서는 [수신 경로 글](/posts/nic-rx-path/)에 있습니다.
