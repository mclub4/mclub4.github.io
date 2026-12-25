---
title: "80번 포트를 열려면 꼭 root여야 할까"
description: "일반 계정으로 80번 포트를 열 수 있는 조건과 웹 서버가 실제로 받은 권한을 확인합니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "일반 계정으로도 80번 포트를 열 수 있습니다."
  - "웹 서버가 쓰는 네트워크 네임스페이스에서 ip_unprivileged_port_start가 80 이하면 포트 권한이 필요 없습니다."
  - "커널 기본값인 1024처럼 기준값이 80보다 크면 bind()를 호출하는 스레드에 CAP_NET_BIND_SERVICE가 필요합니다."
tags: [capabilities, setcap, CAP_NET_BIND_SERVICE, systemd, Docker, 쿠버네티스]
needs: [permissions, root-cant-delete]
next: [namespaces, psa-multitenant]
sources:
  - { t: "리눅스 커널, ip_unprivileged_port_start", u: "https://docs.kernel.org/networking/ip-sysctl.html" }
  - { t: "Linux 매뉴얼, capabilities(7)", u: "https://man7.org/linux/man-pages/man7/capabilities.7.html" }
  - { t: "리눅스 커널, no_new_privs", u: "https://docs.kernel.org/userspace-api/no_new_privs.html" }
  - { t: "쿠버네티스, 컨테이너의 보안 설정", u: "https://kubernetes.io/docs/tasks/configure-pod-container/security-context/" }
  - { t: "쿠버네티스, 파드의 sysctl 설정", u: "https://kubernetes.io/docs/tasks/administer-cluster/sysctl-cluster/" }
---

일반 계정으로 웹 서버를 띄우면 8080번 포트에서는 잘 돌아갑니다. 포트 번호만 80으로 바꾸면 권한이 없다는 오류가 납니다. 포트 하나 때문에 웹 서버를 통째로 root로 띄워야 할까요?

## 몇 번부터 권한 없이 열 수 있을까

웹 서버를 띄울 리눅스 서버에서 다음 값을 읽어 봅니다. 컨테이너를 쓴다면 그 안에서 실행합니다.

```console
$ cat /proc/sys/net/ipv4/ip_unprivileged_port_start
1024
```

1024는 특별한 권한 없이 열 수 있는 첫 포트 번호입니다. 커널 기본값이기도 합니다. 8080은 이보다 크고 80은 작습니다.

웹 서버는 `bind()`를 호출해 요청을 받을 주소와 포트 번호를 커널에 알립니다. 기준값이 1024라면 1~1023번을 열 때 권한을 검사합니다. 이때 웹 서버에 필요한 권한이 **`CAP_NET_BIND_SERVICE`**입니다.

리눅스는 root가 할 수 있는 일을 수십 개의 권한으로 나눠 뒀습니다. 이렇게 나눈 권한 하나를 capability라고 합니다. [파일의 삭제 보호를 푸는 권한](/posts/root-cant-delete/)과 포트를 여는 권한도 따로 있습니다.

일반 계정에도 포트를 여는 권한만 줄 수 있습니다. 이때 80번뿐 아니라 443번도 열 수 있습니다.

## 파일에 줄까, 서비스에 줄까

웹 서버를 systemd 서비스로만 쓴다면 그 서비스에만 권한을 줍니다. 셸에서 직접 실행할 때도 필요하다면 실행 파일에 붙일 수 있습니다.

```compare
title: 같은 웹 서버를 두 가지 방법으로 실행하면
panels:
  - t: 파일에 설정
    tone: blue
    steps:
      - 셸에서 직접 실행 | 포트 권한 있음
      - 서비스로 실행 | 포트 권한 있음
  - t: 서비스에만 설정
    tone: green
    steps:
      - 셸에서 직접 실행 | 포트 권한 없음
      - 서비스로 실행 | 포트 권한 있음
foot: 일반 계정의 셸에 포트 권한이 없다고 가정한 비교입니다.
```

