---
title: "macvtap으로 붙인 VM 두 대는 왜 서로 통하지 않을까"
description: "libvirt에서 mode를 적지 않은 direct 인터페이스가 vepa로 동작해, 같은 호스트의 VM끼리 ping이 실패하는 이유와 고치는 법을 봅니다."
category: network
level: 2
date: 2026-12-30
checked: 2026-12-30
tldr:
  - "libvirt의 type='direct' 인터페이스에서 mode를 생략하면 vepa가 됩니다. vepa는 같은 호스트의 VM에게 가는 프레임도 랜카드 밖 스위치로 내보냅니다."
  - "스위치가 프레임을 들어온 포트로 돌려보내는 hairpin(reflective relay)을 지원하지 않으면, 같은 랜카드에 vepa로 붙은 VM끼리는 ARP부터 닿지 않습니다."
  - "두 VM을 모두 mode='bridge'로 바꾸면 호스트 안에서 바로 주고받습니다. libvirt는 실행 중인 VM의 mode를 바꾸지 못하므로 VM을 완전히 껐다가 다시 켭니다."
tags: [macvtap, libvirt, vepa, hairpin, KVM, 가상 머신]
needs: [virtio-vhost, macvlan-host]
next: [iommu-sriov, docker-network]
sources:
  - { t: "libvirt 12.10.0, 도메인 XML의 Direct attachment to physical interface", u: "https://gitlab.com/libvirt/libvirt/-/blob/v12.10.0/docs/formatdomain.rst" }
  - { t: "iproute2 7.4.0 매뉴얼, ip-link(8)의 macvlan과 macvtap 모드", u: "https://github.com/iproute2/iproute2/blob/v7.4.0/man/man8/ip-link.8.in#L1642-L1700" }
  - { t: "리눅스 6.12 소스, macvlan의 모드별 송신과 수신", u: "https://github.com/torvalds/linux/blob/v6.12/drivers/net/macvlan.c#L295-L556" }
  - { t: "libvirt 12.10.0 소스, 실행 중인 direct 인터페이스의 mode 변경 거부", u: "https://gitlab.com/libvirt/libvirt/-/blob/v12.10.0/src/qemu/qemu_hotplug.c#L4221-4282" }
  - { t: "libvirt 위키, macvtap 게스트가 호스트에 닿지 않을 때", u: "https://wiki.libvirt.org/TroubleshootMacvtapHostFail.html" }
---

KVM 호스트 `kvm-01`의 랜카드 `eth0`에 VM `web-01`(192.0.2.11)과 `web-02`(192.0.2.12)를 붙였습니다. 리눅스 브리지 없이 랜카드에 바로 붙이는 libvirt의 `type='direct'` 방식입니다. 두 VM 모두 게이트웨이 192.0.2.1과는 잘 통합니다. 그런데 `web-01`에서 `web-02`로 `ping`을 보내면 응답이 없습니다.

원인은 VM이 랜카드에 붙은 모드에 있습니다. 호스트에서 모드를 읽어 원인을 찾고, VM마다 설정 한 줄을 바꿔 서로 통하게 한 뒤 확인합니다. 두 VM의 인터페이스 설정은 똑같이 아래와 같습니다.

```xml
<interface type='direct'>
  <source dev='eth0'/>
  <model type='virtio'/>
</interface>
```

## 적지 않은 mode가 vepa로 들어갑니다

`type='direct'`를 쓰면 libvirt가 `eth0` 아래에 macvtap 인터페이스를 만듭니다. macvtap은 macvlan 인터페이스에 VM이 프레임을 읽고 쓰는 문자 장치 `/dev/tapN`을 더한 것입니다. 여기서 `eth0`을 부모, macvtap을 자식이라고 부릅니다.

호스트에서 `web-01`이 어느 장치에 붙었는지 봅니다. 아래는 libvirt 12.10.0의 `virsh` 소스가 만드는 표 형식을 따른 예시입니다.

```console
$ sudo virsh domiflist web-01
 Interface   Type     Source   Model    MAC
-----------------------------------------------------------
 macvtap0    direct   eth0     virtio   52:54:00:6d:90:11
```

`Interface`는 호스트 쪽 자식 이름, `Source`는 부모입니다. 같은 호스트에서 실행 중인 설정을 XML로 꺼내 봅니다. 아래 출력도 libvirt 소스의 XML 형식을 따른 예시입니다.

```console
$ sudo virsh dumpxml web-01 | grep -A3 "<interface type='direct'"
    <interface type='direct'>
      <mac address='52:54:00:6d:90:11'/>
      <source dev='eth0' mode='vepa'/>
      <target dev='macvtap0'/>
```

