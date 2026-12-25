---
title: "랜카드 하나를 VM 여러 대에 직접 나눠 주는 SR-IOV"
description: "VM이 랜카드와 직접 패킷을 주고받으면 호스트의 CPU 부담을 줄일 수 있지만, 방화벽 규칙과 실시간 이전 조건을 따로 확인해야 합니다."
category: hardware
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "SR-IOV를 지원하는 랜카드는 PF 하나에서 VF를 여러 개 만들 수 있습니다. VF마다 PCI 주소가 다릅니다. 리눅스에서는 sriov_numvfs에 원하는 VF 수를 씁니다."
  - "VM에 VF를 붙이려면 IOMMU가 켜져 있어야 합니다. IOMMU는 VF가 DMA로 접근할 수 있는 메모리를 제한합니다."
  - "랜카드가 직접 전달하는 패킷에는 호스트 브리지의 nftables 규칙이 적용되지 않습니다. QEMU가 VF 상태를 옮길 수 없으면 VF를 붙인 채로 VM을 실시간 이전할 수 없습니다."
tags: [SR-IOV, IOMMU, VFIO, VT-d, PCI 패스스루, VF]
needs: [pcie-lanes, vm-create-button]
next: [virtio-vhost, dpu, numa]
sources:
  - { t: "리눅스 6.12 문서, VFIO와 IOMMU 그룹", u: "https://github.com/torvalds/linux/blob/v6.12/Documentation/driver-api/vfio.rst" }
  - { t: "리눅스 6.12 문서, PCI Express I/O 가상화(SR-IOV)", u: "https://github.com/torvalds/linux/blob/v6.12/Documentation/PCI/pci-iov-howto.rst" }
  - { t: "리눅스 6.12 문서, sriov_numvfs와 sriov_totalvfs", u: "https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/testing/sysfs-bus-pci#L289-L321" }
  - { t: "libvirt 12.10.0, hostdev 방식의 랜카드 연결", u: "https://gitlab.com/libvirt/libvirt/-/blob/v12.10.0/docs/formatdomain.rst" }
  - { t: "OpenStack Neutron 2026.2, SR-IOV의 보안 그룹과 실시간 이전 제약", u: "https://docs.openstack.org/neutron/2026.2/admin/config-sriov.html" }
---

KVM 호스트에서 가상 머신(VM) 네 대가 25GbE 랜카드 한 장을 나눠 씁니다. 각 VM은 가상 랜카드인 virtio-net을 씁니다. 트래픽이 몰리면 호스트에서 패킷을 옮기는 vhost 스레드의 CPU 사용량이 늘어납니다. 랜카드가 SR-IOV를 지원하면 각 VM이 vhost를 거치지 않고 패킷을 주고받을 수 있습니다.

## 랜카드 하나가 PCI 장치 여러 개로 보입니다

SR-IOV는 PCI Express(PCIe) 장치 하나를 여러 장치로 나눠 쓰는 규격입니다. 원래 장치를 PF(Physical Function), 여기서 만든 가상 장치를 VF(Virtual Function)라고 합니다.

SR-IOV는 기본적으로 꺼져 있습니다. PF에서 VF를 켜면 VF마다 PCI 주소와 설정 공간, 레지스터 영역이 따로 생깁니다. 운영체제는 각 VF를 별도의 랜카드로 인식합니다.

호스트에서 `eth0`이 실습에 쓸 PF인지 먼저 확인합니다. 설정을 잘못하면 이 포트의 통신이 끊길 수 있으니, 관리용 SSH가 지나가지 않는 포트로 시험합니다. 커널은 sysfs 파일로 장치 정보를 보여 줍니다. `sriov_totalvfs`는 만들 수 있는 최대 VF 수이고 `sriov_numvfs`는 현재 켜진 VF 수입니다.

`sudo echo 4 > ...`는 일반 사용자의 셸이 파일을 열다 실패하므로 `tee`를 `sudo`로 실행합니다. 아래는 커널 sysfs 문서의 최댓값 8과 Neutron 문서의 VF 4개 설정을 조합한 예입니다.

