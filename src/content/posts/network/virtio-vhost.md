---
title: "VM의 랜카드는 패킷을 어떻게 호스트로 넘길까"
description: "vCPU를 8개로 늘려도 네트워크 처리량이 그대로라면 호스트의 vhost 스레드 수와 VM의 virtio 큐 쌍 수를 확인합니다."
category: network
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "virtio-net은 게스트 메모리의 virtqueue로 패킷을 주고받습니다. vhost-net을 쓰면 호스트 커널의 vhost 스레드가 송신 큐를 읽어 패킷을 tap에 넘깁니다."
  - "libvirt에서 virtio 랜카드의 queues를 생략하면 송수신 큐가 한 쌍만 생깁니다. vhost-net의 기본 설정에서는 vCPU가 몇 개든 스레드 하나가 이 한 쌍을 맡습니다."
  - "이 예에서는 queues를 vCPU 수인 8로 바꾸고 VM을 껐다가 다시 켭니다. 게스트에서 ethtool -l로 확인한 최대 큐 쌍 수가 8인데 현재 값이 더 작으면 ethtool -L로 늘립니다."
tags: [virtio, vhost-net, vhost-user, virtqueue, 멀티큐, macvtap]
needs: [vm-create-button, macvlan-host]
next: [iommu-sriov, rss-rps-xps]
sources:
  - { t: "virtio 1.2 명세, 2.7 split virtqueue", u: "https://docs.oasis-open.org/virtio/virtio/v1.2/virtio-v1.2.html" }
  - { t: "libvirt 12.10.0, 랜카드 driver의 name과 queues", u: "https://gitlab.com/libvirt/libvirt/-/blob/v12.10.0/docs/formatdomain.rst" }
  - { t: "리눅스 6.12 소스, vhost 작업 스레드 만들기", u: "https://github.com/torvalds/linux/blob/v6.12/drivers/vhost/vhost.c#L652-L690" }
  - { t: "리눅스 6.12 소스, virtio_net의 기본 큐 수와 ethtool 채널", u: "https://github.com/torvalds/linux/blob/v6.12/drivers/net/virtio_net.c#L6549-L6554" }
  - { t: "QEMU 11.2.0 문서, vhost-user 프로토콜", u: "https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/docs/interop/vhost-user.rst" }
---

KVM에서 가상 머신(VM) `web-01`의 가상 CPU(vCPU)를 2개에서 8개로 늘렸다고 해 봅니다. 웹 요청은 더 빨리 처리하는데 네트워크 처리량은 그대로입니다. VM 안을 보니 vCPU 하나만 패킷 처리로 바쁘고 나머지 일곱 개는 한가합니다.

## 호스트에서 vhost 스레드를 세어 봅니다

[호스트에서 VM 한 대는 QEMU 프로세스 하나로 보입니다](/posts/vm-create-button/). vCPU마다 스레드가 하나씩 있습니다. vhost-net을 쓰면 호스트 커널의 vhost 스레드가 패킷 처리를 맡습니다.

`web-01`에서 vhost를 쓰는 장치는 virtio 랜카드 하나뿐입니다. libvirt 시스템 연결을 쓰는 호스트에서 QEMU의 프로세스 ID(PID)를 읽습니다. 이 프로세스에서 이름이 `vhost-`로 시작하는 스레드를 셉니다.

아래는 리눅스 6.12의 `vhost.c`에 나온 이름 규칙과 `ps(1)`, `uniq(1)`의 출력 형식을 따른 예입니다.

```console
$ pid=$(sudo cat /run/libvirt/qemu/web-01.pid)
$ ps -T -p "$pid" -o comm= | grep '^vhost-' | sort | uniq -c
      1 vhost-364936
```

맨 앞의 `1`이 스레드 수입니다. `vhost-` 뒤에는 커널에 작업 스레드 생성을 요청한 스레드의 ID가 붙습니다. 이 예에서는 QEMU의 주 스레드가 요청했으므로 `364936`은 QEMU의 PID입니다.

리눅스 6.4부터 vhost 스레드는 QEMU 프로세스에 속합니다. 6.3까지는 별도 커널 스레드이므로 `ps -e`로 찾습니다.

VM 안에서 `ethtool -l`로 채널 수를 확인합니다. 채널은 인터럽트 하나와 이를 일으키는 큐를 묶은 단위입니다. `virtio_net`의 `Combined`는 수신 큐와 송신 큐를 하나씩 묶은 쌍의 수입니다.

출력은 ethtool 7.2와 리눅스 6.12의 `virtio_net` 소스를 따른 예입니다.

```console
$ ethtool -l eth0
Channel parameters for eth0:
Pre-set maximums:
...
Combined:	1
Current hardware settings:
...
Combined:	1
```

`Combined`가 두 번 나옵니다. `Pre-set maximums`는 최댓값, `Current hardware settings`는 현재 값입니다. 둘 다 1이므로 게스트에서만 설정을 바꿔서는 큐를 더 늘릴 수 없습니다.