설정에 없던 `mode='vepa'`가 보입니다. libvirt는 XML을 읽을 때 [mode가 없으면 vepa를 넣습니다](https://gitlab.com/libvirt/libvirt/-/blob/v12.10.0/src/conf/domain_conf.c#L10417-10421). 커널이 실제로 쓰는 값은 같은 호스트에서 `ip -d`로 봅니다. 출력은 iproute2 7.4.0 소스의 형식을 따른 예시입니다.

```console
$ ip -d link show dev macvtap0 | grep -o 'macvtap mode [a-z]*'
macvtap mode vepa
```

`ip link`로 직접 만들 때도 [기본 모드는 vepa입니다](https://github.com/iproute2/iproute2/blob/v7.4.0/man/man8/ip-link.8.in#L1670-L1676).

## vepa는 옆 VM에게 보낼 프레임도 스위치로 내보냅니다

`web-01`은 `web-02`의 MAC 주소를 모르므로 먼저 ARP 요청을 브로드캐스트로 보냅니다. vepa 모드의 macvtap은 이 프레임을 다른 자식에게 복사하지 않고 `eth0`으로만 내보냅니다.

스위치는 보통 [프레임이 들어온 포트로는 다시 보내지 않습니다](/posts/switch-fdb/). 들어온 포트로 돌려보내는 동작을 hairpin이라고 합니다. 가상 머신용 브리지 표준인 IEEE 802.1Qbg(Edge Virtual Bridging)에서는 reflective relay라고 부릅니다. libvirt 문서도 요즘 스위치는 대개 이 기능이 없다고 적습니다.

```seq
title: vepa 모드에서 web-01이 web-02를 찾을 때
actors: [web-01, eth0, 스위치, web-02]
msgs:
  - { from: web-01, to: eth0, t: ARP 요청, d: 다른 자식에게 복사하지 않음 }
  - { from: eth0, to: 스위치, t: ARP 요청 }
  - { note: 들어온 포트로는 보내지 않음, at: 스위치, tone: red }
  - { from: 스위치, to: web-02, t: 도착 못 함, lost: true, tone: red }
foot: 스위치 포트에 hairpin 설정이 없는 경우입니다. 게이트웨이처럼 다른 포트에 있는 장비에는 닿습니다.
```

그래서 `web-01`의 이웃 표에는 `web-02`가 실패로 남습니다. `web-01` 안에서 확인합니다.

```console
$ ip neigh show 192.0.2.12
192.0.2.12 dev enp1s0 FAILED
```

스위치가 프레임을 돌려보내면 커널은 목적지 MAC 주소를 보고 `web-02`의 자식에게 넘깁니다. vepa가 동작하려면 스위치의 도움이 필요하다는 뜻입니다.

## 모드마다 같은 부모의 VM끼리 가는 길이 다릅니다

| 모드 | 같은 부모에 붙은 VM끼리 | 쓰는 곳 |
| --- | --- | --- |
| `vepa` | 스위치가 돌려보낼 때만 | VM끼리 통신도 바깥 스위치를 거치게 할 때 |
| `bridge` | 양쪽이 모두 `bridge`면 호스트 안에서 바로 | 같은 호스트의 VM끼리 통해야 할 때 |
| `private` | 스위치가 돌려보낸 브로드캐스트도 받지 않음 | VM끼리 막을 때 |
| `passthru` | 부모 하나에 자식 하나만 | 랜카드나 [SR-IOV VF](/posts/iommu-sriov/) 하나를 VM 하나에 줄 때 |
| `source` | 출발지 MAC 목록으로 받을 자식을 고름 | libvirt XML에서는 고를 수 없음 |

`bridge`는 한쪽만 바꿔서는 안 됩니다. libvirt 문서에 따르면 둘 중 하나라도 vepa면 hairpin을 지원하는 스위치가 필요합니다.

```compare
title: 같은 호스트의 VM끼리 프레임이 가는 길
panels:
  - t: vepa
    tone: red
    steps:
      - macvtap | eth0으로 내보냅니다
      - 스위치 | hairpin이 없으면 돌려보내지 않습니다
      - web-02 | 받지 못합니다
  - t: 양쪽 모두 bridge
    tone: green
    steps:
      - macvtap | 목적지가 같은 부모의 bridge 자식인지 봅니다
      - 호스트 안에서 전달 | 스위치를 거치지 않습니다
      - web-02 | ARP 요청과 ping을 받습니다
```

[커널 소스](https://github.com/torvalds/linux/blob/v6.12/drivers/net/macvlan.c#L475-L483)는 private 자식이 보낸 브로드캐스트가 스위치에서 돌아와도 다른 자식에게 넘기지 않습니다. 그래서 ARP 요청이 닿지 않습니다. libvirt는 이 경우 바깥 라우터를 거쳐야만 전달된다고 설명합니다. 다만 6.12의 유니캐스트 수신 경로는 출발지 자식의 모드를 보지 않습니다. VM끼리 막는 것이 보안 요구라면 private 모드에만 기대지 말고 스위치에서도 막습니다.

`passthru`는 libvirt XML에서 `passthrough`로 씁니다. ip-link(8)에 따르면 이 모드는 기본으로 부모를 무차별 모드(promiscuous mode)로 켭니다. 무차별 모드는 목적지 MAC 주소와 관계없이 모든 프레임을 받는 상태입니다. `ip link`로 만들 때 `nopromisc`를 붙이면 켜지 않습니다.

## 두 VM을 bridge 모드로 바꿉니다

> [!WARNING]
> libvirt는 [실행 중인 direct 인터페이스의 mode 변경을 거부합니다](https://gitlab.com/libvirt/libvirt/-/blob/v12.10.0/src/qemu/qemu_hotplug.c#L4221-4282). VM을 완전히 꺼야 하므로 점검 시간에 합니다.

호스트에서 빈 작업 폴더를 만들고 두 VM의 저장된 설정을 남깁니다. `--security-info`가 없으면 VNC 비밀번호 같은 값이 빠져, 나중에 되돌릴 때 사라집니다. 파일에 비밀 값이 들어가므로 `mktemp -d`가 만든, 나만 읽는 폴더에 둡니다.

```bash
work=$(mktemp -d) && cd "$work" &&
for vm in web-01 web-02; do
  sudo virsh dumpxml --inactive --security-info "$vm" > "$vm.xml"
done
```

같은 호스트에서 `sudo virsh edit web-01`을 실행합니다. 편집기에서 `<source dev='eth0' mode='vepa'/>`의 `vepa`를 `bridge`로 바꾸고 저장합니다. `web-02`도 똑같이 바꿉니다.

[virsh(1)](https://gitlab.com/libvirt/libvirt/-/blob/v12.10.0/docs/manpages/virsh.rst)에 따르면 `edit`로 고친 설정은 VM을 다음에 시작할 때 적용됩니다. 그래서 `virsh shutdown`으로 완전히 끈 뒤 `virsh start`로 켭니다. 호스트에서 `web-01`을 끄고, 몇 초 뒤 상태가 `shut off`로 바뀌면 다시 켭니다. 아래는 `virsh` 소스의 메시지를 따른 예시입니다.

```console
$ sudo virsh shutdown web-01
Domain 'web-01' is being shutdown
$ sudo virsh domstate web-01
shut off
$ sudo virsh start web-01
Domain 'web-01' started
```

`web-02`도 같은 순서로 껐다 켭니다. 다시 켜면 자식 이름이 바뀔 수 있으니 `virsh domiflist`로 이름을 먼저 읽고, 앞의 `ip -d` 명령으로 확인합니다.

```console
$ ip -d link show dev macvtap0 | grep -o 'macvtap mode [a-z]*'
macvtap mode bridge
```

`web-01` 안에서 `web-02`로 `ping`을 한 번 보냅니다. 아래는 iputils의 출력 형식을 따른 예시입니다.

```console
$ LC_ALL=C ping -c 1 192.0.2.12
...
1 packets transmitted, 1 received, 0% packet loss, ...
```

되돌릴 때는 호스트의 작업 폴더에서 `sudo virsh define web-01.xml`과 `sudo virsh define web-02.xml`로 옛 설정을 다시 등록하고, 두 VM을 같은 순서로 껐다 켭니다. 결과를 확인했으면 `cd / && rm -r -- "$work"`로 비밀 값이 든 작업 폴더를 지웁니다.

## 호스트와 VM 사이는 여전히 막혀 있습니다

bridge 모드는 VM끼리의 길만 엽니다. 호스트가 `eth0`으로 보낸 프레임은 [macvlan과 같은 이유](/posts/macvlan-host/)로 자식에게 돌아오지 않습니다. [libvirt 위키](https://wiki.libvirt.org/TroubleshootMacvtapHostFail.html)는 호스트와 VM만 쓰는 격리 네트워크를 만들고 VM마다 두 번째 랜카드를 붙이는 방법을 권합니다. 호스트에서 VM을 자주 관리한다면 처음부터 tap과 리눅스 브리지를 씁니다. 호스트 주소를 브리지에 두고 nftables의 `bridge` 규칙으로 거를 수 있는 대신, 프레임이 브리지를 한 번 더 거칩니다.

> [!WARNING]
> 게스트에서 MAC 주소를 바꾸면 통신이 끊깁니다. libvirt는 `trustGuestRxFilters='yes'`일 때만 게스트가 바꾼 MAC 주소와 수신 필터를 macvtap에 따라 반영합니다. virtio 모델의 macvtap에서만 되고 기본값은 보안 때문에 `no`입니다. 게스트가 고른 주소를 호스트가 그대로 따르므로, 믿을 수 있는 게스트에만 켭니다.
