---
title: "'서버 생성' 버튼을 누르면 벌어지는 일"
description: "새 서버에 IP가 생긴 뒤에도 SSH로 접속하기까지 시간이 걸리는 이유를 OpenStack과 KVM으로 설명합니다."
category: linux
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "OpenStack은 가상 머신을 띄울 호스트를 고르고, 이 예에서는 부팅 전에 새 포트에 고정 IP를 배정합니다."
  - "QEMU와 KVM을 쓰는 호스트에서는 가상 머신 한 대가 QEMU 프로세스 하나로 보입니다."
  - "IP가 보이고 상태가 `ACTIVE`여도 게스트는 아직 DHCP로 주소를 받거나 SSH 서비스를 시작하는 중일 수 있습니다."
tags: [OpenStack, 가상 머신, QEMU, KVM, cloud-init, virtio]
needs: []
next: [hypervisor-attack, container-is-a-process, iommu-sriov]
sources:
  - { t: "OpenStack Compute API, 서버 생성과 부팅 디스크 선택", u: "https://docs.openstack.org/api-ref/compute/" }
  - { t: "OpenStack Nova 문서, 포트와 floating IP 조회", u: "https://docs.openstack.org/nova/latest/user/manage-ip-addresses.html" }
  - { t: "Red Hat OpenStack Platform 문서, QEMU 스레드를 ps로 확인하는 예", u: "https://docs.redhat.com/en/documentation/red_hat_openstack_platform/13/html/ovs-dpdk_end_to_end_troubleshooting_guide/using_virsh_emulatorpin_in_virtual_environments_with_nfv" }
  - { t: "리눅스 커널 문서, KVM_RUN과 가상 CPU 실행", u: "https://docs.kernel.org/virt/kvm/api.html" }
  - { t: "cloud-init 문서, 부팅 단계와 SSH 접속 시점", u: "https://docs.cloud-init.io/en/latest/explanation/boot.html" }
---

새 서버 이름을 `web-01`로 적고 ‘서버 생성’ 버튼을 누릅니다. 잠시 뒤 비어 있던 IP 주소 칸에 `192.0.2.10`이 뜹니다. 그런데 내 PC에서 그 주소로 원격 로그인(SSH)을 시도하니 시간 초과 오류가 납니다. 서버는 지금 뭘 하고 있을까요?

## 서버 한 대가 리눅스에서는 어떻게 보일까

OpenStack에서 QEMU와 KVM으로 리눅스 가상 머신을 띄운다고 해 보겠습니다. 가상 머신을 돌리는 물리 서버를 호스트라고 합니다. 가상 머신 안에서 부팅하는 운영체제가 게스트입니다.

가상 머신을 실행하는 프로그램이 QEMU입니다. 호스트에서 `ps -ww -eo pid,args`로 프로세스 번호와 실행 인자를 봅니다. `-uuid` 뒤에 관리 화면에서 본 `web-01`의 서버 ID가 붙은 QEMU를 찾습니다.

같은 호스트에서 그 번호로 `ps -T`를 실행하면 스레드까지 보입니다. 아래는 Red Hat 문서의 예에서 프로세스 번호를 직접 지정하고 세 열만 남긴 결과입니다.

```console
$ ps -T -p 364936 -o pid,spid,comm
    PID    SPID COMMAND
 364936  364936 qemu-kvm
 364936  364946 qemu-kvm
 364936  364952 CPU 0/KVM
 364936  364953 CPU 1/KVM
 364936  364954 CPU 2/KVM
 364936  364956 vnc_worker
```

맨 왼쪽 프로세스 번호(`PID`)는 전부 같고, 그 옆의 스레드 번호(`SPID`)는 줄마다 다릅니다. 이름이 `CPU`로 시작하는 줄이 세 개입니다. 게스트가 쓰는 가상 CPU를 vCPU라고 하는데, 이 세 스레드가 vCPU를 하나씩 맡습니다.

게스트 안에서는 로그인 서비스와 셸이 별개 프로세스로 보입니다. 호스트에서는 게스트 커널과 그 위에서 돌아가는 프로그램이 **QEMU 프로세스 하나**로 보입니다.