다만 이 숫자만으로는 큐가 부족해서 처리량이 늘지 않았는지 알 수 없습니다. 먼저 큐와 vhost 스레드가 어떻게 연결되는지 살펴봅니다.

## 호스트에서 누가 패킷을 처리할까

QEMU의 e1000은 실제 랜카드를 흉내 냅니다. virtio는 가상 장치용 규격입니다. virtio-net에서는 게스트와 호스트가 **virtqueue**라는 큐로 패킷을 주고받습니다. 호스트에서 이 큐를 읽는 방식은 여러 가지입니다.

| 방식 | 게스트가 보는 장치 | 패킷을 처리하는 곳 |
| --- | --- | --- |
| e1000 에뮬레이션 | 인텔 82540EM 랜카드 | QEMU가 랜카드의 레지스터 동작을 흉내 냄 |
| virtio-net + QEMU | virtio 장치 | QEMU 프로세스가 virtqueue를 읽음 |
| virtio-net + vhost-net | virtio 장치 | 호스트 커널의 vhost 스레드가 virtqueue를 읽음 |
| virtio-net + vhost-user | virtio 장치 | OVS-DPDK 같은 다른 사용자 프로세스가 virtqueue를 읽음 |

e1000 드라이버는 송신 큐의 끝을 가리키는 레지스터 `TDT`에 값을 씁니다. 이때 메모리 주소로 레지스터에 접근하는 방식(MMIO)을 쓰면 [VM exit](/posts/vm-create-button/)가 일어납니다.

KVM은 `KVM_EXIT_MMIO`로 쓰기 요청을 QEMU에 넘깁니다. QEMU 11.2.0의 `hw/net/e1000.c`에서는 이 요청을 처리할 때 `start_xmit()`을 호출해 패킷을 보냅니다.

## virtqueue에 패킷 정보를 어떻게 기록할까

virtio-net에서는 게스트와 호스트가 메모리를 함께 씁니다. virtio 1.2 명세는 split virtqueue를 게스트 메모리의 세 영역으로 나눕니다.

- **descriptor table**의 각 칸에는 패킷을 담는 버퍼의 게스트 물리 주소와 길이를 적습니다. 한 칸은 16바이트입니다. 큐 크기가 256이면 표의 크기는 16 × 256 = 4,096바이트입니다.
- **available ring**에는 게스트가 장치에 맡길 칸의 번호를 적습니다. 여러 칸을 연결했다면 첫 칸의 번호만 적습니다.
- **used ring**에는 장치가 처리를 마친 뒤 첫 칸의 번호와 버퍼에 쓴 바이트 수를 적습니다.

게스트는 available ring에 번호를 적은 뒤 필요할 때만 장치에 알립니다. 이 알림을 notify 또는 kick이라고 합니다.

## vhost-net은 패킷을 어떻게 넘길까

VM을 시작할 때 libvirt나 QEMU가 `/dev/vhost-net`을 엽니다. 프로세스가 연 장치나 파일을 구별하는 번호를 파일 디스크립터라고 합니다. QEMU는 이 장치의 파일 디스크립터로 게스트 메모리 배치와 virtqueue 주소를 커널에 알려 줍니다.