```console
$ cat /sys/class/net/eth0/device/sriov_totalvfs
8
$ cat /sys/class/net/eth0/device/sriov_numvfs
0
$ echo 4 | sudo tee /sys/class/net/eth0/device/sriov_numvfs
4
```

마지막 줄의 4는 `tee`가 출력한 입력값입니다. 실제로 켜진 VF는 더 적을 수 있습니다. 두 번째 `cat` 명령을 다시 실행해 `sriov_numvfs`가 4인지 확인합니다.

VF를 4개에서 2개로 바로 줄일 수는 없습니다. 개수를 바꾸기 전에 이 PF에 속한 VF를 모두 VM에서 떼어 냅니다. 그런 다음 `sriov_numvfs`에 0을 써서 VF를 끄고 원하는 수를 씁니다. 재부팅하면 다시 설정해야 합니다.

같은 호스트에서 첫 번째 VF의 PCI 주소를 확인합니다. PF 디렉터리의 `virtfn0`은 첫 번째 VF를 가리키는 링크입니다. `readlink`로 대상 경로를 읽고 `basename`으로 경로 끝의 PCI 주소만 남깁니다. 주소는 libvirt 문서에서 가져왔습니다.

```console
$ vf=$(basename "$(readlink /sys/class/net/eth0/device/virtfn0)")
$ echo "$vf"
0000:00:07.0
```

## IOMMU가 VF의 메모리 접근을 제한합니다

랜카드는 받은 패킷을 메모리에 직접 씁니다. 장치가 메모리에 직접 접근하는 방식을 DMA(Direct Memory Access)라고 합니다. 드라이버는 패킷을 저장할 버퍼의 주소를 랜카드에 알려 줍니다.

VM 안에서 쓰는 물리 주소를 게스트 물리 주소라고 하며, 호스트 물리 주소와 다를 수 있습니다. VF가 보낸 게스트 물리 주소를 호스트에서 그대로 쓰면 다른 VM이나 호스트 커널의 메모리를 덮어쓸 수 있습니다.

IOMMU는 장치가 보낸 DMA 주소를 호스트 물리 주소로 바꾸고 접근 권한을 검사하는 하드웨어입니다. Intel에서는 VT-d, AMD에서는 AMD-Vi라고 부릅니다.

그림에서는 VM에 가상 IOMMU가 없고 VF가 게스트 물리 주소를 DMA 주소로 씁니다. 호스트의 IOMMU는 VM별 주소 변환표인 페이지 표에서 호스트 물리 주소를 찾습니다. 표에 주소가 없거나 쓰기 권한이 없으면 쓰기를 막습니다.

```flow
title: VM1에 붙인 VF가 받은 패킷을 메모리에 쓸 때
steps:
  - t: VM1의 드라이버
    d: 버퍼의 게스트 물리 주소를 VF에 알림
  - t: VF
    d: 그 주소로 DMA 쓰기를 보냄
    tone: blue
  - t: IOMMU
    d: VM1용 표에서 주소를 찾고 없으면 차단
    tone: ink
  - t: VM1의 메모리
    d: 쓰기가 허용된 버퍼에 패킷 저장
    tone: green
```

ACS(Access Control Services)는 장치 간 통신 경로를 제어하는 PCIe 기능입니다. PCIe 장치를 연결하는 브리지가 ACS를 지원하지 않으면 장치끼리 IOMMU를 거치지 않고 통신할 수 있습니다.

