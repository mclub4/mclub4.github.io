---
title: "버전은 그대로인데 보안 패치가 됐을까"
description: "Ubuntu에서 glibc 2.43에 뜬 보안 경고 두 건을 비교해 어느 쪽에 업데이트가 필요한지 확인합니다."
category: security
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "배포판이 보안 패치를 이전 버전에 옮겨 넣으면 프로그램 버전은 그대로일 수 있습니다."
  - "배포판 공식 패키지라면 해당 취약점 공지에서 같은 배포판 버전과 패키지 이름을 찾고, 설치한 전체 버전이 수정 버전 이상인지 비교합니다."
  - "라이브러리를 업데이트해도 실행 중인 프로그램은 이전 파일을 계속 쓸 수 있습니다."
tags: [백포트, 보안 패치, CVE, Ubuntu, dpkg, RPM]
needs: [package-owner]
next: [ai-attack-cost, xz-backdoor, vuln-triage]
sources:
  - { t: "Red Hat이 이전 버전에 보안 패치를 적용하는 방법", u: "https://access.redhat.com/security/updates/backporting" }
  - { t: "Ubuntu 보안 공지 USN-9065-1, 11월의 glibc 수정 버전", u: "https://ubuntu.com/security/notices/USN-9065-1" }
  - { t: "Ubuntu 보안 공지 USN-9730-1, 12월의 glibc 수정 버전", u: "https://ubuntu.com/security/notices/USN-9730-1" }
  - { t: "Ubuntu 매뉴얼, Debian 패키지 버전 비교 규칙", u: "https://manpages.ubuntu.com/manpages/resolute/man7/deb-version.7.html" }
  - { t: "RPM 매뉴얼, 버전과 릴리스 비교 규칙", u: "https://rpm.org/docs/6.1.x/man/rpm-version.7" }
---

11월에 보안 업데이트를 마친 서버를 12월에 다시 점검합니다. 점검 도구에 `glibc 2.43` 관련 보안 경고가 두 건 뜹니다. 그중 하나는 Ubuntu가 지난달에 고쳤다고 공지한 문제입니다. 화면에 뜬 버전은 업데이트 전과 똑같습니다.

## 패키지 버전은 2.43에서 끝나지 않습니다

