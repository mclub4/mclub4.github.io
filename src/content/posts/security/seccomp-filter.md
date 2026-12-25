---
title: "seccomp로 시스템 콜을 줄이면 무엇을 막을까"
description: "seccomp 필터가 시스템 콜을 고르는 기준과 필터가 걸렸는지, 막힌 호출이 어디에 남는지 확인하는 법, 허용 목록을 기록 단계부터 만드는 순서를 다룹니다."
category: security
level: 2
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "seccomp 필터는 시스템 콜 번호와 정수 인자를 보고 실행, 기록 후 실행, 오류 반환, 프로세스 종료 같은 동작을 고릅니다. 포인터 인자는 따라가지 못해 여는 파일의 경로로는 고를 수 없습니다."
  - "/proc/<pid>/status의 Seccomp가 2면 필터가 걸려 있습니다. containerd v2.4.4의 RuntimeDefault는 목록 밖 호출에 EPERM을 돌려주고 커널 기록을 남기지 않습니다."
  - "허용 목록은 strace로 시작해, 목록 밖 호출을 실행하면서 기록하는 SCMP_ACT_LOG 단계에서 빠진 호출을 채운 뒤에 막습니다."
tags: [seccomp, 시스템 콜, RuntimeDefault, 샌드박스, 쿠버네티스, audit]
needs: [capabilities, namespaces, strace]
next: [user-namespaces, psa-multitenant]
sources:
  - { t: "Figma, Server-side sandboxing: Containers and seccomp", u: "https://www.figma.com/blog/server-side-sandboxing-containers-and-seccomp/" }
  - { t: "리눅스 6.12 문서, Seccomp BPF", u: "https://github.com/torvalds/linux/blob/v6.12/Documentation/userspace-api/seccomp_filter.rst" }
  - { t: "리눅스 6.12 소스, seccomp 동작별 기록 여부", u: "https://github.com/torvalds/linux/blob/v6.12/kernel/seccomp.c#L975-L1015" }
  - { t: "쿠버네티스 튜토리얼, seccomp로 시스템 콜 제한하기", u: "https://kubernetes.io/docs/tutorials/security/seccomp/" }
  - { t: "containerd v2.4.4 소스, 기본 seccomp 프로필", u: "https://github.com/containerd/containerd/blob/v2.4.4/contrib/seccomp/seccomp_default.go" }
---

사용자가 올린 파일로 미리보기 그림을 만드는 렌더 서버가 있습니다. 파일을 해석하는 코드에 버그가 있으면 공격자가 만든 파일 하나로 서버에서 임의의 코드가 돌 수 있습니다.

