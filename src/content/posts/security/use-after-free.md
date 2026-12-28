---
title: "반납한 메모리를 다시 쓰면 생기는 일"
description: "C 프로그램에서 dog의 첫 글자가 엉뚱하게 바뀔 수 있는 이유를 알면 커널의 use-after-free가 왜 위험한지도 보입니다."
category: security
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "메모리를 반납하고도 예전에 쓰던 포인터로 그 자리를 다시 읽거나 쓰는 버그를 use-after-free라고 합니다."
  - "같은 자리를 다시 할당받으면 AddressSanitizer도 옛 포인터로 그 자리를 읽거나 쓰는 오류를 놓칠 수 있습니다."
  - "커널에서는 권한 상승으로 이어질 수 있으니 업데이트와 재부팅 후 실행 중인 커널에 수정 사항이 반영됐는지 확인합니다."
tags: [use-after-free, 메모리, AddressSanitizer, 리눅스 커널, 권한 상승, CVE-2024-1086]
needs: []
next: [ebpf, ai-attack-cost, user-namespaces, memory-war]
sources:
  - { t: "C11 표준 초안 N1570 6.2.4절과 7.22.3절", u: "https://www.open-std.org/jtc1/sc22/wg14/www/docs/n1570.pdf#page=56" }
  - { t: "AddressSanitizer가 반납한 메모리를 검사하는 방법", u: "https://github.com/google/sanitizers/wiki/AddressSanitizerAlgorithm" }
  - { t: "Clang 23.1.0의 AddressSanitizer 사용법과 오류 보고서", u: "https://releases.llvm.org/23.1.0/tools/clang/docs/AddressSanitizer.html" }
  - { t: "리눅스 커널 6.12가 struct cred를 할당하고 반납하는 코드", u: "https://github.com/torvalds/linux/blob/v6.12/kernel/cred.c" }
  - { t: "데비안의 CVE-2024-1086 수정 버전", u: "https://security-tracker.debian.org/tracker/CVE-2024-1086" }
---

리눅스 커널 보안 공지를 읽다 보면 **use-after-free**라는 말이 자주 나옵니다. 프로그램이 메모리를 다 썼다고 반납한 뒤에도 예전에 적어 둔 주소로 그 자리를 읽거나 썼다는 뜻입니다. 그사이 다른 자료가 그 자리에 들어왔다면 어떻게 될까요?

## dog를 넣었는데 log가 나올 수 있습니다

메모리에 `cat`을 적었다가 그 자리를 반납합니다. 다시 메모리를 받아 `dog`를 적습니다. 그런 다음 `cat`이 있던 주소로 첫 글자를 고쳐 보겠습니다.

내 리눅스 PC에 C 컴파일러인 Clang과 메모리 검사 도구인 AddressSanitizer(ASan)를 준비합니다. 오류가 난 줄 번호를 보려면 셸에서 `llvm-symbolizer`도 실행할 수 있어야 합니다. 내 PC의 Bash에서 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work"
```

이 폴더에 아래 코드를 `demo.c`로 저장합니다.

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

> [!WARNING]
> C에서 반납한 자리를 `old`에 적어 둔 주소로 읽거나 쓰면 **정의되지 않은 동작**이 됩니다. 어떤 결과도 보장하지 않는다는 뜻입니다. 아래처럼 `log`가 나올 수도 있고 프로그램이 중간에 멈출 수도 있습니다.

내 PC의 작업 폴더에서 컴파일하고 실행합니다. 같은 주소를 다시 받아 첫 글자가 바뀐 경우를 가정했습니다. 아래 예시에서는 같은 주소를 같은 글자로 표시합니다. 출력 형식은 위 코드의 `printf`를 따랐습니다.

```console
$ clang -O0 -g demo.c -o demo && ./demo
p: A cat
q: A dog
old[0]: d
q: log
```

첫 두 줄에서 `p`와 `q` 옆에 모두 `A`가 보입니다. 코드에서 손댄 곳은 `old[0]`인데 왜 `q`로 읽은 글자가 바뀌었을까요?

## 주소를 두 군데 적어도 cat은 하나입니다

`malloc(4)`는 메모리 4바이트를 빌리는 데 성공하면 첫 칸의 주소를 돌려줍니다. 이 주소를 담는 변수를 포인터라고 합니다. 여기서는 `p`가 포인터입니다.

`strcpy(p, "cat")`은 그 자리로 `cat`을 복사합니다. 세 글자에 문자열 끝을 표시하는 `\0`까지 더하면 네 칸이 필요합니다.

`char *old = p;`로 복사한 건 주소뿐입니다. `p`와 `old`는 같은 네 칸을 가리킵니다. `free(p)`로 그 네 칸을 반납하면 `old`로도 그 자리를 읽거나 써서는 안 됩니다. 다음번에 같은 주소를 다시 받아도 옛 포인터가 유효해지지는 않습니다.

```bits
title: 같은 주소를 다시 받아 dog가 log로 바뀐 예
desc: 한 칸은 1바이트입니다. 마지막 줄은 가능한 결과 중 하나입니다.
rows:
  - label: p가 가리키는 자리에 cat을 쓴 직후
    cells: [c, a, t, '\0']
    groups:
      - { n: 3, t: p로 쓴 세 글자, tone: blue }
      - { n: 1, t: 끝 }
  - label: 반납한 자리를 q가 받아 dog를 쓴 직후
    cells: [d, o, g, '\0']
    groups:
      - { n: 1, t: "q[0]", tone: orange }
      - { n: 3, t: 나머지 세 칸, tone: green }
  - label: "old[0]에 l을 쓴 뒤 q로 읽은 값"
    cells: [l, o, g, '\0']
    groups:
      - { n: 1, t: 덮어씀, tone: red }
      - { n: 3, t: 그대로, tone: green }