커널은 서로 격리할 수 없는 장치를 같은 **IOMMU 그룹**으로 묶습니다. 커널에서 장치 접근을 관리하는 VFIO는 그룹 단위로 DMA 제어권을 부여합니다. 같은 그룹의 장치를 여러 VM에 나눠 줄 수는 없습니다. 다만 한 VM에 그룹의 모든 장치를 붙일 필요는 없습니다. [VFIO 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/driver-api/vfio.rst#L86-L97)에 따르면 붙이지 않는 장치도 VFIO 드라이버에 연결하거나 호스트 드라이버에서 떼어 내야 그룹을 쓸 수 있습니다.

같은 호스트에서 VF의 그룹 번호와 그룹에 속한 장치를 확인합니다. 아래 예의 그룹 번호 26은 커널 VFIO 문서에서, PCI 주소는 libvirt 문서에서 가져왔습니다.

```console
$ basename "$(readlink "/sys/bus/pci/devices/$vf/iommu_group")"
26
$ ls "/sys/bus/pci/devices/$vf/iommu_group/devices"
0000:00:07.0
```

이 그룹에는 VF가 하나뿐이어서 따로 격리할 수 있습니다. 첫 `readlink`가 아무것도 출력하지 않으면 먼저 `echo "$vf"`로 VF 주소가 맞는지 봅니다. 주소가 맞는데도 `iommu_group` 링크가 없으면 IOMMU가 꺼진 것입니다.

그때는 서버 펌웨어에서 VT-d나 AMD-Vi를 켰는지 확인합니다. 리눅스 6.12에서는 커널을 빌드할 때 Intel IOMMU의 기본값을 정하므로, 기본으로 켜지지 않는 커널이면 부팅 옵션에 [`intel_iommu=on`](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/kernel-parameters.txt#L2210-L2214)을 넣습니다. Ubuntu 호스트라면 `sudo cp -n /etc/default/grub /etc/default/grub.orig`로 원본을 남깁니다. 그다음 `/etc/default/grub`의 `GRUB_CMDLINE_LINUX_DEFAULT` 따옴표 안에 이 옵션을 더하고 `sudo update-grub`을 실행한 뒤 재부팅합니다. 다시 켜지면 `cat /proc/cmdline`에 옵션이 있는지, `ls /sys/class/iommu`에 `dmar0` 같은 항목이 생겼는지 봅니다. 되돌릴 때는 원본을 다시 복사하고 `update-grub` 뒤 재부팅합니다.

## VFIO로 VF를 VM에 연결합니다

VFIO를 쓰면 사용자 프로그램이 IOMMU의 보호를 받으며 장치를 직접 다룰 수 있습니다. QEMU는 VFIO로 VF를 열어 VM에 PCI 장치로 보여 줍니다.

VM 관리 도구인 libvirt에서는 VF를 `type='hostdev'` 랜카드로 지정합니다. `managed='yes'`이면 VM을 켤 때 libvirt가 VF를 VFIO 드라이버에 연결합니다. VM을 끄면 원래 호스트 드라이버에 다시 연결합니다. libvirt 10.0.0부터는 장치 전용 VFIO 드라이버를 먼저 찾고, 없으면 `vfio-pci`를 씁니다.

호스트에서 `sudo virsh edit web-01`로 VM 설정을 엽니다. `<devices>` 안에 아래 내용을 넣습니다. `<source>`에는 앞에서 확인한 PCI 주소를 씁니다. 다음에 VM을 켤 때 libvirt가 `<mac>`의 주소를 VF에 먼저 설정합니다. libvirt 문서의 예에서 `virtualport`만 뺐습니다.

```xml
<interface type='hostdev' managed='yes'>
  <source>
    <address type='pci' domain='0x0000' bus='0x00' slot='0x07' function='0x0'/>
  </source>
  <mac address='52:54:00:6d:90:02'/>
</interface>
```

VM을 켠 뒤 같은 호스트에서 VF의 드라이버와 설정을 확인합니다. `ip link` 출력 중 `vf 0`이 있는 줄만 골라 쉼표마다 줄을 나눕니다. 아래는 libvirt 문서의 드라이버 이름과 MAC 주소, iproute2 7.4.0의 출력 형식을 따른 예입니다. 항목은 드라이버마다 다릅니다.

```console
$ basename "$(readlink "/sys/bus/pci/devices/$vf/driver")"
vfio-pci
$ ip link show eth0 | grep 'vf 0' | tr ',' '\n'
    vf 0     link/ether 52:54:00:6d:90:02 brd ff:ff:ff:ff:ff:ff
 spoof checking on
 link-state auto
 trust off
```

`spoof checking on`은 출발지 위조 검사를 켰다는 뜻입니다. 예를 들어 출발지 MAC 주소가 VF에 지정한 주소와 다르면 MAC 위조 방지 기능이 해당 프레임을 차단합니다. 드라이버에 따라 가상 LAN(VLAN)도 검사합니다.

`link-state auto`이면 VF의 링크 상태가 PF를 따릅니다. `trust off`이면 VM에서 일부 기능을 켤 수 없습니다. 예를 들어 i40e 드라이버는 이때 가입하지 않은 그룹의 멀티캐스트까지 받는 멀티캐스트 무차별 모드를 허용하지 않습니다.

## 호스트 방화벽은 어디서 패킷을 거를까요?

virtio-net과 vhost-net을 쓰는 구성에서는 호스트 브리지에 가상 네트워크 장치인 tap을 연결할 수 있습니다. VM이 보낸 패킷은 [vhost 스레드와 tap](/posts/virtio-vhost/)을 거쳐 브리지로 갑니다. vhost 스레드는 VM과 공유하는 큐인 virtqueue를 읽고 tap에 패킷을 넘깁니다. 호스트는 nftables의 `bridge` 규칙으로 이 패킷을 거를 수 있습니다.

VF를 쓰면 VM의 드라이버가 랜카드에 직접 패킷을 넘깁니다. 랜카드 안의 스위치는 목적지 MAC 주소 등을 보고 다른 VF나 외부 포트로 패킷을 보냅니다. 그림처럼 랜카드가 외부로 직접 보내는 패킷에는 호스트 브리지의 방화벽 규칙이 적용되지 않습니다.

```compare
title: VM이 보낸 패킷이 지나가는 곳
panels:
  - t: virtio와 vhost-net
    tone: gray
    steps:
      - vhost 스레드 | 호스트 CPU가 virtqueue를 읽음
      - tap과 브리지 | 호스트 nftables가 볼 수 있음
      - PF | 랜선으로 나감
  - t: VF
    tone: blue
    steps:
      - VF | VM의 드라이버가 직접 넘김
      - 랜카드 안에서 전달 | 호스트 커널을 거치지 않음
      - 랜선 | 호스트 방화벽 규칙은 적용되지 않음
```

OpenStack의 보안 그룹은 VM의 네트워크 포트에 적용하는 방화벽 규칙 모음입니다. Neutron 2026.2 문서에 나온 SR-IOV 구성에서는 보안 그룹을 쓸 수 없습니다. 랜카드가 지원하면 VF마다 출발지 위조 검사와 VLAN, 전송 속도 제한을 설정할 수 있습니다. 추가로 패킷을 거르려면 VM 안이나 외부 스위치, 방화벽에 규칙을 설정합니다.

## VM을 실행한 채 다른 호스트로 옮기려면

VM을 끄지 않고 다른 호스트로 옮기는 작업을 실시간 이전이라고 합니다. VF를 붙인 채로 이전하려면 VF 상태도 함께 옮겨야 합니다. 기본 설정에서 QEMU 11.2.0은 VFIO로 이 상태를 옮길 수 없으면 실시간 이전을 막습니다. 리눅스 6.12에는 mlx5 등 일부 장치의 상태를 옮기는 VFIO 드라이버가 있습니다. 장치와 펌웨어도 이 기능을 지원해야 합니다.

OpenStack Nova의 libvirt 드라이버는 `direct` 포트를 쓰는 VM을 옮기기 전에 VF를 떼어 냅니다. 이전을 마치면 새 호스트에서 VF를 다시 붙입니다. Neutron 2026.2 문서는 VM 안에서 VF와 virtio 랜카드를 본딩으로 묶도록 권합니다. 그러면 VF가 빠진 동안에도 virtio 랜카드로 통신합니다.

> [!WARNING]
> VM이 VF를 쓰는 동안에는 `sriov_numvfs`에 0을 쓰지 않습니다. 0은 해당 PF의 모든 VF를 끄라는 요청입니다. 사용 중인 VF가 있으면 드라이버가 거부할 수도 있습니다. 먼저 해당 VM을 모두 끄거나 각 VM에서 VF를 떼어 냅니다.
>
> 실습을 마치면 `virsh edit web-01`로 넣은 `<interface>`를 지우고, `echo 0 | sudo tee /sys/class/net/eth0/device/sriov_numvfs`로 VF를 끕니다. `cat`으로 `sriov_numvfs`가 0인지 확인합니다.