[Figma의 렌더 서버](https://www.figma.com/blog/server-side-sandboxing-containers-and-seccomp/)는 GPU가 필요 없는 작업에서는 쓸 파일을 모두 먼저 연 뒤에 필터를 걸어, 허락된 자원만 읽고 쓰게 합니다. 앞서 nsjail로 격리해 배포할 때는 드문 코드 경로의 호출이 빠져 허용 목록을 여러 번 고쳤습니다.

## 필터가 걸렸는지는 /proc에 나옵니다

seccomp는 프로세스가 부를 수 있는 [시스템 콜](/posts/strace/)을 제한하는 커널 기능입니다.

리눅스 서버에서 지금 셸의 상태를 읽습니다. `$$`는 셸의 PID입니다. 출력은 [proc_pid_status(5)](https://man7.org/linux/man-pages/man5/proc_pid_status.5.html) 예시의 형식을 따른 것입니다.

```console
$ grep -E '^(NoNewPrivs|Seccomp):' /proc/$$/status
NoNewPrivs:	0
Seccomp:	0
```

`Seccomp`가 0이면 필터가 없고 2면 필터가 걸려 있습니다. 1은 `read`, `write`, `_exit`, `sigreturn`만 허용하는 strict 모드입니다.

내 PC에서 빈 작업 폴더와 실습용 네임스페이스, 파드를 만듭니다. 같은 이름의 네임스페이스가 있으면 `create`가 실패해 멈춥니다.

```bash
work=$(mktemp -d) && cd "$work" &&
kubectl create namespace seccomp-demo &&
cat > pod.yaml <<'YAML' &&
apiVersion: v1
kind: Pod
metadata: {name: demo, namespace: seccomp-demo}
spec:
  securityContext:
    seccompProfile: {type: RuntimeDefault}
  containers:
  - name: app
    image: debian:bookworm
    command: ["sleep", "infinity"]
    securityContext: {allowPrivilegeEscalation: false}
YAML
kubectl apply -f pod.yaml &&
kubectl wait --for=condition=Ready pod/demo -n seccomp-demo
```

같은 셸에서 컨테이너의 1번 프로세스를 봅니다. 앞과 같은 형식을 따른 예시입니다.

```console
$ kubectl exec -n seccomp-demo demo -- grep -E '^(NoNewPrivs|Seccomp):' /proc/1/status
NoNewPrivs:	1
Seccomp:	2
```

`NoNewPrivs` 1은 `allowPrivilegeEscalation: false`가 켠 [`no_new_privs`](/posts/capabilities/) 비트입니다. 커널은 이 비트가 켜져 있거나 `CAP_SYS_ADMIN`이 있어야 필터를 걸게 합니다.

## 필터는 번호와 정수 인자만 봅니다

필터는 BPF라는 작은 프로그램입니다. 시스템 콜이 올 때마다 커널이 번호, CPU 아키텍처, 인자 값을 넘기고 필터가 돌려준 값대로 처리합니다. [커널 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/userspace-api/seccomp_filter.rst)의 동작 가운데 자주 쓰는 넷입니다.

| 필터가 돌려준 값 | 커널이 하는 일 |
| --- | --- |
| `SECCOMP_RET_ALLOW` | 시스템 콜을 실행합니다 |
| `SECCOMP_RET_LOG` | 기록을 남기고 실행합니다 |
| `SECCOMP_RET_ERRNO` | 실행하지 않고 정한 오류 번호를 돌려줍니다 |
| `SECCOMP_RET_KILL_PROCESS` | 실행하지 않고 프로세스를 `SIGSYS`로 끝냅니다 |

자식 프로세스와 `execve`로 실행한 프로그램도 같은 필터를 받습니다. 필터는 인자로 넘어온 값만 보므로 `socket`의 첫 인자 같은 정수는 비교할 수 있습니다. `openat`의 경로는 메모리 주소(포인터)로 넘어오고, 필터는 그 주소의 내용을 읽지 못합니다. 그래서 '이 파일만 열기' 같은 규칙은 만들 수 없습니다.

```flow
title: 파일을 먼저 열고 필터를 겁니다
steps:
  - t: 파일 열기
    d: 입력과 결과 파일을 모두 엽니다
    next: 필터 설치
  - t: 필터 설치
    d: 이제 openat은 목록에 없습니다
    tone: blue
    next: 입력 처리
  - t: 위험한 입력 처리
    d: 연 파일 읽고 쓰기, 메모리, 시각, 종료
    tone: green
foot: 실행 중에 글꼴이나 그림을 새로 읽지 못하게 되는 대가가 있습니다.
```

## RuntimeDefault의 내용은 런타임이 정합니다

kubelet은 설정의 `seccompDefault`를 켜지 않으면 프로필을 적지 않은 컨테이너를 필터 없이(`Unconfined`) 실행합니다. `RuntimeDefault`의 내용은 CRI-O와 containerd, 판마다 다를 수 있습니다.

containerd v2.4.4의 [기본 프로필](https://github.com/containerd/containerd/blob/v2.4.4/contrib/seccomp/seccomp_default.go)은 목록 밖의 호출에 runc 기본값인 [`EPERM`](https://github.com/opencontainers/runc/blob/v1.6.1/libcontainer/seccomp/seccomp_linux.go#L20)을 돌려줍니다. `keyctl`, `userfaultfd`, `io_uring_setup`은 목록에 없습니다. `mount`, `unshare`, `setns`는 `CAP_SYS_ADMIN`이 있을 때만 들어갑니다.

## 막은 호출이 기록되지 않을 수도 있습니다

커널은 seccomp 동작을 감사(audit) 기록으로 남깁니다. [리눅스 6.12 소스](https://github.com/torvalds/linux/blob/v6.12/kernel/seccomp.c#L975-L1015)를 보면 `KILL_*`와 `LOG`는 기본으로 기록하고, `ERRNO`는 필터를 설치할 때 `SECCOMP_FILTER_FLAG_LOG`를 켰을 때만 기록합니다. containerd v2.4.4의 기본 프로필에는 이 플래그가 없습니다. **`RuntimeDefault`에 막힌 호출은 앱이 `Operation not permitted`를 받을 뿐 노드에 기록이 없습니다.**

노드에서 기록할 동작 목록을 봅니다. 출력은 6.12 소스의 기본값입니다. 여기서 빠진 동작은 플래그가 있어도 기록하지 않습니다.

```console
$ cat /proc/sys/kernel/seccomp/actions_logged
kill_process kill_thread trap errno user_notif trace log
```

auditd가 돌면 기록은 `/var/log/audit/audit.log`에 `type=SECCOMP`로 남고, 없으면 커널 로그에 `audit: type=1326`으로 나옵니다. 노드에서 `sudo journalctl -k -g 'type=1326'`로 찾습니다. 커널을 `audit=0`으로 부팅했다면 어느 쪽에도 남지 않습니다. 아래는 [쿠버네티스 튜토리얼](https://kubernetes.io/docs/tutorials/security/seccomp/)에 실린 기록의 메시지를 줄만 나눠 옮긴 것입니다.

```text
audit: type=1326 audit(1594067860.484:14536): auid=4294967295 uid=0 gid=0
  ses=4294967295 pid=29064 comm="http-echo" exe="/http-echo" sig=0
  arch=c000003e syscall=51 compat=0 ip=0x46fe1f code=0x7ffc0000
```

`arch=c000003e`는 x86-64입니다. `syscall=51`은 [x86-64 번호표](https://github.com/torvalds/linux/blob/v6.12/arch/x86/entry/syscalls/syscall_64.tbl)에서 `getsockname`입니다. `code`는 필터가 돌려준 값에서 동작 부분만 남긴 것입니다. `0x7ffc0000`은 `LOG`, `0x80000000`은 `KILL_PROCESS`, `0x50000`은 `ERRNO`입니다. 어떤 오류 번호를 돌려줬는지는 `code`에 나오지 않습니다.

## 허용 목록은 기록 단계부터 좁힙니다

먼저 개발 PC에서 프로그램이 부르는 시스템 콜을 모읍니다. `-f`는 자식 프로세스까지 따라가고, `-c -U name,calls`는 끝날 때 호출 이름과 횟수 표만 남깁니다(`-U`는 strace 5.6부터). `app`에는 렌더 프로그램과 대표 입력 파일이 있는 폴더를 넣습니다.

```bash
app=$HOME/render
work=$(mktemp -d) && cd "$work" &&
for f in "$app"/samples/*; do
  strace -f -c -U name,calls -o "calls.$(basename "$f").txt" "$app/render" "$f"
done
```

평소 입력만 넣으면 드문 기능의 호출이 빠집니다. 그래서 목록 밖 호출을 실행하되 기록하는 프로필부터 겁니다. 이 단계는 `RuntimeDefault`보다 느슨하니 시험 환경에서 돌리거나 기간을 짧게 잡습니다. 아래 목록은 형식만 보인 예시이고, 실제로는 표의 이름을 모두 넣습니다.

```json
{
  "defaultAction": "SCMP_ACT_LOG",
  "architectures": ["SCMP_ARCH_X86_64"],
  "syscalls": [
    {"names": ["read", "write", "close", "mmap", "munmap", "brk", "futex",
               "clock_gettime", "exit_group"],
     "action": "SCMP_ACT_ALLOW"}
  ]
}
```

이 파일을 `render-log.json`으로 저장해 파드가 뜰 수 있는 모든 노드의 `/var/lib/kubelet/seccomp/profiles/`에 둡니다. 런타임은 컨테이너를 만들 때 이 파일을 읽으니, 고친 뒤에는 파드를 다시 만듭니다. 이 필터는 프로그램을 실행하기 전에 걸리므로 `execve`, `openat`도 목록에 있어야 합니다. 파일을 연 뒤에 더 좁히려면 렌더 서버처럼 프로그램 안에서 필터를 하나 더 겁니다. 렌더 서버 Deployment의 파드 `securityContext`는 이렇게 바꿉니다.

```yaml
securityContext:
  seccompProfile:
    type: Localhost
    localhostProfile: profiles/render-log.json
```

노드 로그에 `code=0x7ffc0000`인 줄이 나오면 번호를 이름으로 바꿔 목록에 더합니다. `comm="render"`뿐 아니라, 프로그램을 실행하기 전 runc가 남기는 `comm="runc:[2:INIT]"` 줄도 봅니다. 충분한 기간 동안 새 줄이 없으면 같은 목록으로 `render-v1.json`을 만들고, 첫 줄을 바꾸고 `flags`를 더합니다.

```json
  "defaultAction": "SCMP_ACT_ERRNO",
  "flags": ["SECCOMP_FILTER_FLAG_LOG"],
```

이제 막힌 호출은 `EPERM`을 받고 `code=0x50000`으로 남습니다. `SCMP_ACT_KILL_PROCESS`를 쓰면 드문 경로를 탈 때마다 프로세스가 죽습니다. 복제본 1개짜리 시험용 Deployment에 먼저 적용하고, 앞의 `grep`으로 `Seccomp: 2`와 서비스 응답을 확인한 뒤 넓힙니다.

문제가 생기면 내 PC에서 `kubectl rollout undo deployment/render`로 바로 앞의 파드 템플릿으로 되돌립니다. 그 판이 `RuntimeDefault`였다면 `Unconfined`까지 내리지 않습니다. `Unconfined`는 Pod Security Standards의 [`baseline`](/posts/psa-multitenant/) 이상을 `enforce`로 적용한 네임스페이스에서 거절됩니다.

실습용 네임스페이스는 내 PC에서 `kubectl delete namespace seccomp-demo`로, 작업 폴더는 `cd ~ && rm -r -- "$work"`로 지웁니다. 네임스페이스 만들기가 실패했다면 지우지 않습니다.

> [!WARNING]
> [nsjail 3.6](https://github.com/google/nsjail/blob/3.6/config.proto#L161)은 파일 크기(`rlimit_fsize`)를 기본 1MiB로 제한합니다. 넘겨 쓰면 [`SIGXFSZ`](https://man7.org/linux/man-pages/man2/getrlimit.2.html)로 끝나거나 `EFBIG`를 받습니다. Figma에서는 큰 그림이 든 입력에서 결과 파일이 정확히 1MB인 작업이 실패했습니다.