```

이 예에서는 `old[0]`을 읽을 때 이미 그 칸에 `dog`의 첫 글자 `d`가 들어 있습니다. `old[0]`에 쓴 `l`이 `q[0]`에서도 보이는 이유입니다.

## 다른 주소를 받으면 괜찮을까

`q`가 다른 주소를 받아도 `old[0]`을 읽는 순간 이미 반납한 메모리에 접근합니다. 이번에는 컴파일할 때 `-fsanitize=address`를 붙여 ASan으로 검사합니다. `-g`는 코드의 줄 번호를 찾는 데 필요한 정보를 넣습니다.

내 PC의 같은 작업 폴더에서 실행합니다. 이번에는 `q`가 다른 주소 `B`를 받습니다. 프로그램이 주소 `A`에서 첫 글자를 읽으려 할 때 ASan이 오류를 잡습니다. 아래 예시는 [LLVM 시험 코드](https://github.com/llvm/llvm-project/blob/llvmorg-23.1.0/compiler-rt/test/asan/TestCases/use-after-free.cpp#L8-L23)의 보고서 형식을 따랐습니다. 줄 번호는 `demo.c`에 맞췄습니다.

```console
$ clang -O0 -g -fsanitize=address demo.c -o check && ./check
p: A cat
q: B dog
...
...ERROR: AddressSanitizer: heap-use-after-free on address A ...
READ of size 1 at A thread T0
    #0 ... in main .../demo.c:19...
...
freed by thread T0 here:
...
    ... in main .../demo.c:12...
...
previously allocated by thread T0 here:
...
    ... in main .../demo.c:7...
...
```

`heap-use-after-free`의 `heap`은 `malloc`으로 빌려 쓰는 메모리 영역입니다.

오류 메시지에 나온 줄 번호를 아래에서 위로 읽어 보세요. 7번째 줄에서 빌린 메모리를 12번째 줄에서 반납했습니다. 그런데 19번째 줄에서 그 주소로 1바이트를 읽으려 했습니다. `READ of size 1`이 그 말입니다. ASan은 기본 설정에서 첫 오류를 보고하고 프로그램을 끝냅니다. 그래서 `l`을 쓰는 줄까지 가지 못합니다.

ASan은 어느 주소에 접근해도 되는지 별도 메모리(shadow memory)에 기록합니다. `free(p)`를 호출하면 그 네 칸을 접근 금지로 표시하고 잠시 따로 둡니다. 바로 빌려주지 않으면 그만큼 잘못된 접근을 잡을 시간이 늘어납니다.

그 자리를 `q`에 다시 빌려주면 네 칸 모두 접근 금지 표시가 사라집니다. ASan은 그 주소에 접근한 포인터가 `q`인지 `old`인지 구별하지 못합니다. 그래서 첫 예처럼 같은 자리를 다시 쓰면 오류를 놓칠 수 있습니다.

## 언제 반납해야 할까

`cat`의 첫 글자만 나중에 필요하다면 반납하기 전에 글자 하나를 복사해 두면 됩니다. `char first = p[0];`이라고 쓰면 그 자리에 나중에 무슨 글자를 쓰든 `first`에는 `c`가 남습니다.

원래 문자열을 고쳐야 한다면 `old`까지 다 쓴 뒤에 반납합니다. `free(p)`를 `free(q)` 바로 앞으로 옮깁니다. 두 번째 `malloc`이 실패할 때도 `free(p)`를 부르고 끝냅니다.

내 PC의 작업 폴더에서 `demo.c`를 열고 아래처럼 고쳐 새 파일 `fixed.c`로 저장합니다. `-`가 붙은 줄은 빼고 `+`가 붙은 줄은 기호를 떼고 넣습니다.

```diff
@@ -11,5 +11,7 @@
     char *old = p;
