---
title: "반납한 메모리를 다시 쓰면 생기는 일"
description: "C 프로그램에서 dog의 첫 글자가 엉뚱하게 바뀐 이유를 알면 커널의 use-after-free가 왜 위험한지도 보입니다."
category: security
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "메모리를 반납하고도 예전에 쓰던 포인터로 그 자리를 다시 읽거나 쓰는 버그를 use-after-free라고 합니다."
  - "그 자리에 새 자료가 들어오면 엉뚱한 자료를 읽거나 고칠 수 있습니다. 커널에서 권한 정보가 바뀌면 일반 사용자가 관리자 권한을 얻을 수도 있습니다."
  - "커널을 업데이트하고 재부팅한 뒤에는 `uname -r`로 새 커널이 실행 중인지 확인합니다."
tags: [use-after-free, 메모리, AddressSanitizer, 리눅스 커널, 권한 상승, CVE-2024-1086]
needs: []
next: [ebpf, ai-attack-cost]
sources:
  - { t: "C11 표준 초안 N1570 6.2.4절과 7.22.3절", u: "https://www.open-std.org/jtc1/sc22/wg14/www/docs/n1570.pdf#page=56" }
  - { t: "AddressSanitizer가 반납한 메모리를 검사하는 방법", u: "https://github.com/google/sanitizers/wiki/AddressSanitizerAlgorithm" }
  - { t: "리눅스 커널의 nf_tables 수정 기록", u: "https://github.com/torvalds/linux/commit/f342de4e2f33e0e39165d8639387aa6c19dff660" }
  - { t: "CISA의 실제 악용 취약점 목록 중 CVE-2024-1086", u: "https://raw.githubusercontent.com/cisagov/kev-data/develop/known_exploited_vulnerabilities.json#:~:text=CVE-2024-1086" }
  - { t: "Ubuntu의 CVE-2024-1086 수정 버전과 임시 조치", u: "https://ubuntu.com/security/CVE-2024-1086" }
---

리눅스 커널 보안 공지를 읽다 보면 **use-after-free**라는 말이 자주 나옵니다. 프로그램이 다 썼다고 반납한 메모리를 다시 썼다는 뜻입니다. 그사이 다른 자료가 그 자리에 들어왔다면 어떻게 될까요?

## dog를 넣었는데 log가 나옵니다

메모리에 `cat`을 적었다가 그 자리를 반납합니다. 다시 메모리를 받아 `dog`를 적습니다. 그런 다음 `cat`이 있던 주소로 첫 글자를 고쳐 보겠습니다. 아래 C 코드를 `demo.c`로 저장합니다.

```c
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

int main(void) {
    setbuf(stdout, NULL);
    char *p = malloc(4);
    if (!p) return 1;
    strcpy(p, "cat");
    printf("p: %p %s\n", (void *)p, p);
    char *old = p;
    free(p);

    char *q = malloc(4);
    if (!q) return 1;
    strcpy(q, "dog");
    printf("q: %p %s\n", (void *)q, q);

    printf("old[0]: %c\n", old[0]);
    old[0] = 'l';
    printf("q: %s\n", q);
    free(q);
}
```

```console
$ cc -O0 -g demo.c -o demo
$ ./demo
p: 0x1000 cat
q: 0x1000 dog
old[0]: d
q: log
```

첫 두 줄에 `0x1000`이 두 번 나옵니다. 주소는 예시로 바꿨습니다. 처음에 `cat`이 있던 자리와 나중에 `dog`가 들어간 자리가 똑같습니다. 마지막 줄에서는 `dog`의 첫 글자가 바뀌었습니다. 코드에서 손댄 곳은 `old[0]`인데 왜 `q`로 읽은 글자가 바뀌었을까요?

## 주소를 두 군데 적어도 cat은 하나입니다

`malloc(4)`는 메모리 4바이트를 빌려서 첫 칸의 주소를 돌려줍니다. 이 주소를 담는 변수를 포인터라고 합니다. 여기서는 `p`가 포인터입니다.

`strcpy(p, "cat")`은 그 자리로 `cat`을 복사합니다. 세 글자에 왜 네 칸이 필요할까요? C에서는 문자열 끝을 표시하는 `\0`도 한 칸을 차지합니다.

`char *old = p;`를 실행하면 `old`에도 같은 주소가 들어갑니다. 여기서 `free(p)`를 부르면 `cat`이 있던 네 칸을 반납합니다. 이때 `old`에 복사해 둔 주소까지 저절로 지워지지는 않습니다.

