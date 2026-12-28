---
title: "방어가 이렇게 많은데 메모리 공격은 왜 계속 통할까"
description: "2013년 논문 SoK: Eternal War in Memory의 여섯 단계 모델로 NX, ASLR, 스택 쿠키가 막는 곳과 비워 둔 곳을 짚고, 그 뒤에 바뀐 방어를 확인합니다."
category: security
level: 2
date: 2026-12-28
checked: 2026-12-28
tldr:
  - "SoK: Eternal War in Memory(2013)는 제어 흐름 탈취를 여섯 단계로 나눕니다. 2013년에 널리 쓰인 ASLR, 스택 쿠키, NX는 모두 4단계부터 막습니다. 버그가 일어나는 1~2단계는 열려 있었습니다."
  - "앞 단계를 막는 방어는 성능 저하나 호환성 문제로 쓰이지 못했습니다. 논문은 평균 성능 저하가 대략 10%를 넘으면 널리 쓰이지 않는다고 봤습니다."
  - "그 뒤 PIE 기본화, CFI, 하드웨어 섀도 스택이 들어왔습니다. Android는 새 코드를 메모리 안전 언어로 써서 2025년 메모리 안전 취약점 비율을 처음 20% 아래로 낮췄습니다."
tags: [메모리 공격, NX, ASLR, 스택 쿠키, CFI, 섀도 스택]
needs: [use-after-free, va-to-pa]
next: [binary-hardening, confidential-computing]
sources:
  - { t: "Szekeres 외, SoK: Eternal War in Memory (IEEE S&P 2013)", u: "https://people.eecs.berkeley.edu/~dawnsong/papers/Oakland13-SoK-CR.pdf" }
  - { t: "CVE-2011-4130 기록 (ProFTPD 1.3.3g 전 판)", u: "https://www.cve.org/CVERecord?id=CVE-2011-4130" }
  - { t: "리눅스 6.12 문서, CET 섀도 스택", u: "https://github.com/torvalds/linux/blob/v6.12/Documentation/arch/x86/shstk.rst" }
  - { t: "Ubuntu 보안 문서, 기본 컴파일러와 링커 옵션(PIE)", u: "https://documentation.ubuntu.com/security/security-features/process-memory/compiler-flags/" }
  - { t: "Google, Rust in Android: move fast and fix things (2025년 11월)", u: "https://blog.google/security/rust-in-android-move-fast-fix-things/" }
---