-    free(p);

     char *q = malloc(4);
-    if (!q) return 1;
+    if (!q) {
+        free(p);
+        return 1;
+    }
@@ -21,2 +23,3 @@
     printf("q: %s\n", q);
+    free(p);
     free(q);
```

내 PC의 같은 폴더에서 ASan으로 다시 검사하고 종료 코드를 확인합니다. 두 번 다 메모리를 빌렸을 때의 예시입니다. 출력은 수정한 코드의 `printf` 형식과 C 표준의 `main` 종료 규칙을 따랐습니다.

```console
$ clang -O0 -g -fsanitize=address fixed.c -o fixed && ./fixed
p: A cat
q: B dog
old[0]: c
q: dog
$ echo $?
0
```

이번에는 `cat`이 있는 네 칸을 반납하기 전에 `dog`를 넣을 자리를 빌립니다. 두 공간이 겹치지 않으니 `old[0]`에서 `c`를 읽고 그 칸에 `l`을 써도 `dog`는 그대로입니다. 이 예에서는 ASan 오류 없이 프로그램이 종료 코드 `0`으로 끝납니다.

## 커널은 패킷을 버리고도 처리를 계속했습니다

리눅스 커널에서도 반납한 메모리에 다시 접근하는 버그가 나왔습니다. 네트워크로 오가는 데이터 덩어리를 패킷이라고 합니다. 리눅스 커널의 `nf_tables`는 방화벽 규칙에 따라 패킷을 통과시킬지 버릴지 판단합니다.

방화벽이 패킷을 버리고 그 메모리를 반납했다면 검사를 요청한 쪽도 처리를 멈춰야 합니다.

```seq
title: CVE-2024-1086에서 엇갈린 처리 결과
actors: [패킷 처리 코드, 방화벽, 메모리 관리자]
msgs:
  - { from: 패킷 처리 코드, to: 방화벽, t: 패킷 검사 요청 }
  - { note: 특정 규칙에 따라 패킷을 버림, at: 방화벽 }
  - { from: 방화벽, to: 메모리 관리자, t: 패킷 메모리 반납, tone: orange }
  - { from: 방화벽, to: 패킷 처리 코드, t: 계속 처리, tone: red }
  - { note: 반납한 패킷에 다시 접근, at: 패킷 처리 코드, tone: red }