다음은 일반 계정 `app`으로 웹 서버를 띄우는 서비스 설정의 일부입니다. [systemd 229](https://man7.org/linux/man-pages/man5/systemd.exec.5.html)부터 쓸 수 있고 리눅스 커널은 4.3 이상이어야 합니다.

```ini
[Service]
User=app
AmbientCapabilities=CAP_NET_BIND_SERVICE
```

`User`는 실행할 계정입니다. `AmbientCapabilities`는 systemd가 프로그램을 실행할 때 넘겨줄 권한입니다. 웹 서버가 다른 일반 프로그램을 실행하면 그 프로그램도 이 권한을 물려받을 수 있습니다.

웹 서버 실행 파일에 권한을 붙이면 다른 계정도 그 파일을 실행할 때 권한을 얻을 수 있습니다. 그래서 [실행 권한](/posts/permissions/)이 누구에게 있는지 먼저 봅니다. 파이썬 실행 파일에 붙이면 다른 파이썬 스크립트까지 포트를 열 수 있습니다.

## 실행 파일에 권한을 붙였다가 뺍니다

기준값이 1024이고 80번이 비어 있는 테스트 서버를 씁니다. C 컴파일러와 libcap 도구가 필요합니다. 폴더를 `nosuid`로 마운트하면 그 안의 실행 파일에 붙인 권한이 적용되지 않습니다. `/tmp`는 그렇게 마운트한 서버가 많아서 홈 폴더 아래에 작업 폴더를 만듭니다.

테스트 서버에 일반 계정으로 로그인합니다. 웹 서버가 포트를 여는 부분만 만들어 봅니다. 작업 폴더의 마운트 옵션에 `nosuid`가 있으면 스크립트가 멈춥니다.

```bash
work=$(mktemp -d "$HOME/port.XXXXXXXX") && cd "$work" && (
set -e
if findmnt -no OPTIONS -T . | grep -qw nosuid; then
    echo "nosuid로 마운트된 폴더입니다: $work" >&2
    exit 1
fi
cat > web.c <<'EOF'
#include <arpa/inet.h>
#include <errno.h>
#include <stdio.h>
#include <string.h>

int main(int argc, char **argv) {
    char line[256];
    FILE *f = fopen("/proc/self/status", "r");
    if (!f) return 1;
    while (fgets(line, sizeof line, f))
        if (!strncmp(line, "CapEff:", 7)) fputs(line, stdout);
    fclose(f);
    fflush(stdout);
    if (argc == 2 && !strcmp(argv[1], "--caps")) return 0;

    int fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) { perror("socket"); return 1; }
    struct sockaddr_in addr = {
        .sin_family = AF_INET, .sin_port = htons(80),
        .sin_addr.s_addr = htonl(INADDR_LOOPBACK)
    };
    int rc = bind(fd, (struct sockaddr *)&addr, sizeof addr);
    if (rc < 0) {
        if (errno == EACCES) puts("bind: EACCES");
        else perror("bind");
        return 1;
    }
    printf("bind: %d\n", rc);
    return 0;
}
EOF
cc -o web web.c
)
```

테스트 서버의 같은 폴더에서 파일과 프로그램의 권한을 차례로 봅니다. `--caps`를 붙이면 권한만 찍고 끝납니다.

```console
$ getcap -v ./web
./web
$ ./web --caps
CapEff:	0000000000000000
```

파일 이름만 나오면 붙어 있는 권한이 없습니다. `CapEff`는 지금 쓸 수 있는 권한을 16진수로 표시합니다. 권한마다 한 비트씩 차지합니다. 여기서는 전부 0입니다.

두 값이 위와 같으면 테스트 서버의 같은 폴더에서 `./web`을 실행합니다. 프로그램은 서버 안에서만 쓰는 주소에 80번 포트를 열고 바로 끝납니다. 아래 출력은 `web.c`가 찍는 문자열 그대로입니다.

```console
$ ./web
CapEff:	0000000000000000
bind: EACCES
```

권한이 없어 `bind: EACCES`가 나올 때만 테스트 서버의 같은 폴더에서 다시 시도합니다. 괄호 안의 명령이 끝나면 `trap`이 파일의 권한을 지우고 다시 확인합니다.

```bash
(
    sudo setcap cap_net_bind_service=ep ./web || exit 1
    trap 'sudo setcap -r ./web && getcap -v ./web' EXIT
    getcap -v ./web
    ./web
)
```

괄호 블록을 붙여 넣으면 아래처럼 네 줄이 나옵니다. 권한 표기는 [cap_to_text(3)](https://man7.org/linux/man-pages/man3/cap_to_text.3.html)의 예시(`cap_chown=ep`)와 같은 형식입니다.

```text
./web cap_net_bind_service=ep
CapEff:	0000000000000400
bind: 0
./web
```

권한을 붙인 뒤에는 `getcap`에서 `cap_net_bind_service=ep`를 확인합니다. `p`는 실행할 때 받을 권한을 지정하고 `e`는 받은 권한을 바로 쓸 수 있게 합니다. [setcap -r](https://man7.org/linux/man-pages/man8/setcap.8.html)로 지운 뒤에는 파일 이름만 나와야 합니다.

이번에는 파일을 바꾸지 않고 포트 권한만 켜 봅니다. 테스트 서버에서 일반 계정으로 `unshare`를 쓸 수 있다면 같은 폴더에서 실행합니다. 사용자와 네트워크를 분리한 뒤 `setpriv`로 권한을 넘깁니다. Ubuntu는 [24.04부터](https://discourse.ubuntu.com/t/ubuntu-24-04-lts-noble-numbat-release-notes/39890) AppArmor가 사용자 네임스페이스 안의 권한 사용을 기본으로 막으므로 결과가 다릅니다.

```console
$ unshare --map-current-user --net --keep-caps \
    setpriv --ambient-caps=-all,+net_bind_service ./web --caps
CapEff:	0000000000000400
$ capsh --decode=0000000000000400
0x0000000000000400=cap_net_bind_service
```

`capsh --decode`는 숫자를 권한 이름으로 풀어 줍니다. 표에서 포트 권한을 받기 전과 후의 `./web` 실행 결과를 비교합니다.

| 기준값 1024, 80번이 비어 있고 다른 제한이 없을 때 | `CapEff` | 80번 `bind()` 결과 |
| --- | --- | --- |
| 권한을 받기 전 | `0000000000000000` | 실패, 오류 번호 [`EACCES`](https://man7.org/linux/man-pages/man2/bind.2.html) |
| 포트 권한만 받은 뒤 | `0000000000000400` | 성공, 반환값 0 |

실습이 끝나면 같은 셸에서 `cd ~ && rm -r -- "$work"`로 작업 폴더를 지웁니다.

## 지금 웹 서버가 가진 권한은 어디서 볼까

파일에 권한을 붙여도 이미 떠 있는 웹 서버에는 적용되지 않습니다. 반대로 파일에 아무 표시가 없어도 systemd가 권한을 줬을 수 있습니다.

테스트 서버에서 현재 셸의 권한을 봅니다. `$$`는 셸의 프로세스 번호(PID)입니다. 출력의 PID는 예시로 바꿨습니다.

```console
$ pid=$$
$ getpcaps "$pid"
1234: =
$ grep -H '^CapEff:' /proc/"$pid"/task/*/status
/proc/1234/task/1234/status:CapEff:	0000000000000000
```

`getpcaps`의 등호 뒤가 비어 있고 `CapEff`도 0입니다. 웹 서버를 볼 때는 `pid`에 웹 서버의 PID를 넣습니다.

한 프로세스 안에서 따로 일을 하는 단위를 스레드라고 합니다. **권한은 스레드마다 다를 수 있습니다.** 대표 PID만 보면 `bind()`를 호출한 스레드를 놓칠 수 있습니다.

[스레드별 경로](https://man7.org/linux/man-pages/man5/proc_pid_task.5.html)는 `/proc/<pid>/task/<tid>/status`입니다. `tid`는 스레드 번호입니다. 포트를 연 뒤 권한을 내려놓으면 해당 비트가 0으로 바뀝니다. 그래도 이미 연 포트로는 계속 요청을 받을 수 있습니다.

## 컨테이너에서는 80번이 그냥 열리기도 합니다

리눅스 4.11부터 네트워크 네임스페이스마다 기준값을 따로 정할 수 있습니다. 네트워크 네임스페이스는 포트와 네트워크 설정을 서로 분리하는 단위입니다. 호스트와 컨테이너의 값도 다를 수 있습니다.

[Docker Engine 20.10부터](https://docs.docker.com/engine/release-notes/20.10/) 커널이 이 설정을 지원하면 도커는 새 네트워크 네임스페이스의 기본값으로 0을 씁니다. 컨테이너 안에서 첫 명령을 실행해 80 이하가 나오면 80번을 열 때 별도 권한이 필요 없습니다.

쿠버네티스에서는 웹 서버가 쓸 포트부터 정합니다.

| 기준값이 1024일 때 | 방법 |
| --- | --- |
| 웹 서버를 8080번으로 띄울 수 있습니다 | 서비스의 [`port`는 80, `targetPort`는 8080](https://kubernetes.io/docs/concepts/services-networking/service/)으로 둡니다. |
| 호스트 네트워크를 쓰지 않고 파드 전체에 80번부터 허용해도 됩니다 | 파드의 `spec.securityContext.sysctls`에서 아래 설정을 씁니다. |
| 특정 파일에만 권한이 필요하고 컨테이너가 이를 허용합니다 | 이미지를 만들 때 웹 서버 실행 파일에만 `setcap`을 씁니다. |

두 번째 방법은 파드 전체에 적용됩니다. 쿠버네티스 1.22부터 다음 항목을 안전한 sysctl로 분류합니다.

```yaml
- name: net.ipv4.ip_unprivileged_port_start
  value: "80"
```

컨테이너의 `capabilities.add`에 `NET_BIND_SERVICE`를 넣어도 [일반 계정은 권한을 못 받을 수 있습니다](https://github.com/kubernetes/enhancements/blob/f14d7a29aef265cbe175e3fc7108366015163004/keps/sig-security/2763-ambient-capabilities/README.md). 컨테이너 안에서 웹 서버의 `CapEff`를 확인합니다.

`allowPrivilegeEscalation: false`는 커널의 `no_new_privs`를 켭니다. 실행 직전의 권한 목록(`CapPrm`)에 없는 권한은 파일에 붙여도 [새로 얻을 수 없습니다](https://github.com/torvalds/linux/blob/v6.12/security/commoncap.c#L910-L928).

> [!WARNING]
> 권한 오류가 난다고 `CAP_SYS_ADMIN`을 추가하지 않습니다. 파일 시스템을 마운트할 때도 쓰는 권한입니다. 이 권한만으로는 `CAP_NET_BIND_SERVICE` 검사를 통과할 수 없습니다.
