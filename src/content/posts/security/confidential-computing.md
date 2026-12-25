---
title: "하이퍼바이저도 못 읽는 VM 메모리, 기밀 컴퓨팅"
description: "리눅스 6.12 문서를 바탕으로 AMD SEV-SNP와 Intel TDX가 VM 메모리를 보호하는 방식과 원격 증명으로 실행 환경을 확인하는 절차를 설명합니다."
category: security
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "디스크와 통신을 암호화해도 실행 중인 VM의 메모리와 레지스터는 하이퍼바이저가 읽을 수 있습니다. 기밀 컴퓨팅은 이 데이터까지 보호합니다. AMD SEV-SNP는 AMD Secure Processor와 RMP를 쓰고, Intel TDX는 SEAM 모드에서 TDX 모듈을 실행합니다."
  - "원격 증명에서는 VM이 검증자에게 받은 일회용 값(nonce)을 넣어 보고서를 요청합니다. 검증자는 CPU 제조사의 인증서 사슬로 보고서 서명을 검증합니다. 측정값과 nonce까지 확인한 뒤에야 VM에 비밀 정보를 보냅니다."
  - "기밀 컴퓨팅으로도 부채널 공격을 모두 막을 수는 없습니다. 서비스 거부나 게스트 내부의 취약점도 막지 못합니다. 하이퍼바이저가 장치와 오가는 데이터를 볼 수 있으므로 VM 안에서 따로 암호화합니다."
tags: [기밀 컴퓨팅, SEV-SNP, Intel TDX, 원격 증명, attestation, 하이퍼바이저]
needs: [hypervisor-attack, va-to-pa]
next: [dpu]
sources:
  - { t: "리눅스 6.12 문서, 기밀 컴퓨팅 위협 모델", u: "https://github.com/torvalds/linux/blob/v6.12/Documentation/security/snp-tdx-threat-model.rst" }
  - { t: "리눅스 6.12 문서, Intel TDX", u: "https://github.com/torvalds/linux/blob/v6.12/Documentation/arch/x86/tdx.rst" }
  - { t: "리눅스 6.12 문서, AMD 메모리 암호화와 SNP", u: "https://github.com/torvalds/linux/blob/v6.12/Documentation/arch/x86/amd-memory-encryption.rst" }
  - { t: "리눅스 6.12 문서, configfs-tsm 증명 보고서 ABI", u: "https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/testing/configfs-tsm" }
  - { t: "AMD, Secure Encrypted Virtualization 개발자 페이지", u: "https://www.amd.com/en/developer/sev.html" }
---

고객의 의료 기록을 다루는 서비스를 클라우드 가상 머신(VM)으로 옮기려 합니다. 디스크는 암호화했고 통신에는 TLS를 적용했습니다. 그런데 보안 검토에서 이런 질문이 나옵니다. “VM이 의료 기록을 복호화하면 클라우드 운영자도 메모리에서 그 기록을 읽을 수 있나요?”

## 일반 VM에서는 하이퍼바이저가 메모리를 읽을 수 있습니다

VM(게스트)은 물리 서버(호스트)의 메모리 일부를 씁니다. 하이퍼바이저는 게스트 물리 주소를 호스트 물리 주소로 바꾸는 표를 직접 관리합니다. 그래서 [하이퍼바이저를 장악한 사람](/posts/hypervisor-attack/)은 VM 안의 데이터를 그대로 읽고 고칠 수 있습니다. 주소 변환 과정은 [가상 주소와 물리 주소](/posts/va-to-pa/)에서 설명합니다.

리눅스 커널의 [기밀 컴퓨팅 위협 모델 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/security/snp-tdx-threat-model.rst)는 기밀 컴퓨팅을 이렇게 정의합니다. 저장된 데이터나 전송 중인 데이터가 아니라 쓰는 중인 데이터(data in use)의 기밀성과 무결성을 지키는 기술입니다. 이 문서는 잘못 동작할 수 있는 호스트를 새 공격자로 봅니다. 그래서 하이퍼바이저와 호스트 커널은 신뢰 범위 밖에 놓입니다.

보안을 위해 신뢰해야 하는 소프트웨어와 하드웨어를 통틀어 TCB(Trusted Computing Base)라고 합니다. 기밀 VM의 TCB에는 게스트 자체와 CPU, CPU의 보안 관리자만 포함됩니다.