```bits
title: 첫 번째 실행에서 같은 주소에 들어간 네 바이트
desc: 왼쪽부터 한 칸에 1바이트입니다.
rows:
  - label: p가 가리키는 자리에 cat을 쓴 직후
    cells: [c, a, t, '\0']
    groups:
      - { n: 3, t: p로 쓴 세 글자, tone: blue }
      - { n: 1, t: 끝 }
  - label: 반납한 자리를 q가 받아 dog를 쓴 직후
    cells: [d, o, g, '\0']
    groups:
      - { n: 1, t: "old[0]", tone: orange }
      - { n: 3, t: 나머지 세 칸, tone: green }
  - label: "old[0]에 l을 쓴 뒤 q로 읽은 값"
    cells: [l, o, g, '\0']
    groups:
      - { n: 1, t: 덮어씀, tone: red }
      - { n: 3, t: 그대로, tone: green }
```

`old[0]`은 `old`가 가리키는 첫 칸입니다. 이번 실행에서는 `old`에 남아 있던 주소를 따라가니 `d`가 나왔습니다. 바로 그 칸에 `l`을 썼으니 `q`로 읽어도 `log`가 나옵니다.

> [!WARNING]
> 매번 `log`가 나오지는 않습니다. C에서 반납한 자리를 옛 포인터로 읽거나 쓰면 **정의되지 않은 동작**이 됩니다. 어떤 결과가 나올지 보장할 수 없다는 뜻입니다. 다음번에 같은 주소를 다시 받아도 옛 포인터가 유효해지지는 않습니다.

## 다른 주소를 받으면 괜찮을까

이번에는 컴파일할 때 `-fsanitize=address`를 붙입니다. AddressSanitizer(ASan)는 프로그램이 메모리를 읽고 쓸 때 그 자리를 써도 되는지 검사합니다. 오류가 난 코드의 줄 번호도 보려고 `-g`를 함께 줬습니다.

```console
$ cc -O0 -g -fsanitize=address demo.c -o check
$ ./check
p: 0x2000 cat
q: 0x2020 dog
...
==3==ERROR: AddressSanitizer: heap-use-after-free on address 0x2000 ...
READ of size 1 at 0x2000 thread T0
    #0 0x3100 in main /tmp/example/demo.c:19
...
freed by thread T0 here:
...
    #1 0x3200 in main /tmp/example/demo.c:12
...
previously allocated by thread T0 here:
...
    #1 0x3300 in main /tmp/example/demo.c:7
...
```

이번에는 두 주소가 다릅니다. ASan은 반납한 자리를 바로 빌려주지 않고 잠시 따로 둡니다. 그동안 누가 그 자리를 읽거나 쓰면 오류를 냅니다. `heap-use-after-free`의 `heap`은 `malloc`으로 빌려 쓰는 메모리 영역입니다.

오류 메시지에 나온 줄 번호를 아래에서 위로 읽어 보세요. 7번째 줄에서 빌린 메모리를 12번째 줄에서 반납했습니다. 그런데 19번째 줄에서 그 주소로 1바이트를 읽었습니다. `READ of size 1`이 그 말입니다. `l`을 쓰는 줄까지 가지도 못했습니다.

## 언제 반납해야 할까

`cat`의 첫 글자만 나중에 필요하다면 반납하기 전에 글자 하나를 복사해 두면 됩니다. `char first = p[0];`이라고 쓰면 그 자리에 나중에 무슨 글자를 쓰든 `first`에는 `c`가 남습니다.

원래 문자열을 고쳐야 한다면 `old`까지 다 쓴 뒤에 반납합니다. 위 코드에서 `free(p)`를 `free(q)` 바로 앞으로 옮겼습니다. 두 번째 `malloc`이 실패할 때도 `free(p)`를 부르고 끝내도록 고쳤습니다.

다시 실행하니 `old[0]`에서 `c`를 읽었습니다. 그 칸에 `l`을 써도 `dog`는 그대로였습니다.

러스트는 소유권 규칙으로 이런 실수를 잡습니다. 값마다 소유자가 있고 다른 코드는 그 값을 빌려 씁니다. 소유자가 메모리를 반납한 뒤에도 빌린 쪽이 그 값을 쓴다면 어떻게 될까요? 안전한 러스트 코드에서는 이때 컴파일 오류가 납니다.

## 커널은 패킷을 버리고도 처리를 계속했습니다

리눅스 커널에서도 반납한 메모리에 다시 접근하는 버그가 나왔습니다. 네트워크로 오가는 데이터 덩어리를 패킷이라고 합니다. 리눅스 커널의 `nf_tables`는 방화벽 규칙에 따라 패킷을 통과시킬지 버릴지 판단합니다.