## 이 프로세스를 어느 호스트에서 띄울까

관리 화면에 로그인할 때 인증 서비스인 Keystone이 토큰을 발급합니다. 토큰은 인증을 마쳤다는 표시로 요청에 붙여 보내는 값입니다.

‘서버 생성’을 누르면 관리 화면은 가상 머신을 관리하는 Nova에 요청을 보냅니다. 요청에는 토큰과 서버 이름, flavor ID 등이 들어갑니다. flavor는 vCPU 수와 메모리 크기를 미리 정해 둔 서버 사양입니다. `nova-api`는 요청을 접수했다는 응답(`202 Accepted`)과 함께 서버 ID를 돌려줍니다. 이 ID로 생성 작업이 어디까지 왔는지 조회할 수 있습니다.

각 호스트에서 CPU와 메모리를 얼마나 더 할당할 수 있는지는 Placement가 기록합니다. 호스트를 고르는 `nova-scheduler`는 Placement에서 조건에 맞는 후보 목록을 받습니다. 그중 하나를 골라 필요한 자원을 확보합니다. 그사이 다른 요청이 먼저 자원을 차지했다면 다음 후보로 넘어갑니다.

이제 선택한 호스트의 `nova-compute`가 가상 머신을 만들 차례입니다. 네트워크는 Neutron이 맡습니다. 가상 랜카드를 네트워크에 연결할 자리를 포트라고 합니다. 여기서는 내부 네트워크에 포트를 새로 만들고 IPv4 주소를 하나 배정합니다. 이 주소를 고정 IP(fixed IP)라고 합니다.

```seq
title: 새 포트에 고정 IP를 배정하는 예
actors: [관리 화면, Nova, Neutron]
msgs:
  - { from: 관리 화면, to: Nova, t: 서버 생성 요청 }
  - { from: Nova, to: 관리 화면, t: 202 Accepted, d: 서버 ID, dash: true }
  - { note: 호스트 선택, at: Nova }
  - { from: Nova, to: Neutron, t: 포트 생성 요청 }
  - { from: Neutron, to: Nova, t: 포트 정보, d: "IP 192.0.2.10", tone: blue, dash: true }
  - { note: 게스트는 아직 부팅 전입니다, tone: orange }
  - { gap: 디스크와 네트워크가 준비되면 가상 머신 시작 }
  - { from: 관리 화면, to: Nova, t: 서버 ID로 조회 }
  - { from: Nova, to: 관리 화면, t: ACTIVE, d: "IP 192.0.2.10", tone: green, dash: true }
```

화면에 뜬 주소는 Nova가 Neutron에서 받아 둔 값입니다. 게스트가 그 주소로 아직 한 번도 통신한 적이 없어도 화면에 표시할 수 있습니다.

## 디스크를 통째로 복사하면 오래 걸리지 않을까

버튼을 누르기 전에 고른 리눅스 이미지는 운영체제를 미리 설치해 둔 디스크 원본입니다. 호스트에 부팅 디스크를 만들 때는 이미지 보관 서비스인 Glance에서 원본을 내려받습니다. 같은 이미지가 호스트에 남아 있으면 다시 받을 필요가 없습니다.

같은 호스트에 서버를 한 대 더 만들 때는 복사할 분량도 줄일 수 있습니다. 두 서버의 디스크 파일을 qcow2 형식으로 만들고 같은 원본을 참조하게 합니다. 각 서버는 데이터를 쓸 때 바뀐 부분을 자기 파일에 따로 저장합니다. 이 방식을 copy-on-write라고 합니다.

```compare
title: 같은 원본으로 만든 두 서버가 같은 위치를 읽으면
desc: 원본에는 A가 들어 있습니다. 한쪽 서버에서만 그 자리에 B를 썼습니다.
panels:
  - t: B를 쓴 서버
    tone: blue
    steps:
      - 전용 디스크 파일 | 이 위치에 B가 있습니다
      - 읽은 값은 B | 여기서 읽기가 끝납니다
  - t: 그대로 둔 서버
    tone: gray
    steps:
      - 전용 디스크 파일 | 이 위치에 쓴 적이 없습니다
      - 공통 원본 | 같은 위치로 찾아갑니다
      - 읽은 값은 A | 처음 값이 그대로 보입니다
```