게스트는 virtio PCI 장치의 지정된 주소에 값을 써서 kick을 보냅니다. QEMU는 [`KVM_IOEVENTFD`](https://github.com/torvalds/linux/blob/v6.12/Documentation/virt/kvm/api.rst#L2052-L2075)로 이 주소에 eventfd를 연결합니다. eventfd는 신호를 주고받는 데 쓰는 파일 디스크립터입니다.

이제 VM exit가 일어나도 KVM은 QEMU를 거치지 않고 eventfd로 vhost 스레드에 알립니다. 아래는 가상 네트워크 장치인 tap으로 패킷을 보낼 때 kick과 완료 인터럽트를 모두 쓰는 예입니다.

```seq
title: vhost-net에서 게스트가 패킷 하나를 보낼 때
actors: [게스트 드라이버, KVM, vhost 스레드, tap]
msgs:
  - { note: descriptor와 available ring에 기록, at: 게스트 드라이버 }
  - { from: 게스트 드라이버, to: KVM, t: kick 주소에 쓰기 }
  - { from: KVM, to: vhost 스레드, t: eventfd 신호, d: QEMU를 거치지 않음, tone: blue }
  - { note: 게스트 메모리에서 패킷 읽기, at: vhost 스레드 }
  - { from: vhost 스레드, to: tap, t: 패킷 전달, tone: green }
  - { note: used ring에 번호 기록, at: vhost 스레드 }
  - { from: vhost 스레드, to: KVM, t: irqfd 신호, dash: true }
  - { from: KVM, to: 게스트 드라이버, t: 인터럽트, d: 보내기 끝, dash: true }
```

완료 알림이 필요하면 vhost 스레드는 [`KVM_IRQFD`](https://github.com/torvalds/linux/blob/v6.12/Documentation/virt/kvm/api.rst#L3157-L3170)로 연결한 eventfd에 신호를 보냅니다. 그러면 KVM이 게스트에 인터럽트를 보냅니다. 그림에서 ‘보내기 끝’은 게스트가 송신 버퍼를 다시 써도 된다는 뜻입니다.

vhost-user에서는 별도의 사용자 프로세스가 큐를 읽습니다. 두 프로세스가 같은 virtqueue를 보도록 VM을 시작할 때 memfd 같은 공유 메모리를 씁니다. QEMU는 유닉스 도메인 소켓으로 상대 프로세스에 메모리의 파일 디스크립터를 넘깁니다. DPDK 같은 패킷 처리 도구를 쓰면 kick을 기다리지 않고 큐를 계속 확인하기도 합니다.

## 큐를 한 쌍에서 여덟 쌍으로 늘리려면

`web-01`의 랜카드 설정에는 `queues`가 없어 libvirt가 tap 큐를 하나만 엽니다. QEMU 11.2.0은 libvirt가 넘긴 tap 파일 디스크립터 수로 큐 수를 정합니다. QEMU에 `queues`도 파일 디스크립터도 넘기지 않으면 기본값은 1입니다.

vhost-net을 쓰면 큐 쌍마다 `/dev/vhost-net`을 따로 엽니다. 리눅스 6.12 커널은 QEMU가 소유자로 등록할 때마다 기본적으로 작업 스레드를 하나씩 만듭니다. 그래서 vCPU가 8개여도 큐가 한 쌍이면 스레드 하나가 송수신을 맡습니다.

여러 CPU가 큐를 나눠 맡으면 처리량이 늘 수 있습니다. 호스트에서 `sudo virsh edit web-01`로 VM 설정을 엽니다. `br0`에 연결한 랜카드를 찾아 `driver` 요소에 `queues='8'`을 지정합니다. `driver`가 없으면 아래처럼 추가합니다.

`name='vhost'`는 vhost-net을 쓰라는 뜻입니다. `name`을 생략하면 libvirt는 vhost-net을 우선 쓰고, 쓸 수 없으면 QEMU에 처리를 맡깁니다.

```xml
<interface type='bridge'>
  <source bridge='br0'/>
  <model type='virtio'/>
  <driver name='vhost' queues='8'/>
</interface>
```

`virsh edit`는 저장된 설정만 바꿉니다. VM을 껐다가 다시 켜고 호스트에서 스레드를 셉니다. 출력은 앞과 같은 `ps`, `uniq` 형식의 예입니다.

```console
$ pid=$(sudo cat /run/libvirt/qemu/web-01.pid)
$ ps -T -p "$pid" -o comm= | grep '^vhost-' | sort | uniq -c
      8 vhost-364937
```

vhost 스레드가 8개로 늘었습니다. 게스트는 큐를 몇 쌍 쓸까요? 리눅스 4.10부터 `virtio_net`은 초기화할 때 최대 큐 쌍 수와 온라인 vCPU 수를 비교합니다. 둘 중 작은 값이 기본값입니다.

VM 안에서 `ethtool -l`로 확인한 `Combined` 값이 둘 다 8이면 그대로 둡니다. 최댓값이 8인데 현재 값이 더 작다면 `ethtool -L`로 늘립니다. 이때 드라이버가 채널 수 변경을 지원해야 합니다. 출력은 ethtool 7.2 형식을 따른 예입니다.

```console
$ sudo ethtool -L eth0 combined 8
$ ethtool -l eth0
Channel parameters for eth0:
Pre-set maximums:
...
Combined:	8
Current hardware settings:
...
Combined:	8
```

이제 두 값이 모두 8입니다. `ethtool -L`은 설정을 저장하지 않습니다. 부팅 때 따로 설정하지 않으면 드라이버가 기본값을 다시 정합니다.

`queues`가 온라인 vCPU 수보다 크면 리눅스 게스트는 기본적으로 vCPU 수만큼만 큐 쌍을 씁니다. 호스트는 남는 큐 쌍에도 vhost 스레드와 tap 큐를 준비합니다.

## tap과 macvtap은 어디에 붙을까

`web-01`에서는 vhost-net이 tap에 패킷을 넘깁니다. macvtap도 쓸 수 있습니다. 사용자 프로세스는 두 장치를 파일처럼 열어 이더넷 프레임을 읽고 씁니다.

libvirt의 `type='bridge'`와 기본 NAT 네트워크(`type='network'`)는 tap을 씁니다. libvirt가 호스트에 `vnet0` 같은 tap 인터페이스를 만들어 리눅스 브리지에 연결합니다. 호스트는 브리지에 IP 주소를 두면 VM과 통신할 수 있습니다.

`type='direct'`를 지정하면 macvtap을 씁니다. 예를 들어 호스트의 `eth0` 아래에 macvlan 인터페이스를 만들고 `/dev/tapN` 문자 장치를 붙입니다. 별도의 리눅스 브리지는 거치지 않습니다.

[macvlan과 같은 이유](/posts/macvlan-host/)로 VM은 macvtap을 거쳐 호스트의 `eth0` 주소와 직접 통신할 수 없습니다. 호스트에서 VM을 관리하거나 감시해야 한다면 tap과 브리지를 고릅니다.