```layers
title: 기밀 VM이 믿는 것과 믿지 않는 것
layers:
  - t: 게스트 앱과 게스트 커널
    d: 보호 대상, 취약점은 그대로 남음
    tone: green
  - t: 게스트 펌웨어와 부트로더
    d: 호스트가 넣으므로 증명으로 확인
    tone: orange
  - t: 하이퍼바이저와 호스트 커널
    d: VM을 만들고 끄지만 private 메모리는 못 읽음
    tone: red
  - t: CPU와 보안 관리자
    d: AMD-SP 펌웨어 또는 TDX 모듈
    tone: ink
```

## AMD와 Intel은 VM 메모리를 어떻게 보호할까

AMD SEV는 VM마다 다른 키로 메모리를 암호화합니다. 별도 프로세서인 AMD Secure Processor(AMD-SP)가 이 키를 관리합니다. [AMD 개발자 페이지](https://www.amd.com/en/developer/sev.html)에 따르면 SEV-ES는 VM이 멈출 때 CPU 레지스터에 담긴 값까지 암호화합니다.

SEV-SNP는 메모리의 무결성도 지킵니다. 하이퍼바이저가 예전 데이터를 다시 넣거나(replay) 메모리 페이지를 다른 주소에 연결하는(remapping) 공격을 막기 위해서입니다.

SEV-SNP는 RMP(Reverse Map Table)로 무결성을 확인합니다. 이 표에는 물리 페이지마다 항목이 하나씩 있습니다. 아래 그림은 리눅스 6.12의 [호스트 코드](https://github.com/torvalds/linux/blob/v6.12/arch/x86/virt/svm/sev.c)에 나온 RMP 항목의 앞부분입니다. 코드 주석에 따르면 이 형식은 Family 19h 프로세서 문서를 따릅니다. 아키텍처 차원에서 정한 공통 형식은 아닙니다.

```bits
title: RMP 항목의 앞 64비트 (Family 19h)
rows:
  - label: 0~11번 비트
    cells: [1, 1, 1, 9]
    groups:
      - { n: 1, t: assigned, tone: blue }
      - { n: 1, t: 크기 }
      - { n: 1, t: 고정 }
      - { n: 1, t: 예약 }
  - label: 12~50번 비트
    cells: [39]
    groups:
      - { n: 1, t: 게스트 물리 주소, tone: ink }
  - label: 51~63번 비트
    cells: [10, 1, 1, 1]
    groups:
      - { n: 1, t: 주인 VM(ASID), tone: ink }
      - { n: 1, t: VMSA }
      - { n: 1, t: validated, tone: green }
      - { n: 1, t: 예약 }
    note: 칸의 숫자는 그 칸이 차지하는 비트 수입니다.
```

각 칸의 숫자는 비트 수를 나타냅니다. 맨 왼쪽 칸이 0번 비트입니다. RMP에는 각 페이지가 어느 VM에 속하고 그 VM의 어느 게스트 물리 주소에 있어야 하는지 기록합니다. 게스트가 `PVALIDATE` 명령으로 자기 페이지를 확인하면 그 결과가 `validated`에 남습니다.

CPU는 호스트가 메모리에 쓸 때와 게스트가 메모리에 접근할 때 RMP를 확인합니다. 접근 요청이 표의 내용과 맞지 않으면 CPU가 페이지 폴트(page fault) 같은 예외를 일으켜 접근을 막습니다. 리눅스 호스트는 이때 페이지 폴트의 원인을 `RMP violation`으로 [기록합니다](https://github.com/torvalds/linux/blob/v6.12/arch/x86/mm/fault.c).

Intel TDX는 SEAM(Secure Arbitration Mode)이라는 CPU 모드를 사용합니다. [커널 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/arch/x86/tdx.rst)에 따르면 CPU가 TDX 모듈을 증명합니다. 이 모듈은 SEAM의 격리된 메모리 영역에서 실행되며 호스트와 게스트 사이의 상호작용을 관리합니다.

TDX는 MKTME 키로 메모리를 암호화합니다. TDX용 키 ID는 SEAM 모드에서만 쓸 수 있습니다. 게스트의 레지스터 상태도 호스트에게서 격리됩니다.

SEV-SNP와 TDX는 모두 게스트 메모리를 비공개(private) 영역과 공유(shared) 영역으로 나눕니다. 게스트 키로 암호화한 private 페이지는 호스트가 읽을 수 없습니다. 하이퍼바이저와 데이터를 주고받으려면 게스트가 일부 페이지를 shared로 바꿔야 합니다.

## 원격 증명으로 VM의 실행 환경을 확인합니다

하이퍼바이저는 여전히 게스트의 펌웨어와 커널, 커널 명령줄을 고를 수 있습니다. 위협 모델 문서는 증명(attestation)으로 확인하기 전까지 이 셋을 신뢰하지 말라고 권합니다.

원격 증명에서는 VM 밖의 검증자가 두 가지를 확인합니다. VM이 실제로 SEV-SNP나 TDX를 쓰는지, 예상한 이미지로 부팅했는지입니다. 아래 그림에서 검증자는 키 서버입니다. 키 서버는 매번 무작위 값(nonce)을 보내고 보고서에 같은 값이 있는지 확인합니다.

```seq
title: 디스크 키를 받기 전에 증명합니다
actors: [키 서버, 게스트, CPU 보안 관리자]
msgs:
  - { from: 키 서버, to: 게스트, t: 무작위 nonce }
  - { from: 게스트, to: CPU 보안 관리자, t: "보고서 요청(nonce 포함)" }
  - { from: CPU 보안 관리자, to: 게스트, t: 측정값과 서명이 든 보고서 }
  - { from: 게스트, to: 키 서버, t: 보고서 }
  - { note: 인증서 사슬, 측정값, nonce 확인, at: 키 서버, tone: blue }
  - { from: 키 서버, to: 게스트, t: 디스크 키, tone: green }
foot: TDX에서는 TDX 모듈의 TDREPORT를 Quoting Enclave가 서명된 Quote로 바꿉니다.
```

SEV-SNP에서는 AMD-SP가 VM 실행 전의 메모리 내용을 측정해 보고서에 측정값을 넣습니다. 보고서에는 칩마다 다른 키인 VCEK로 서명합니다. [커널 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/virt/coco/sev-guest.rst)에 따르면 VCEK는 각 칩에 고유한 비밀값에서 유도합니다. 클라우드 사업자가 미리 넣어 둔 키인 VLEK로 서명할 수도 있습니다.

검증자는 먼저 AMD 키 배포 서비스(KDS)에서 받은 ARK와 ASK 인증서로 VCEK 인증서를 검증합니다. 그런 다음 VCEK 인증서의 공개 키로 보고서 서명을 확인합니다. VirTEE 프로젝트의 [snpguest](https://github.com/virtee/snpguest/blob/v0.12.0/README.md)도 이 순서로 검증합니다. VLEK로 서명한 경우에는 ASK 대신 ASVK 인증서를 씁니다.

TDX 모듈은 측정값을 두 종류의 레지스터에 나눠 기록합니다. MRTD에는 초기 구성과 펌웨어의 측정값을 기록합니다. RTMR에는 부팅 중에 커널, 명령줄, 초기 램 디스크(initrd) 등을 측정한 값을 기록합니다.

게스트가 TDX 모듈에서 받는 보고서를 TDREPORT라고 합니다. 이 보고서의 메시지 인증 코드(MAC)를 확인하는 키는 해당 플랫폼에서만 쓸 수 있습니다. 외부에서는 TDREPORT를 직접 검증할 수 없습니다. 그래서 SGX Quoting Enclave가 TDREPORT를 확인한 뒤 원격 검증용 보고서(Quote)에 서명합니다.

## 기밀 VM에서 증명 보고서를 받는 방법

기밀 VM 안에서 메모리 암호화 기능을 봅니다. `-t`는 줄 앞의 시각을 뺍니다. 아래는 SEV-SNP 게스트의 출력 형식입니다. 리눅스 6.12에서 첫 줄은 [`mem_encrypt.c`](https://github.com/torvalds/linux/blob/v6.12/arch/x86/mm/mem_encrypt.c#L45-L83), 둘째 줄은 [`coco/sev/core.c`](https://github.com/torvalds/linux/blob/v6.12/arch/x86/coco/sev/core.c#L2537-L2551)가 출력합니다.

```console
$ sudo dmesg -t | grep -E 'Memory Encryption Features|SEV: Status'
Memory Encryption Features active: AMD SEV SEV-ES SEV-SNP
SEV: Status: SEV SEV-ES SEV-SNP
```

TDX 게스트라면 첫 줄 끝에 `Intel TDX`가 나오고 `SEV: Status`는 없습니다. SEV-SNP 게스트의 둘째 줄에는 켜진 기능에 따라 이름이 더 붙을 수 있습니다.

리눅스 6.7부터는 SEV-SNP와 TDX 모두 configfs의 [TSM 보고서 인터페이스](https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/testing/configfs-tsm)에서 보고서를 받을 수 있습니다. 파일과 디렉터리로 커널 기능을 설정하는 configfs가 `/sys/kernel/config`에 마운트돼 있어야 합니다.

ABI 문서에는 `inblob`에 최대 64바이트를 넣을 수 있다고 나옵니다. 하지만 리눅스 6.12의 SEV-SNP와 TDX 드라이버는 정확히 64바이트를 요구합니다. 길이가 다르면 `outblob`을 읽을 때 `EINVAL` 오류가 납니다.

운영 환경에서는 키 서버가 보낸 nonce를 64바이트에 맞춰 넣고, 여기서는 무작위 값을 씁니다. 같은 VM 안에서 빈 작업 폴더를 만들고 보고서를 받습니다.

```bash
work=$(mktemp -d /tmp/tsm.XXXXXXXX) && cd "$work" &&
head -c 64 /dev/urandom > nonce.bin &&
report=/sys/kernel/config/tsm/report/$(basename "$work") &&
sudo mkdir "$report" && {
  sudo cat "$report/provider"
  sudo tee "$report/inblob" < nonce.bin > /dev/null
  sudo cat "$report/outblob" > report.bin
  sudo rmdir "$report"
}
```

`provider`는 보고서 형식을 알려 줍니다. ABI 문서에 따르면 SEV-SNP에서 `sev_guest`, TDX에서 `tdx_guest`입니다. `report.bin`을 키 서버로 보내면 키 서버가 앞서 설명한 순서로 검증합니다.

이 스크립트는 SEV-SNP 게스트가 최고 권한 수준인 VMPL0에서 실행되는 일반적인 구성을 가정합니다. 서비스 모듈이나 게스트 안의 가상화 계층인 paravisor가 VMPL0을 쓰기도 합니다. 이때는 ABI 문서의 `privlevel`도 맞춰야 보고서를 받을 수 있습니다.

## 입출력과 호스트 메모리 비용은 얼마나 늘어날까

추가 비용은 주로 하이퍼바이저를 거치는 작업에서 생깁니다. SEV 게스트에서 DMA(장치가 CPU를 거치지 않고 메모리에 직접 읽고 쓰는 방식)는 모두 shared 메모리를 거쳐야 합니다. TDX도 대부분의 DMA에 SWIOTLB라는 중간 버퍼를 씁니다. 이 때문에 장치와 주고받는 데이터를 한 번 더 복사합니다.

MMIO는 메모리 주소로 장치를 읽고 쓰는 방식입니다. TDX 게스트에서는 MMIO와 포트 I/O가 `#VE` 예외를 일으키고, 게스트 커널이 그 접근을 에뮬레이션해 호스트에 보내는 TDCALL로 바꿉니다.

호스트에서는 TDX 모듈을 초기화할 때 시스템 메모리의 약 1/256을 메타데이터 저장에 씁니다. 메모리가 512GiB라면 512 ÷ 256 = 2GiB입니다.

리눅스 6.12의 TDX 호스트는 실행 중인 커널에서 새 커널을 바로 시작하는 kexec을 지원하지 않습니다. TDX를 켜면 S3 절전 모드도 꺼집니다. SEV는 주소 공간 식별자(ASID)로 메모리 키를 구분합니다. 따라서 동시에 실행할 수 있는 암호화 VM 수는 CPU가 알려 주는 ASID 수를 넘을 수 없습니다.

## 기밀 VM에서도 어떤 공격에 주의해야 할까

하이퍼바이저는 여전히 VM을 멈추거나 삭제할 수 있습니다. 위협 모델은 호스트가 게스트에 자원을 주지 않는 서비스 거부 공격을 다루지 않습니다.

실행 시간이나 캐시 상태 같은 간접 단서로 정보를 알아내는 부채널도 공격 면에 남습니다. CPU가 미리 실행했다가 버린 명령의 흔적을 이용하는 transient execution 부채널도 마찬가지입니다. SEV-SNP에서는 최근 알려진 부채널 공격을 추가로 막는 기능을 선택해 켤 수 있습니다. AMD는 이 기능으로도 부채널 공격을 모두 막는다고 보장하지는 않습니다.

게스트 내부의 취약점도 그대로 남습니다. 예를 들어 웹 서버에 원격 코드 실행 취약점이 있으면 메모리를 암호화해도 공격자가 게스트 안에서 데이터를 읽을 수 있습니다. 하이퍼바이저가 전달하는 장치 입력, 시간, 난수, 인터럽트도 그대로 믿어서는 안 됩니다.

> [!WARNING]
> 디스크와 네트워크 장치로 오가는 데이터는 shared 메모리를 거치므로 하이퍼바이저가 볼 수 있습니다. 기밀 VM 안에서도 디스크 암호화와 TLS를 계속 사용합니다. 키 서버는 원격 증명을 마친 뒤에만 VM에 디스크 키를 보내도록 설정합니다.