이렇게 만들면 새 서버는 원본을 통째로 복사할 때까지 기다릴 필요가 없습니다.

부팅 디스크로 Cinder가 관리하는 볼륨을 고를 수도 있습니다. 볼륨은 가상 머신에 연결했다가 떼어 낼 수 있는 디스크입니다. 이미 부팅 가능한 볼륨이 있으면 그대로 연결합니다. 새로 만들 때는 Glance 이미지나 부팅 볼륨의 스냅샷을 쓸 수 있습니다. 스냅샷은 특정 시점의 볼륨 상태를 저장한 것입니다.

## 실제 CPU가 게스트 코드를 실행합니다

`nova-compute`는 vCPU 수와 메모리 크기, 연결할 디스크와 랜카드를 XML 형식으로 적습니다. 가상 머신을 관리하는 도구인 libvirt에 이 설정을 넘기면 libvirt가 QEMU를 실행합니다. 처음에 `ps`로 본 스레드가 이때 생깁니다.

게스트의 덧셈 명령은 실제 CPU가 바로 실행합니다. 게스트 코드를 CPU에서 실행해 주는 리눅스 커널의 기능이 KVM입니다. QEMU의 vCPU 스레드는 `KVM_RUN`을 호출해 KVM에 실행을 맡깁니다. KVM은 인텔 CPU에서는 VMX, AMD CPU에서는 SVM이라는 가상화 기능을 씁니다.

그런데 게스트가 `CPUID` 명령으로 CPU에 어떤 기능이 있는지 물으면 어떻게 될까요? 실제 CPU가 지원해도 가상 머신 설정에서 빼 둔 기능이 있을 수 있습니다. 이때 CPU는 게스트 코드 실행을 잠시 멈추고 호스트로 제어를 넘깁니다. 이 동작을 **VM exit**라고 합니다.

VM exit가 일어날 때마다 QEMU까지 돌아갈 필요는 없습니다. KVM은 `CPUID`에 직접 답하고 게스트 실행을 이어 갑니다. 가상 장치의 입출력을 QEMU가 처리해야 할 때는 `KVM_RUN`이 끝납니다. QEMU는 입출력을 처리한 뒤 다시 `KVM_RUN`을 호출합니다.

가상 디스크와 랜카드에 쓰는 규격 중 하나가 virtio입니다. virtio를 쓰면 게스트와 호스트가 메모리에 있는 요청 목록을 함께 봅니다. 디스크를 읽을 때 게스트는 읽을 위치와 결과를 담을 메모리 주소를 목록에 적습니다. 호스트 쪽에서 그곳에 데이터를 채우고 읽기가 끝났다고 알립니다.

## 게스트는 언제 그 IP를 쓸 수 있을까

Nova가 가상 머신의 실행을 확인하면 관리 화면에 `ACTIVE`가 뜹니다. 이때 게스트는 아직 부팅 중일 수 있습니다.

여기서는 게스트가 DHCP로 IP 주소를 자동으로 받습니다. 첫 부팅 때는 `cloud-init`이 서버마다 다른 설정을 적용합니다. 예를 들어 OpenStack에서 선택한 SSH 공개 키를 기본 계정의 `~/.ssh/authorized_keys`에 넣습니다.

```flow
title: DHCP와 cloud-init을 쓰는 게스트의 첫 부팅 예
steps:
  - 포트 연결 | 가상 랜카드를 포트에 연결합니다
  - DHCP 요청 | 게스트가 주소를 요청합니다
  - DHCP 응답 | DHCP 서버가 포트의 고정 IP를 알려 줍니다
  - t: 주소 설정
    d: 게스트가 랜카드에 192.0.2.10을 설정합니다
    tone: blue
  - 공개 키 등록 | cloud-init이 로그인할 계정에 키를 넣습니다
  - t: SSH 서비스 시작
    d: 게스트가 SSH 연결을 기다립니다
    tone: green
```

## IP가 보이는데 접속이 안 되면