여러 프로그램이 불러다 쓰는 코드 모음을 라이브러리라고 합니다. glibc는 GNU C 라이브러리의 줄임말입니다. Ubuntu는 glibc 소스 코드로 [`libc6` 패키지](https://packages.ubuntu.com/resolute/libc6)를 만듭니다.

11월 23일에 만든 [Ubuntu 26.04 LTS 이미지](https://hub.docker.com/_/ubuntu/tags)로 당시 상황을 살펴봅니다. 인터넷에 연결된 리눅스 PC에서 Docker로 실습용 컨테이너를 엽니다.

```bash
docker run --rm -it ubuntu:resolute-20261123 bash
```

컨테이너 안에서 `dpkg-query`로 같은 패키지를 두 번 조회합니다. `-f` 뒤에 보고 싶은 항목을 적습니다. 아래 예시의 버전은 [이 이미지의 패키지 목록](https://partner-images.canonical.com/oci/resolute/20261123/ubuntu-resolute-oci-amd64-root.manifest)에서 가져왔습니다. 출력 형식은 [dpkg-query 매뉴얼](https://manpages.ubuntu.com/manpages/resolute/man1/dpkg-query.1.html)을 따릅니다.

```console
$ dpkg-query -W -f='${source:Package} ${source:Upstream-Version}\n' libc6
glibc 2.43
$ dpkg-query -W -f='${Package} ${Version}\n' libc6
libc6 2.43-2ubuntu2.7
```

첫 번째 결과의 `2.43`은 glibc 개발팀이 붙인 버전입니다. 배포판에 원본 코드를 제공하는 프로젝트를 상류(upstream)라고 합니다.

두 번째 결과에는 `2.43` 뒤에 **`2ubuntu2.7`**이 더 붙습니다. Debian과 Ubuntu에서는 이 부분을 리비전(revision)이라고 합니다. 배포판은 같은 상류 버전으로 만든 패키지를 고쳐서 다시 내놓을 때 리비전을 바꿉니다.

## 새 버전에서 고친 부분만 가져옵니다

라이브러리를 새 버전으로 바꾸면 보안 패치와 함께 새 기능도 들어올 수 있습니다. 그동안 잘 돌아가던 프로그램이 새 라이브러리에서도 똑같이 동작할지 확인해야 합니다.

그래서 배포판 개발팀은 상류에서 보안 문제를 고친 부분만 골라 기존 버전에 맞게 옮겨 넣기도 합니다. 이 작업을 **백포트(backport)**라고 합니다. 이때 리비전은 바뀌어도 상류 버전은 그대로입니다. [Ubuntu 보안팀](https://wiki.ubuntu.com/SecurityTeam/FAQ)은 상류 버전만 보고 점검하면 이미 고친 문제에도 경고가 뜰 수 있다고 설명합니다.

## glibc 2.43에 뜬 보안 경고 두 건을 비교합니다

점검 결과에서 `CVE-`로 시작하는 번호를 찾습니다. 공개된 보안 문제를 하나씩 구별하는 번호입니다. 이 번호로 [Ubuntu 보안 공지](https://ubuntu.com/security/notices)를 검색합니다. 한 공지에 실린 취약점 중 일부만 내 Ubuntu 버전에 해당할 수도 있습니다.

공지에서 CVE 번호를 누르면 Ubuntu 버전별로 처리 상태가 나옵니다. `26.04 LTS` 행을 봅니다. `Fixed in` 뒤에 취약점을 고친 버전이 나옵니다. 공지의 패키지 목록으로 돌아와 그 버전이 `libc6`에 해당하는지도 확인합니다.

| 취약점 번호 | Ubuntu 26.04 LTS 공식 `libc6` 수정 버전 | `2.43-2ubuntu2.7`을 설치했다면 |
| --- | --- | --- |
| [CVE-2026-84243](https://ubuntu.com/security/CVE-2026-84243) | `2.43-2ubuntu2.7` | 수정 버전과 같음 |
| [CVE-2026-121758](https://ubuntu.com/security/CVE-2026-121758) | `2.43-2ubuntu2.8` | 수정 버전보다 낮음 |

첫 번째는 번역 문구를 읽는 코드에서, 두 번째는 문자 인코딩을 바꾸는 코드에서 발견한 문제입니다. **같은 패키지에 뜬 경고라도 하나씩 판단해야 합니다.**

조회한 버전이 표의 예와 다르면 비교 결과도 달라질 수 있습니다. 같은 컨테이너에서 설치한 버전을 `installed`에 담습니다. `ge`는 왼쪽이 오른쪽보다 크거나 같다는 뜻입니다. 아래는 `echo $?`로 종료 코드를 확인하는 예입니다. 각 코드의 뜻은 [dpkg 매뉴얼](https://manpages.ubuntu.com/manpages/resolute/man1/dpkg.1.html)에 나옵니다.

```console
$ installed=$(dpkg-query -W -f='${Version}' libc6)
$ dpkg --compare-versions "$installed" ge 2.43-2ubuntu2.7; echo $?
0
$ dpkg --compare-versions "$installed" ge 2.43-2ubuntu2.8; echo $?
1
```

조건을 만족하면 0, 만족하지 않으면 1입니다. 첫 번째 문제는 이미 고쳤고 두 번째 문제만 패치가 필요합니다.

## 배포판이 다르면 기준도 달라집니다

[같은 12월 공지](https://ubuntu.com/security/notices/USN-9730-1)를 보면 Ubuntu 24.04 LTS의 수정 버전은 `2.39-0ubuntu8.13`입니다. 이 서버에 26.04의 기준을 적용하면 패치를 마쳐도 경고가 남습니다. 상류 버전 `2.39`가 `2.43`보다 낮기 때문입니다.

RHEL에서 패키지를 점검한다면 [Red Hat 보안 공지](https://access.redhat.com/security/security-updates/)를 찾습니다. [Red Hat도 최신 판의 보안 패치를 옛 판 패키지에 옮겨 넣습니다](https://access.redhat.com/security/updates/backporting). RHEL의 패키지 형식인 RPM에서는 `버전-릴리스` 순으로 적습니다. 버전이 같을 때 릴리스(Release)를 비교합니다. [RPM 매뉴얼의 예](https://rpm.org/docs/6.1.x/man/rpm-version.7)에서 `1.0-5`는 `1.0-1`보다 새 패키지지만 `1.0.1`보다는 오래됐습니다.

Ubuntu와 RHEL 모두 버전 맨 앞에 숫자와 콜론이 붙을 수 있습니다. 이 숫자(epoch)는 버전 번호를 매기는 방식이 바뀌어도 순서를 정할 수 있게 해 줍니다. 패키지 관리자가 가장 먼저 비교하는 값이라 잘라 내면 순서가 뒤집힐 수 있습니다.

> [!WARNING]
> 직접 빌드한 프로그램에 Ubuntu 패키지의 수정 기준을 적용할 수는 없습니다. 먼저 [점검 대상 파일이 어느 패키지에 속하는지](/posts/package-owner/) 확인합니다.

## 업데이트한 뒤에도 2.43입니다

두 번째 비교에서 1이 나왔다면 `libc6`를 업데이트합니다. 앞서 열어 둔 Ubuntu 26.04 LTS 컨테이너의 root 셸에서 [apt-get](https://manpages.ubuntu.com/manpages/resolute/man8/apt-get.8.html)을 실행합니다. 바뀔 패키지 목록을 확인하고 진행합니다.

```bash
apt-get update && apt-get install libc6
```

저장소에 더 새 버전이 있으면 리비전이 달라질 수 있습니다. 같은 컨테이너에서 설치한 버전을 다시 읽고 두 번째 기준과 비교합니다. 아래는 12월 공지의 수정 버전을 설치한 경우입니다. 출력은 앞의 dpkg-query와 dpkg 매뉴얼을 따른 예입니다.

```console
$ dpkg-query -W -f='${source:Package} ${source:Upstream-Version}\n' libc6
glibc 2.43
$ dpkg-query -W -f='${Package} ${Version}\n' libc6
libc6 2.43-2ubuntu2.8
$ installed=$(dpkg-query -W -f='${Version}' libc6)
$ dpkg --compare-versions "$installed" ge 2.43-2ubuntu2.8; echo $?
0
```

이번에는 비교 결과가 0입니다. 첫 줄에는 여전히 `glibc 2.43`이 표시됩니다. 이 줄만 봐서는 업데이트 여부를 알 수 없습니다.

## 실행 중인 셸은 어느 파일을 쓸까

처음에 열어 둔 Bash는 시작할 때 이미 glibc를 메모리에 불러왔습니다. 디스크에서 라이브러리 파일을 교체해도 [기존 프로세스가 이전 파일을 계속 쓸 수 있습니다](https://ubuntu.com/os/docs/latest/how-to/software/updates/automatic-updates/).

```compare
title: Ubuntu 26.04 LTS에서 libc6 파일을 교체한 직후
panels:
  - t: 계속 켜 둔 Bash
    tone: orange
    steps:
      - 시작 | 2.43-2ubuntu2.7을 불러옴
      - 파일 교체 | 메모리에는 이전 코드가 남음
  - t: 새로 실행한 mawk
    tone: green
    steps:
      - 파일 교체 | 디스크에 2.43-2ubuntu2.8 설치
      - 시작 | 교체한 파일을 불러옴
```

Bash와 `mawk`는 둘 다 glibc의 `libc.so.6`을 불러옵니다. 파일을 교체해도 이름은 그대로입니다.

리눅스의 [`maps` 파일](https://man7.org/linux/man-pages/man5/proc_pid_maps.5.html)에는 프로세스가 메모리에 불러온 파일 목록이 나옵니다. 여섯째 칸(`$6`)에서 경로가 `libc.so.6`으로 끝나는 줄을 찾습니다. 넷째 칸은 장치 번호, 다섯째 칸은 그 장치에서 파일을 구별하는 [아이노드 번호](https://man7.org/linux/man-pages/man7/inode.7.html)입니다. 두 번호가 모두 같으면 같은 파일입니다.

파일 목록은 이 이미지에 이미 설치된 [`mawk`](https://packages.ubuntu.com/resolute/mawk)로 읽습니다. 실습용 컨테이너의 같은 Bash에서 비교할 코드를 변수에 담습니다. `export`를 붙여서 다음에 실행할 Bash에서도 이 변수를 쓰게 합니다.

```bash
export libc_check='
$6 ~ /libc[.]so[.]6$/ { id[FILENAME] = $4 ":" $5 }
END {
    shell = id[ARGV[1]]
    tool = id[ARGV[2]]
    if (shell == "" || tool == "") print "확인 불가"
    else if (shell == tool) print "같은 파일"
    else print "다른 파일"
}'
```

`$$`는 현재 Bash의 프로세스 번호입니다. [`/proc/self`](https://man7.org/linux/man-pages/man5/proc_self.5.html)는 파일을 읽는 프로그램 자신을 가리킵니다. 같은 컨테이너에서 Bash와 `mawk`의 목록을 차례로 읽습니다. 아래는 번호가 다를 때 위 코드가 출력할 문구로, [mawk 매뉴얼](https://manpages.ubuntu.com/manpages/resolute/man1/mawk.1.html)을 따른 예입니다.

```console
$ mawk "$libc_check" /proc/$$/maps /proc/self/maps
다른 파일
```

어느 한쪽에서라도 파일을 찾지 못하면 `확인 불가`가 나옵니다. `다른 파일`이 나왔다면 실습용 컨테이너 안에서 [`exec bash`](https://manpages.ubuntu.com/manpages/resolute/man1/exec.1posix.html)로 현재 셸을 새 Bash로 바꿉니다. 새 셸에서 같은 명령으로 확인합니다. 아래는 두 프로그램이 교체한 파일을 함께 쓸 때 위 코드가 출력하는 예입니다.

```console
$ exec bash
$ mawk "$libc_check" /proc/$$/maps /proc/self/maps
같은 파일
```

이제 Bash도 업데이트 뒤에 시작한 `mawk`와 같은 파일을 씁니다. 컨테이너에서 `exit`를 입력하면 실습 중 바꾼 파일도 컨테이너와 함께 사라집니다.

실제 서버에서는 셸 하나가 아니라 옛 `libc.so.6`을 쥐고 있는 서비스를 모두 찾아야 합니다. Ubuntu 서버에서 [`sudo needrestart -r l`](https://manpages.ubuntu.com/manpages/resolute/man1/needrestart.1.html)을 실행하면 다시 시작할 서비스 목록만 보여 주고 아무것도 재시작하지 않습니다. glibc처럼 거의 모든 프로세스가 쓰는 라이브러리라면 서비스를 하나씩 다시 시작하기보다 재부팅을 계획합니다.