패킷을 버리면 그 패킷을 담았던 메모리도 반납합니다. 이때 방화벽은 검사를 요청한 쪽에 처리를 여기서 끝내라고 알려야 합니다.

```seq
title: CVE-2024-1086에서 엇갈린 처리 결과
actors: [패킷 처리 코드, 방화벽, 메모리 관리자]
msgs:
  - { from: 패킷 처리 코드, to: 방화벽, t: 패킷 검사 요청 }
  - { note: 규칙에 따라 패킷을 버림, at: 방화벽 }
  - { from: 방화벽, to: 메모리 관리자, t: 패킷 메모리 반납, tone: orange }
  - { from: 방화벽, to: 패킷 처리 코드, t: 계속 처리, tone: red, dash: true }
  - { note: 반납한 패킷에 다시 접근, at: 패킷 처리 코드, tone: red }
```

그런데 특정 규칙을 만나면 방화벽이 패킷을 버리고도 계속 처리하라는 값을 돌려줬습니다. 이 버그가 `CVE-2024-1086`입니다. 리눅스 커널 개발자들은 2024년 1월에 이런 규칙을 거부하도록 고쳤습니다.

## 커널에서는 권한까지 바뀔 수 있습니다

서버에서 이미 프로그램을 실행할 수 있는 사용자는 이 버그를 이용해 더 높은 권한을 얻을 수 있었습니다. 이를 권한 상승이라고 합니다. 미국 사이버보안·인프라보안국(CISA)은 이 취약점이 랜섬웨어 공격에 쓰였다고 기록했습니다.

메모리를 잘못 썼는데 왜 권한까지 바뀔까요? 방화벽과는 별개의 예로 권한 정보를 보겠습니다. 커널은 프로세스가 어느 사용자로 실행되는지, 어떤 권한이 있는지를 `struct cred`에 모아 둡니다. 이렇게 여러 값을 한데 묶은 자료를 구조체라고 합니다.

한 프로세스가 쓰던 구조체를 반납한 자리에 다른 사용자의 권한 정보가 들어올 수 있습니다. 이때 커널이 옛 포인터로 값을 쓰면 엉뚱한 프로세스의 권한이 바뀔 수 있습니다. 앞에서 `old`로 쓴 한 글자가 `q`에서 보인 것과 같습니다.

커널에는 구조체를 빠르게 빌려주고 돌려받는 slab 캐시가 있습니다. 권한 정보용 캐시를 따로 두면 다른 종류의 자료가 그 자리를 곧바로 쓰기 어려워집니다.

그래도 같은 종류끼리는 자리를 다시 씁니다. 커널 개발자는 테스트할 때 커널용 AddressSanitizer인 KASAN을 켜서 반납한 자리를 다시 읽거나 쓰는 코드를 찾습니다.

## 서버에서는 지금 돌고 있는 커널을 확인합니다

배포판 보안 공지에서 서버에 설치한 배포판 버전과 커널 패키지 이름을 찾습니다. 같은 배포판에서도 커널 종류마다 수정 버전이 다릅니다.

커널 패키지를 업데이트하고 재부팅합니다. 새 커널을 설치하고도 이전 커널로 부팅할 수 있습니다. 재부팅한 뒤에는 `uname -r`로 지금 실행 중인 커널을 확인하고, 보안 공지에서 찾은 수정 버전과 대조합니다.

데비안 12에서는 `uname -r`에 `6.1.0-18-amd64`가 나와도 공지에는 `6.1.76-1`로 적혀 있습니다. 이럴 때는 `uname -v`로 패키지 버전을 확인해 공지의 수정 버전과 비교합니다.

Ubuntu는 `CVE-2024-1086` 공지에 임시 조치도 적어 두었습니다. 일반 사용자가 user namespace를 만들지 못하게 제한하는 방법입니다. user namespace는 사용자 ID와 권한을 따로 관리하는 공간입니다. 일반 사용자도 이 안에서는 관리자 권한으로 일부 커널 기능을 쓸 수 있습니다. 이 공간을 만들지 못하게 하면 그만큼 일반 사용자가 접근할 수 있는 커널 기능이 줄어듭니다.

> [!WARNING]
> 관리자 권한 없이 도커를 실행하는 rootless 모드도 user namespace를 씁니다. 운영 서버에 적용하기 전에 시험 서버에서 먼저 생성을 제한하고 컨테이너가 정상적으로 뜨는지 확인합니다.