NX와 ASLR을 켜고 스택 쿠키까지 넣어 빌드한 FTP 서버가 있다고 해 봅니다. 그 서버가 ProFTPD 1.3.3g 전 판이라면 2011년에 공개된 [CVE-2011-4130](https://www.cve.org/CVERecord?id=CVE-2011-4130)을 안고 있습니다. 로그인한 사용자가 서버에서 임의의 코드를 실행할 수 있는 버그입니다. 반납한 메모리를 다시 쓰는 use-after-free입니다.

Szekeres, Payer, Wei, Song의 2013년 논문 [SoK: Eternal War in Memory](https://people.eecs.berkeley.edu/~dawnsong/papers/Oakland13-SoK-CR.pdf)는 이 사례를 표 1에 넣었습니다. ROP와 정보 유출로 NX와 ASLR을 함께 무력화한 공격의 목록입니다. 스택 쿠키까지 켠 서버라는 앞의 조건은 설명을 위한 가정이고, 쿠키에 대한 논문의 설명은 아래에 있습니다. 이 글을 읽으면 방어마다 공격의 어느 단계를 막는지, 왜 앞 단계가 비어 있었는지, 그 뒤 무엇이 바뀌었는지 말할 수 있습니다.

## 메모리 권한에서 NX가 보입니다

리눅스에서는 프로세스의 메모리 배치를 `/proc/<pid>/maps`로 봅니다. 아래는 [proc_pid_maps(5) man page](https://man7.org/linux/man-pages/man5/proc_pid_maps.5.html)가 예로 든 `dbus-daemon`의 출력에서 몇 줄을 고른 것입니다. 직접 실행한 결과가 아닙니다.

```text
address           perms offset  dev   inode       pathname
00400000-00452000 r-xp 00000000 08:02 173521      /usr/bin/dbus-daemon
00652000-00655000 rw-p 00052000 08:02 173521      /usr/bin/dbus-daemon
00e03000-00e24000 rw-p 00000000 00:00 0           [heap]
...
35b1c00000-35b1dac000 r-xp 00000000 08:02 135870  /usr/lib64/libc-2.15.so
...
7fffb2c0d000-7fffb2c2e000 rw-p 00000000 00:00 0   [stack]
```

`perms`의 `r`, `w`, `x`는 읽기, 쓰기, 실행 권한입니다. 코드 영역은 `r-xp`라서 실행할 수 있지만 쓸 수 없습니다. 힙과 스택은 `rw-p`라서 쓸 수 있지만 실행할 수 없습니다. CPU는 [페이지 표](/posts/va-to-pa/) 항목의 실행 금지 비트를 확인해 이 구분을 지킵니다. 데이터 영역의 실행을 막는 방어가 NX(Non-eXecute)입니다. Windows에서는 DEP라고 부르고, 논문은 이 정책을 Non-executable Data라고 부릅니다.

첫 줄의 `00400000`은 GNU 링커가 x86-64에서 [PIE가 아닌 실행 파일을 놓는 기본 주소](https://sourceware.org/git/?p=binutils-gdb.git;a=blob;f=ld/emulparams/elf_x86_64.sh;hb=binutils-2_47)입니다. PIE(Position Independent Executable)는 어느 주소에 올려도 실행되도록 만든 실행 파일입니다. ASLR은 실행할 때마다 메모리 영역의 시작 주소를 무작위로 바꾸는 방어입니다. 이 프로그램은 PIE가 아니라서 ASLR을 켜도 본체가 늘 같은 자리에 놓입니다.

## 논문은 공격을 여섯 단계로 나눕니다

논문은 메모리 버그를 두 가지로 봅니다. 포인터가 객체의 범위를 벗어나는 버그와, 이미 반납한 객체를 가리키는 버그입니다. 뒤쪽이 [use-after-free](/posts/use-after-free/)입니다.

이 버그로 하는 공격은 네 종류입니다. 코드 변조는 프로그램 코드를 고칩니다. 제어 흐름 탈취는 실행 위치를 바꿉니다. 데이터 변조는 `isAdmin` 같은 일반 변수만 바꾸고, 정보 유출은 메모리 내용을 읽어 갑니다. 그 가운데 제어 흐름 탈취를 여섯 단계로 나누고, 단계마다 그 단계를 막는 정책을 붙입니다.

```flow
title: 제어 흐름 탈취의 여섯 단계와 막는 방어
desc: 초록은 2013년에 널리 쓰인 방어입니다. 논문 2·3장, 그림 1, 표 2를 따랐습니다.
steps:
  - t: 1. 포인터가 잘못된 곳으로
    d: 메모리 안전 검사, 쓰이지 않음
  - t: 2. 그 포인터로 읽거나 쓰기
    d: 메모리 안전 검사, 쓰이지 않음
  - t: 3. 코드 포인터 바꾸기
    d: 코드 포인터 무결성, 데이터 무결성(WIT), 쓰이지 않음
  - t: 4. 공격 코드의 주소 맞히기
    d: ASLR
    tone: green
  - t: 5. 바뀐 주소로 이동
    d: CFI는 안 쓰임, 스택 쿠키만 쓰임
    tone: orange
  - t: 6. 공격 코드 실행
    d: NX
    tone: green
```

모델로 보면 한 단계만 확실히 막아도 이 경로의 공격은 실패합니다. 다만 뒤 단계일수록 우회로가 많습니다. NX는 새로 넣은 코드만 막고, 이미 있는 코드 조각을 이어 쓰는 ROP(Return-Oriented Programming)는 막지 못합니다. ASLR은 주소를 알아내는 정보 유출에 약합니다.

스택 쿠키는 함수가 돌아가기 직전에 리턴 주소 앞의 값이 그대로인지 확인합니다. 논문은 스택 쿠키를 5단계를 일부만 막는 CFI(Control-flow Integrity)로 분류합니다. CFI는 간접 호출과 리턴이 원래 코드가 허락한 곳으로만 가는지 검사하는 정책입니다.

## ProFTPD에서는 세 방어가 모두 비켜 갔습니다

표 1과 본문에 따르면 ProFTPD 공격은 서버가 보내는 상태 메시지 `226 Transfer Complete`를 가리키는 포인터를 바꿨습니다. 그러자 응답에 메모리 내용이 섞여 나왔고, 거기서 코드 주소가 드러나 4단계의 ASLR이 힘을 잃었습니다.

논문은 표 1의 공격이 모두 함수 포인터나 vtable을 바꿔 간접 호출에서 흐름을 가로챘다고 적습니다. 그래서 리턴만 검사하는 스택 쿠키는 상관이 없었습니다. 6단계에서는 서버에 원래 있던 코드를 ROP로 이어 써서 NX도 문제가 되지 않았습니다. 1~3단계에는 2013년에 운영에 쓰인 방어가 없었습니다.

## 앞 단계 방어는 느리거나 호환되지 않았습니다

논문 표 2는 방어 기술마다 SPEC CPU 벤치마크로 잰 평균 성능 저하를 모았습니다.

```bars
title: 방어 기술별 평균 성능 저하
desc: 초록은 2013년에 널리 쓰인 것입니다. 논문 표 2의 평균값입니다.
foot: 개발자가 보고한 값이고 측정 환경이 서로 달라 대략적인 값입니다. 32비트 PIE는 본체까지 무작위로 놓는 ASLR입니다.
rows:
  - { t: SoftBound+CETS, v: 116, label: 116% }
  - { t: DFI, v: 104, label: 104% }
  - { t: Abadi CFI, v: 16, label: 16% }
  - { t: WIT, v: 10, label: 10% }
  - { t: 32비트 PIE, v: 10, label: 10% }
  - { t: 소프트웨어 섀도 스택, v: 5, label: 5% }
  - { t: 스택 쿠키, v: 0, label: 0%, tone: green }
  - { t: ASLR(라이브러리), v: 0, label: 0%, tone: green }
  - { t: NX, v: 0, label: 0%, tone: green }
```

논문은 평균 성능 저하가 대략 10%를 넘는 기술은 운영 환경에서 널리 쓰이지 않는다고 봤습니다. 5% 미만이어야 한다는 의견도 소개합니다. 논문은 그 예로 32비트에서 PIE가 10~25% 느려서 대부분의 리눅스 배포판이 라이브러리 위치만 무작위로 바꿨다고 설명합니다. 논문의 정리는 표 2에서 운영에 쓰인 기술이 성능 저하가 거의 없는 것뿐이라는 것입니다.

논문이 운영에 쓰일 조건으로 든 것은 속도만이 아닙니다.

| 조건 | 논문이 말하는 뜻 | 걸린 예 |
| --- | --- | --- |
| 낮은 성능 저하 | 평균 대략 10% 이하 | SoftBound+CETS, DFI |
| 오탐 없음 | 정상 동작을 공격으로 보고 멈추면 안 됨 | WIT를 적용하지 않은 라이브러리가 만든 객체 |
| 바이너리 호환 | 방어를 적용하지 않은 라이브러리와 함께 링크됨 | SoftBound+CETS, WIT, Abadi CFI |
| 모듈 지원 | `.so` 같은 공유 라이브러리를 따로 빌드할 수 있음 | 프로그램 전체의 포인터 분석이 필요한 방식 |

논문은 WIT와 Abadi CFI가 비교적 빠른데도 쓰이지 않은 원인으로 호환성과 모듈 문제를 꼽습니다. 그리고 데이터 무결성이나 CFI 같은 더 강한 정책이 필요하다고 봅니다. 그런 방어를 LLVM과 GCC 같은 컴파일러에 넣어 공개하자고 제안하며 "The war is not over."라는 문장으로 끝납니다.

## 2013년 뒤에 바뀐 것

본체의 ASLR부터 바뀌었습니다. 64비트에서는 PIE의 성능 저하가 작습니다. [Ubuntu 보안 문서](https://documentation.ubuntu.com/security/security-features/process-memory/compiler-flags/)에 따르면 Ubuntu는 16.10부터 amd64 등 64비트 세 아키텍처에서 PIE를 기본으로 했습니다. 17.10부터는 모든 아키텍처가 PIE입니다.

5단계를 막는 CFI도 운영체제에 들어갔습니다. [Windows의 CFG](https://learn.microsoft.com/en-us/windows/win32/secbp/control-flow-guard)는 컴파일러가 간접 호출 앞에 검사를 넣고 커널이 올바른 호출 대상을 관리합니다. [Android](https://source.android.com/docs/security/test/cfi)는 8.1에서 미디어 스택에 LLVM의 CFI를 켰고 9에서 커널과 다른 구성 요소로 넓혔습니다.

리턴 주소는 CPU가 직접 지키게 됐습니다. 섀도 스택은 호출할 때 리턴 주소의 사본을 따로 두고, 돌아갈 때 둘을 비교하는 방식입니다. Intel CET(Control-flow Enforcement Technology)는 사용자 프로그램이 직접 고칠 수 없는 메모리에 이 사본을 둡니다. 리눅스는 [6.6부터 x86에서 사용자 공간 섀도 스택](https://github.com/torvalds/linux/blob/v6.6/Documentation/arch/x86/shstk.rst)을 지원합니다. CPU, 커널 설정, 그 옵션으로 빌드한 라이브러리가 모두 있어야 켜집니다.

1~2단계에서는 언어를 바꾸는 쪽이 성과를 냈습니다. 논문은 C/C++ 코드가 수십억 줄이라 전부 다시 쓰는 것은 비현실적이라고 했습니다. Android는 기존 코드를 다시 쓰는 대신 새 코드부터 Rust 같은 메모리 안전 언어로 썼습니다. Google은 Android 취약점 가운데 메모리 안전 취약점의 비율이 [2019년 76%에서 2022년 35%로](https://security.googleblog.com/2022/12/memory-safe-languages-in-android-13.html) 줄었다고 밝혔습니다. [2025년 자료](https://blog.google/security/rust-in-android-move-fast-fix-things/)에서는 처음으로 20% 아래로 내려갔습니다.

VM 메모리를 암호화하는 [기밀 컴퓨팅](/posts/confidential-computing/)도 이 싸움을 대신하지 않습니다. 호스트가 VM 메모리를 읽지 못하게 할 뿐, VM 안 프로그램의 메모리 버그는 그대로입니다. 내 서버의 실행 파일에 이 방어가 켜졌는지는 [실행 파일 보호 확인](/posts/binary-hardening/)에서 `readelf`로 봅니다.