```

그런데 특정 규칙에서는 패킷을 버릴 때 돌려주는 오류 값이 처리를 계속하라는 값과 같았습니다. 이 버그가 `CVE-2024-1086`입니다. 리눅스 커널 개발자들은 2024년 1월에 [이런 규칙을 거부하도록 고쳤습니다](https://github.com/torvalds/linux/commit/f342de4e2f33e0e39165d8639387aa6c19dff660).

## 커널에서는 권한까지 바뀔 수 있습니다

취약한 서버에서 프로그램을 실행하고 해당 방화벽 규칙을 설정할 수 있는 사용자는 더 높은 권한을 얻을 수 있었습니다. 이를 권한 상승이라고 합니다. 미국 사이버보안·인프라보안국(CISA)의 [실제 악용 취약점 목록](https://raw.githubusercontent.com/cisagov/kev-data/2907ab2297f5f3350e92cc0e1359bcc703371a57/known_exploited_vulnerabilities.json#:~:text=CVE-2024-1086)에 따르면 이 취약점은 랜섬웨어 공격에 쓰였습니다.

앞의 패킷 버그와는 별개로, 커널이 권한 정보를 잘못 바꾼다고 가정해 보겠습니다. 커널은 프로세스가 어느 사용자로 실행되는지, 어떤 권한이 있는지를 `struct cred`에 모아 둡니다. 이렇게 여러 값을 한데 묶은 자료를 구조체라고 합니다.

커널에는 구조체를 빠르게 빌려주고 돌려받는 slab 캐시가 있습니다. 리눅스 커널의 `kernel/cred.c`를 보면 `struct cred`를 할당하고 반납할 때 `cred_jar`라는 캐시를 씁니다.

캐시를 따로 둬도 반납한 자리에 다른 프로세스의 `struct cred`가 들어올 수 있습니다. 이때 커널이 옛 포인터로 값을 쓰면 엉뚱한 프로세스의 권한이 바뀔 수 있습니다. 앞에서 `old`로 쓴 한 글자가 `q`에서 보인 것과 같습니다.

[KASAN](https://github.com/torvalds/linux/blob/v6.12/Documentation/dev-tools/kasan.rst)은 커널용 AddressSanitizer입니다. 커널 개발자는 테스트할 때 이 도구를 켜서 반납한 메모리를 다시 읽거나 쓰는 코드를 찾습니다.

## 서버에서는 지금 돌고 있는 커널을 확인합니다

배포판 보안 공지에서 서버에 설치한 배포판 버전과 커널 패키지 이름을 찾습니다. 같은 배포판에서도 커널 종류마다 수정 버전이 다릅니다.

데비안 12(bookworm)의 기본 커널을 예로 들겠습니다. 이 취약점을 고친 `linux` 패키지 버전은 `6.1.76-1`입니다. 서버에서 `uname -r`로 보는 커널 릴리스만으로는 패키지 버전을 알 수 없습니다.

데비안 12 서버를 업데이트하기 전에 어떤 커널이 실행 중인지 확인합니다. 아래는 [데비안 위키의 안내](https://wiki.debian.org/DebianKernelReportingBugs#Report_package_versions)와 [당시 패키지 기록](https://tracker.debian.org/news/1491120/accepted-linux-6169-1-source-into-stable-security/)을 바탕으로 작성한 출력 예시입니다.

```console
$ uname -r
6.1.0-17-amd64
$ uname -v
... Debian 6.1.69-1 ...
```

출력에 나온 `6.1.69-1`은 취약점을 고치기 전 버전입니다. 커널 업데이트를 적용한 뒤, 재부팅하기 전에 `apt list --installed 'linux-image-*'`로 버전이 `6.1.76-1` 이상인 커널 패키지가 설치됐는지 봅니다. 그런 패키지가 없으면 재부팅해도 수정되지 않습니다. 설치를 확인했으면 서버를 재부팅합니다. 같은 서버에서 두 명령을 다시 실행해 커널 버전을 확인합니다. 아래는 [당시 수정 버전](https://tracker.debian.org/news/1499745/accepted-linux-6176-1-source-into-proposed-updates/)으로 부팅했을 때의 출력 예시입니다. 출력 형식은 데비안 문서를 따랐습니다.

```console
$ uname -r
6.1.0-18-amd64
$ uname -v
... Debian 6.1.76-1 ...
```

`uname -v`의 `Debian` 뒤에 `6.1.76-1`이 보입니다. 데비안 12의 기본 커널이라면 이 버전부터 수정 사항이 들어 있습니다. 새 커널을 설치했는데도 이전 버전이 보이면 어떤 커널로 부팅했는지 확인합니다.

[Ubuntu 보안 공지](https://ubuntu.com/security/CVE-2024-1086)에는 임시 조치도 있습니다. 일반 사용자가 user namespace를 만들 필요가 없다면 생성을 제한하는 방법입니다. user namespace는 사용자 ID와 권한을 따로 관리하는 공간입니다. 일반 사용자도 이 안에서는 관리자 권한으로 일부 커널 기능을 쓸 수 있습니다.

> [!WARNING]
> 관리자 권한 없이 도커를 실행하는 rootless 모드도 user namespace를 씁니다. 운영 서버에 적용하기 전에 시험 서버에서 먼저 생성을 제한하고 컨테이너가 정상적으로 뜨는지 확인합니다.