처음에 본 `192.0.2.10`은 내부 네트워크의 고정 IP입니다. 내 PC에서 이 네트워크로 가는 경로가 없으면 부팅이 끝나도 그 주소로는 접속할 수 없습니다.

이제 `web-01`의 포트에 외부 접속용 주소인 floating IP도 연결했다고 해 보겠습니다. 가상 라우터는 이 주소로 들어온 패킷의 목적지를 고정 IP로 바꿉니다.

내 PC에 OpenStack CLI가 설치돼 있어야 합니다. 관리 화면에서 해당 프로젝트의 OpenStack RC 파일을 받아 현재 셸에서 불러옵니다. 내 PC에서 서버 주소와 포트의 고정 IP, 두 주소의 연결 관계를 차례로 조회합니다. 아래는 OpenStack 공식 문서의 출력 형식에 맞춰 주소를 바꾸고 서브넷 ID를 줄인 예입니다.

```console
$ openstack server show web-01 -c addresses
+-----------+----------------------------------+
| Field     | Value                            |
+-----------+----------------------------------+
| addresses | private=192.0.2.10, 203.0.113.10 |
+-----------+----------------------------------+
$ openstack port list --server web-01 -c 'Fixed IP Addresses'
+------------------------------------------+
| Fixed IP Addresses                       |
+------------------------------------------+
| ip_address='192.0.2.10', subnet_id='...' |
+------------------------------------------+
$ openstack floating ip list -c 'Floating IP Address' -c 'Fixed IP Address'
+---------------------+------------------+
| Floating IP Address | Fixed IP Address |
+---------------------+------------------+
| 203.0.113.10        | 192.0.2.10       |
+---------------------+------------------+
```

첫 표에는 두 주소가 함께 나옵니다. 둘째 표의 `ip_address`를 마지막 표의 `Fixed IP Address`에서 찾습니다. 같은 줄의 **`203.0.113.10`**이 외부에서 SSH로 접속할 주소입니다.

여러 네트워크에 같은 고정 IP가 있으면 내 PC에서 두 목록을 다시 조회합니다. 둘째 명령에 `-c ID`를, 셋째 명령에 `-c Port`를 더해 포트 ID까지 같은 줄을 찾습니다.

내 PC에서 SSH로 접속할 때는 오류에 따라 먼저 확인할 곳이 다릅니다. 오류 문구는 [Google Cloud의 SSH 문제 해결 문서](https://docs.cloud.google.com/compute/docs/troubleshooting/troubleshooting-ssh-errors)에서 가져왔습니다.

| 오류 문구 | 먼저 확인할 곳 |
| --- | --- |
| `Connection timed out` | 대상 IP까지 경로가 있는지 봅니다. 보안 그룹이 내 PC에서 오는 SSH 연결을 허용하는지도 봅니다. |
| `Connection refused` | 관리 화면에서 서버 콘솔을 엽니다. 게스트의 SSH 서비스가 지정한 TCP 포트에서 연결을 기다리는지 봅니다. |
| `Permission denied (publickey)` | 로그인 계정을 확인합니다. 내 PC의 개인 키가 그 계정에 등록한 공개 키와 짝이 맞는지도 봅니다. |

반대로 SSH 접속은 되는데 설치해 달라고 한 프로그램이 아직 없을 때도 있습니다. `cloud-init`은 로그인 후에도 패키지를 설치하고 스크립트를 실행할 수 있습니다. 게스트 안에서 잠시 간격을 두고 초기화 상태를 확인합니다. 아래는 cloud-init 소스 코드의 출력 형식에 맞춘 예입니다.

```console
$ cloud-init status
status: running
$ cloud-init status
status: done
```

`running`이면 초기화가 진행 중이고 `done`이면 끝난 상태입니다. 게스트 안에서 배포를 시작하기 전에 `cloud-init status --wait`로 초기화가 끝날 때까지 기다릴 수 있습니다.

> [!WARNING]
> `cloud-init`이 직접 실행하는 스크립트 안에 `cloud-init status --wait`를 넣지 마세요. 스크립트가 끝나야 초기화가 끝나는데, 스크립트는 초기화가 끝나기를 기다리게 됩니다.
