---
title: "서버 100대 대신 하이퍼바이저 하나를 노리는 이유"
description: "웹 서버와 메일 서버가 한꺼번에 꺼졌을 때 가상 머신 안에서만 원인을 찾으면 놓치는 게 있습니다."
category: security
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "ESXi 같은 하이퍼바이저의 관리자 권한을 얻으면 가상 머신마다 로그인할 필요가 없습니다."
  - "공격자는 그 호스트가 쓸 수 있는 디스크 파일을 한꺼번에 암호화해 여러 가상 머신을 멈춰 세울 수 있습니다."
  - "가상 머신이 꺼지면 그 안의 백신도 멈추므로 vCenter와 ESXi의 로그도 따로 모아 둡니다."
tags: [ESXi, 하이퍼바이저, vCenter, 랜섬웨어, VM escape, ESXiArgs]
needs: [vm-create-button]
next: [backup-restore, bmc, confidential-computing]
sources:
  - { t: "CERT-FR, 2023년 2월 ESXi 공격과 디스크 복구", u: "https://cert.cyber.gouv.fr/alerte/CERTFR-2023-ALE-015/" }
  - { t: "Microsoft, ESXi 관리자 권한과 CVE-2024-37085", u: "https://www.microsoft.com/en-us/security/blog/2024/07/29/ransomware-operators-exploit-esxi-hypervisor-vulnerability-for-mass-encryption/" }
  - { t: "Google, UNC3944의 공격과 vCenter·ESXi 로그 분석", u: "https://cloud.google.com/blog/topics/threat-intelligence/defending-vsphere-from-unc3944" }
  - { t: "Broadcom, VM 종료 요청부터 전원이 꺼질 때까지의 vmware.log", u: "https://knowledge.broadcom.com/external/article/393550/recovery-plan-failure-during-vm-shutdown.html" }
  - { t: "Broadcom, ESXi 잠금 모드와 콘솔 접근 권한", u: "https://techdocs.broadcom.com/us/en/vmware-cis/vsphere/vsphere/8-0/vsphere-security/securing-esxi-hosts/customizing-hosts-with-the-security-profile/lockdown-mode/lockdown-mode-behavior.html" }
---

아침에 출근하니 쇼핑몰이 열리지 않습니다. 사내 주문 관리 사이트도 먹통이고 메일도 안 됩니다. 서버 관리 화면을 보니 밤사이 가상 머신 수십 대가 한꺼번에 꺼졌습니다.

웹 서버와 메일 서버는 쓰는 프로그램도 다르고 관리자 비밀번호도 다릅니다. 그런데 둘 다 같은 컴퓨터에서 돌고 있었습니다.

## 가상 머신 안에서 보던 디스크가 밖에서는 파일입니다

컴퓨터 한 대를 여러 대처럼 나눠 쓸 수 있습니다. 이렇게 나눈 컴퓨터 하나하나가 가상 머신(VM)입니다. 이들을 돌리는 소프트웨어를 하이퍼바이저라고 합니다. VMware의 ESXi가 그중 하나입니다. ESXi를 설치한 물리 서버를 호스트라고 부릅니다.

웹 서버 `web-01`에 디스크를 하나 달아 줬다고 해 보겠습니다. 웹 서버 안에서는 이 디스크에 폴더를 만들고 사진을 저장합니다. ESXi 쪽에서 보면 그 폴더와 사진이 모두 가상 디스크 파일 안에 들어 있습니다.

ESXi의 파일 시스템인 VMFS에 만든 가상 디스크를 보겠습니다. 스냅샷이 없는 이 예에서는 파일 두 개가 한 쌍입니다. 작은 설명 파일 `web-01.vmdk`에 데이터 파일 이름과 디스크 크기가 적혀 있습니다. [VMware 블로그](https://blogs.vmware.com/cloud-foundation/2021/03/12/hot-extend-clustered-vmdks_rac/#:~:text=Extent%20description)의 설명 파일에서 한 줄을 골라 파일 이름만 바꿨습니다.

```text
RW 314572800 VMFS "web-01-flat.vmdk"
```

따옴표 안의 **`web-01-flat.vmdk`**가 사진이 들어 있는 데이터 파일입니다. `RW` 뒤의 숫자는 512바이트짜리 섹터 수입니다. 내 PC의 Bash에서 디스크 크기를 바이트로 계산해 봅니다.

```console
$ echo $((314572800 * 512))
161061273600
```

1GiB는 1,073,741,824바이트이므로 이 디스크는 정확히 **150GiB**입니다. [vSphere Client](https://knowledge.broadcom.com/external/article/312693/replication-is-not-supported-for-disk-wi.html) 화면에서는 GiB로 계산한 값을 150GB로 표시하기도 합니다.

```map
title: 가상 머신 세 대의 디스크를 누가 읽고 쓸 수 있을까
size: [12, 7]
groups:
  - { t: 가상 머신, x: 0, y: 0, w: 3, h: 7, tone: blue }
  - { t: VMFS 데이터 파일, x: 7.6, y: 0, w: 4.4, h: 7, tone: gray }
nodes:
  - { id: web, x: 0.3, y: 1, w: 2.4, h: 1.5, t: web-01, d: 쇼핑몰, tone: blue }
  - { id: orders, x: 0.3, y: 3, w: 2.4, h: 1.5, t: order-01, d: 주문 관리, tone: blue }
  - { id: mail, x: 0.3, y: 5, w: 2.4, h: 1.5, t: mail-01, d: 메일, tone: blue }
  - { id: host, x: 4, y: 2.75, w: 2.6, h: 2, t: ESXi, d: 하이퍼바이저, tone: ink }
  - { id: a, x: 7.9, y: 1, w: 3.8, h: 1.5, t: web-01-flat.vmdk }
  - { id: b, x: 7.9, y: 3, w: 3.8, h: 1.5, t: order-01-flat.vmdk }
  - { id: c, x: 7.9, y: 5, w: 3.8, h: 1.5, t: mail-01-flat.vmdk }
edges:
  - { from: web, to: host, plain: true, tone: blue }
  - { from: orders, to: host, plain: true, tone: blue }
  - { from: mail, to: host, plain: true, tone: blue }
  - { from: host, to: a, plain: true }
  - { from: host, to: b, plain: true }
  - { from: host, to: c, plain: true }
```

그림에서 웹 서버는 자기 디스크만 씁니다. 가운데 있는 ESXi는 세 대의 디스크를 모두 읽고 씁니다.

파일을 암호화해 열지 못하게 하고 돈을 요구하는 악성 프로그램을 랜섬웨어라고 합니다. 공격자가 ESXi 관리자 권한을 얻으면 VM마다 로그인할 필요가 없습니다. **그 호스트가 쓸 수 있는 디스크 파일**을 한꺼번에 암호화할 수 있습니다.

## 사진은 그대로인데 서버를 켤 수 없는 경우도 있습니다

2023년 2월에 퍼진 랜섬웨어 ESXiArgs는 초기에 설명 파일을 암호화하고 `-flat.vmdk`는 그대로 두기도 했습니다. 앞의 웹 서버로 치면 사진은 그대로인데 ESXi가 디스크를 열지 못하는 겁니다. 데이터 파일이 온전하면 설명 파일을 다시 만들어 복구할 수 있었습니다. 2월 8일부터 퍼진 변종은 큰 파일에서 더 많은 부분을 암호화했습니다. 이때는 복구가 어렵거나 불가능했습니다.

프랑스 침해사고대응팀(CERT-FR)은 인터넷에 노출된 ESXi의 취약점을 의심했습니다. 후보 중 하나가 CVE-2021-21974입니다. VMware가 이 취약점의 패치를 내놓은 날은 2021년 2월 23일입니다. 공격이 알려지기 거의 2년 전입니다.

## 관리자가 쓰는 화면으로 들어오기도 합니다

호스트가 여러 대면 관리자가 서버마다 따로 로그인하기 번거롭습니다. 그래서 여러 ESXi 호스트와 VM을 한 화면에서 관리하는 vCenter를 씁니다.

직원 계정과 그룹을 한곳에서 관리하는 서비스가 Active Directory(AD)입니다. vCenter에 AD를 연동하면 업무용 계정으로도 로그인할 수 있습니다. ESXi 호스트도 AD에 직접 연결할 수 있습니다. 2024년에 공개된 취약점 CVE-2024-37085는 이렇게 연결한 **ESXi 호스트**에 있었습니다.

당시 ESXi는 기본 설정에서 `ESX Admins`라는 AD 그룹의 구성원에게 관리자 권한을 줬습니다. 문제는 **그룹 이름**만 본다는 점입니다. AD에 그런 그룹이 없어도 누군가 같은 이름으로 새로 만들면 그 구성원이 관리자 권한을 얻었습니다. 마이크로소프트는 AD에서 그룹을 만들 권한이 있는 공격자가 이 문제를 악용한 사례를 확인했습니다.

구글이 2025년 7월에 공개한 보고서에는 UNC3944라는 공격 집단이 vCenter를 노린 사례가 나옵니다. 공격자는 전산 지원팀에 전화해 직원 행세를 했습니다. 나중에는 관리자 계정까지 가로채 vCenter에 로그인했습니다. 이어서 AD 서버로 쓰던 VM을 끄고 그 디스크를 다른 VM에 연결했습니다.

## VM 안에서 호스트로 나갈 수도 있을까

웹 서버의 관리자 권한을 얻었다고 해서 ESXi까지 관리할 수는 없습니다. VM 안에서 이 경계를 넘어 호스트 쪽에서 코드를 실행하는 공격을 VM escape라고 합니다.

2025년 3월 4일에 [VMware가 공개한 CVE-2025-22224](https://support.broadcom.com/web/ecx/support-content-notification/-/external/content/SecurityAdvisories/0/25390)가 한 예입니다. ESXi 호스트에서는 VM마다 담당 프로그램(VMX)이 따로 실행됩니다. 이 취약점 때문에 VM 안의 관리자가 호스트에서 VMX의 권한으로 코드를 실행할 수 있었습니다.

VMX의 권한으로 할 수 있는 일에는 제한이 있습니다. 같은 날 공개된 CVE-2025-22225는 이 제한까지 벗어날 수 있는 별개의 취약점입니다.

이런 공격은 ESXi 관리 화면에 접속할 길을 막아도 VM 안에서 시작할 수 있습니다. VM의 운영체제를 업데이트해도 ESXi의 취약점은 그대로 남습니다. ESXi와 vCenter는 따로 패치합니다.

## VM이 꺼진 시각에 어떤 기록이 남았을까

VM이 꺼지면 그 안에서 수상한 동작을 찾는 백신과 보안 도구도 함께 멈춥니다. 그 뒤에 누가 밖에서 디스크 파일을 바꿨는지 VM 안에서는 알기 어렵습니다.

처음 장면으로 돌아가 보겠습니다. 여러 대가 함께 꺼졌다는 사실만으로 공격이라고 단정할 수는 없습니다. 먼저 그 시각에 예정된 점검이 있었는지 확인합니다. vCenter의 작업과 이벤트에서 어느 계정이 언제 종료를 요청했는지 확인합니다. 이어서 해당 VM 폴더의 `vmware.log`에서 실제로 전원이 꺼진 시각을 찾습니다.

다음은 Broadcom이 공개한 [복구 사례](https://knowledge.broadcom.com/external/article/393550/recovery-plan-failure-during-vm-shutdown.html)의 `vmware.log`에서 추린 세 줄입니다.

```text
2025-11-29T08:27:02.309Z ... Receiving PowerState.InitiatePowerOff request.
2025-11-29T08:27:02.400Z ... Completed PowerState.InitiatePowerOff request in 91463 US.
2025-11-29T08:40:47.188Z In(05) vcpu-0 - PIIX4: PM Soft Off.  Good-bye.
```

첫째 줄과 둘째 줄은 중간 부분을 `...`로 표시했습니다. 첫 줄에는 복구 작업 중 VMX가 VM의 전원을 꺼 달라는 요청을 받은 시각이 나옵니다. 둘째 줄을 보면 VMX가 요청을 처리하는 데 0.1초도 걸리지 않았습니다. 이 사례에서 VMX는 VMware Tools를 거쳐 VM 안의 운영체제에 종료를 맡겼습니다. 여기까지가 VMX의 요청 처리 과정입니다.

**실제로 전원이 꺼진 시각은 셋째 줄에 나옵니다.** 운영체제가 종료 절차를 마치고 가상 칩셋에 전원을 꺼 달라고 요청한 시점입니다. 둘째 줄과 셋째 줄의 시각을 비교해 보면, 요청 처리가 끝나고 약 13분 45초 뒤에 전원이 꺼졌습니다. 따라서 요청 처리가 끝난 시각을 VM이 꺼진 시각으로 보면 안 됩니다.

호스트에서 직접 VM을 끄면 vCenter에 요청 계정이 남지 않을 수 있습니다. ESXi 셸에서 내린 명령은 `shell.log`에서 찾습니다. 평소 vCenter와 ESXi의 로그를 별도 서버로 보냅니다. 설정이 살아 있는지는 [Broadcom 안내](https://knowledge.broadcom.com/external/article/318939)대로 ESXi 셸에서 확인합니다. `esxcli system syslog config get`의 `Remote Host`가 `<none>`이 아니라 수집 서버 주소여야 합니다. 이어서 `esxcli system syslog mark --message="syslog-test"`로 시험 문구를 남기고, 수집 서버에 그 문구가 들어왔는지 봅니다. 여러 VM에 종료 요청이 몰리면 알림을 받도록 설정합니다.

## 업무용 계정 없이도 복구할 수 있을까

vCenter와 ESXi를 관리하는 네트워크를 관리망이라고 합니다. 업무용 PC에서는 관리망에 접속할 수 없게 막고 관리 전용 PC에서만 접속을 허용합니다. ESXi의 잠금 모드(Lockdown Mode)를 켜면 호스트에 직접 로그인하는 길도 제한할 수 있습니다.

ESXi 호스트는 업무용 AD에 직접 연결하지 않습니다. vCenter 관리자 계정도 업무용 AD와 분리합니다. 관리자가 로그인할 때는 다단계 인증을 씁니다. 비밀번호를 입력한 뒤 보안 키로 한 번 더 본인을 확인하는 식입니다.

계정을 분리해 두면 장애 때도 도움이 됩니다. AD 서버도 가상 머신으로 돌리는데 그 서버들이 모두 꺼졌다고 해 보겠습니다.

```cycle
title: 업무 계정으로만 VM을 켤 수 있다면
center: 어디서부터 켤까
tone: red
steps:
  - AD 로그인 실패 | 계정을 확인해 줄 서버가 꺼져 있습니다
  - vCenter 접속 실패 | 업무용 AD 계정만 쓸 수 있습니다
  - AD 서버를 못 켬 | VM을 켤 권한은 vCenter에만 있습니다
```

업무용 AD가 멈춰도 쓸 수 있는 비상 계정으로 vCenter에 로그인해 봅니다. vCenter까지 멈추면 ESXi의 잠금 모드에 따라 복구 방법이 달라집니다.

- 일반 모드에서는 호스트의 콘솔 관리 화면(DCUI)이 작동합니다. `DCUI.Access`에 미리 지정한 계정으로 콘솔에서 잠금 모드를 해제할 수 있습니다.
- 엄격한 모드에서는 DCUI 서비스도 멈춥니다. 직접 접속하려면 권한이 있는 예외 계정과 그 계정으로 접속할 경로를 미리 마련해야 합니다.

운영에 적용하기 전에 시험 환경에서 같은 잠금 모드를 켭니다. AD와 vCenter를 모두 쓸 수 없을 때도 정해 둔 절차로 시험용 VM을 켤 수 있는지 확인합니다.

> [!WARNING]
> 가상 머신을 지울 수 있는 계정으로 백업까지 지울 수 있는지 확인합니다. 백업은 별도 계정으로 관리하고 보관 기간에는 관리자도 지울 수 없게 설정합니다. 업무용 AD에 로그인할 수 없는 상태에서 백업으로 VM 한 대를 복구해 켜 봅니다.
