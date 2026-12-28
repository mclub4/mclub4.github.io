---
title: "점프 호스트를 거칠 때 SSH 에이전트를 넘겨도 될까"
description: "ssh -A로 에이전트를 넘기면 점프 호스트의 root가 내 키로 서명을 시킬 수 있습니다. ProxyJump로 바꾸고 내 PC와 점프 호스트에서 확인합니다."
category: security
level: 1
date: 2026-12-28
checked: 2026-12-28
tldr:
  - "ssh -A로 에이전트를 넘기면 점프 호스트에 내 에이전트로 이어지는 소켓이 생깁니다. 그 소켓을 쓸 수 있는 root 같은 사용자는 키 파일은 못 가져가도, 연결이 열린 동안 내 키로 다른 서버에 로그인할 수 있습니다."
  - "ProxyJump(-J)는 점프 호스트를 TCP 통로로만 씁니다. 운영 서버의 인증은 내 PC가 직접 하므로 에이전트를 넘길 필요가 없습니다."
  - "내 PC에서는 ssh -G로 forwardagent와 proxyjump 값을 보고, 점프 호스트의 sshd에는 AllowAgentForwarding no와 PermitOpen을 적습니다."
tags: [SSH, 점프 호스트, ProxyJump, ssh-agent, ForwardAgent, sshd_config]
needs: [ssh-host-key, ssh-ca]
next: [sudo-scope, ci-oidc-trust]
sources:
  - { t: "OpenSSH 10.6p2 ssh(1), -A의 경고와 -J, -G", u: "https://github.com/openssh/openssh-portable/blob/V_10_6_P2/ssh.1" }
  - { t: "OpenSSH 10.6p2 ssh_config(5), ForwardAgent와 ProxyJump", u: "https://github.com/openssh/openssh-portable/blob/V_10_6_P2/ssh_config.5" }
  - { t: "OpenSSH 10.6p2 sshd_config(5), AllowAgentForwarding과 PermitOpen", u: "https://github.com/openssh/openssh-portable/blob/V_10_6_P2/sshd_config.5" }
  - { t: "OpenSSH 10.6p2 ssh-add(1), -c 확인과 -h 대상 제한", u: "https://github.com/openssh/openssh-portable/blob/V_10_6_P2/ssh-add.1" }
---

운영 서버 `web-01`에는 점프 호스트 `bastion`을 거쳐야만 들어갈 수 있습니다. 점프 호스트는 바깥에서 SSH로 들어올 수 있게 열어 둔 단 하나의 서버입니다. 편하려고 `ssh -A bastion`으로 들어간 뒤 거기서 다시 `ssh web-01`을 칩니다. 이렇게 하면 연결이 열린 동안 `bastion`의 root가 내 키로 다른 서버에 로그인할 수 있습니다. 이 글을 따라 하면 에이전트 전달이 켜져 있는지 확인하고, 에이전트를 넘기지 않고 같은 서버에 들어갈 수 있습니다.

## -A는 점프 호스트에 내 에이전트로 가는 길을 엽니다

SSH 에이전트(`ssh-agent`)는 내 PC에서 개인 키를 메모리에 들고 있다가 로그인에 필요한 서명을 대신 해 주는 프로그램입니다. `ssh` 명령은 유닉스 소켓이라는 특별한 파일로 에이전트에 서명을 부탁합니다. 그 소켓의 경로는 `SSH_AUTH_SOCK` 환경 변수에 들어 있습니다.

`-A`를 붙이면 `bastion`에도 이 소켓이 생깁니다. 그 소켓으로 온 부탁은 SSH 연결을 거쳐 내 PC의 에이전트에 닿습니다. 내 PC에서 확인합니다. `printenv`는 변수가 있으면 성공하고 없으면 실패하므로, 뒤의 `echo`가 둘 중 하나를 출력합니다.

```console
$ ssh -A bastion 'printenv SSH_AUTH_SOCK >/dev/null && echo 있음 || echo 없음'
있음
```

[ssh(1)](https://github.com/openssh/openssh-portable/blob/V_10_6_P2/ssh.1)은 원격 서버에서 파일 권한을 무시할 수 있는 사용자가 이 소켓으로 내 에이전트를 쓸 수 있다고 경고합니다. 대표적인 사용자가 관리자 계정 root입니다. 그 사람은 키를 꺼내 가지는 못합니다. 대신 연결이 열려 있는 동안 내 키로 서명을 받아, 내 공개 키가 등록된 다른 서버에 로그인할 수 있습니다.

## ProxyJump는 점프 호스트를 통로로만 씁니다

같은 매뉴얼은 더 안전한 방법으로 `-J`를 듭니다. 설정 파일에서는 `ProxyJump`라고 씁니다.

```compare
title: 점프 호스트 너머로 들어가는 두 방법
panels:
  - t: ssh -A 뒤에 다시 ssh
    tone: red
    steps:
      - 내 PC에서 bastion으로 | 에이전트를 함께 넘깁니다
      - bastion에서 web-01로 | bastion의 ssh가 로그인합니다
      - 서명 요청 | bastion의 소켓에서 내 에이전트로
    note: bastion의 root도 이 소켓을 쓸 수 있습니다.
  - t: ProxyJump
    tone: green
    steps:
      - 내 PC에서 bastion으로 | bastion에 로그인합니다
      - TCP 통로 | bastion은 web-01의 22번 포트로 잇기만 합니다
      - 내 PC에서 web-01로 | 암호화와 인증을 내 PC가 합니다
    note: bastion에는 에이전트 소켓이 없습니다.
```

ProxyJump를 쓰면 `ssh`는 먼저 `bastion`에 로그인하고, `web-01`의 22번 포트로 TCP 연결을 열어 달라고 요청합니다. 내 PC는 이 통로 위에서 `web-01`과 SSH 연결을 처음부터 다시 맺습니다. `bastion`이 넘겨주는 데이터는 이미 암호화되어 있습니다. `web-01`의 호스트 키도 내 PC가 [직접 확인합니다](/posts/ssh-host-key/).

## 내 PC의 설정을 ssh -G로 봅니다

`ssh -G`는 접속하지 않고, 설정 파일을 모두 적용한 최종 값을 출력합니다. 내 PC에서 지금 설정을 봅니다. 아래는 `~/.ssh/config`의 `Host *`에 `ForwardAgent yes`가 있을 때의 출력입니다. OpenSSH 10.6p2 [소스](https://github.com/openssh/openssh-portable/blob/V_10_6_P2/readconf.c#L3880-L3884)의 출력 형식을 따랐습니다.

```console
$ ssh -G web-01 | grep -E '^(forwardagent|proxyjump) '
forwardagent yes
```

`proxyjump` 줄이 없으니 점프 호스트도 쓰지 않습니다. 이번에는 `~/.ssh/config`를 건드리지 않고 시험합니다. 내 PC의 빈 작업 폴더에 설정 파일을 만들고 `-F`로 이 파일만 읽게 합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
cat > jump.conf <<'EOF'
Host bastion
    HostName bastion.example.com
    User ubuntu
Host web-01
    HostName 10.0.1.11
    User app
    ProxyJump bastion
EOF
```

같은 폴더에서 설정 값을 확인하고 접속해 봅니다. 출력 형식은 같은 소스를 따랐습니다.

```console
$ ssh -F jump.conf -G web-01 | grep -E '^(forwardagent|proxyjump) '
forwardagent no
proxyjump bastion
$ ssh -F jump.conf web-01 'printenv SSH_AUTH_SOCK >/dev/null && echo 있음 || echo 없음'
없음
```

`ForwardAgent`의 기본값은 `no`입니다. 이 결과를 봤으면 `~/.ssh/config`를 작업 폴더에 복사해 둡니다(`cp ~/.ssh/config "$work/config.bak"`). 그다음 `ForwardAgent yes` 줄을 지우고 두 `Host` 묶음을 옮겨 적습니다. 다시 `ssh -G web-01`로 확인하고, 문제가 생기면 `cp "$work/config.bak" ~/.ssh/config`로 되돌립니다.

## 점프 호스트에서도 막아 둡니다

sshd는 서버에서 SSH 접속을 받는 프로그램입니다. 누군가 `-A`를 다시 쓰더라도 `bastion`의 sshd가 거절하게 합니다. [sshd_config(5)](https://github.com/openssh/openssh-portable/blob/V_10_6_P2/sshd_config.5)의 `AllowAgentForwarding no`는 에이전트 전달을 거절합니다. `PermitOpen`은 통로로 이어 줄 곳을 적은 목록입니다. 이름을 해석하지 않고 글자 그대로 비교하므로 `HostName`에 적은 주소와 같게 씁니다.

> [!WARNING]
> 기존 SSH 연결 하나를 열어 둔 채 바꿉니다. 새 연결이 막히면 열어 둔 연결에서 되돌립니다.

Ubuntu인 `bastion`에서 실행합니다. `Include` 줄이 있는지, 같은 이름의 파일이 없는지 먼저 확인합니다.

```bash
conf=/etc/ssh/sshd_config.d/60-jump.conf
grep -q '^Include /etc/ssh/sshd_config.d/\*.conf' /etc/ssh/sshd_config &&
[ ! -e "$conf" ] &&
printf '%s\n' 'AllowAgentForwarding no' 'PermitOpen 10.0.1.11:22 10.0.1.12:22' |
  sudo tee "$conf"
```

같은 서버에서 설정을 검사하고 최종 값을 본 뒤 다시 읽힙니다. 출력은 10.6p2 [servconf.c](https://github.com/openssh/openssh-portable/blob/V_10_6_P2/servconf.c#L4466-L4473)의 형식을 따랐습니다. 다른 값이 나오면 앞선 설정 파일에 같은 항목이 있는 것입니다. sshd는 처음 읽은 값을 씁니다.

```console
$ sudo sshd -t
$ sudo sshd -T | grep -i -E '^(allowagentforwarding|permitopen) '
AllowAgentForwarding no
PermitOpen 10.0.1.11:22 10.0.1.12:22
$ sudo systemctl reload ssh
```

Ubuntu는 기본으로 `ssh.socket`이 22번 포트를 열고, 접속이 오면 `ssh.service`의 sshd를 띄웁니다. `reload`는 이 sshd에 설정을 다시 읽힙니다. `ssh.socket`까지 다시 시작해야 하는 것은 [`Port`나 `ListenAddress`를 바꿀 때](https://bugs.launchpad.net/ubuntu/+source/openssh/+bug/2069041)입니다.

내 PC에서 첫 명령 `ssh -A bastion ...`을 다시 실행하면 `없음`이 나와야 합니다. `ssh -F jump.conf web-01 true`도 그대로 되어야 합니다. 막히면 열어 둔 연결에서 `sudo rm /etc/ssh/sshd_config.d/60-jump.conf && sudo sshd -t && sudo systemctl reload ssh`로 되돌립니다.

다만 sshd_config(5)는 셸을 쓸 수 있는 사용자는 전달 프로그램을 직접 설치할 수 있다고 적습니다. 그래서 셸과 sudo를 쓰는 관리용 계정(이 글의 `ubuntu`)은 따로 두고, 점프만 하는 계정에는 셸을 막아야 효과가 있습니다.

## 에이전트가 꼭 필요하다면

[ssh-add(1)](https://github.com/openssh/openssh-portable/blob/V_10_6_P2/ssh-add.1)의 `-c`로 키를 올리면 키를 쓸 때마다 내 PC의 `ssh-askpass` 프로그램이 확인 창을 띄웁니다. `-h`로는 이 키를 쓸 수 있는 접속 경로를 정합니다. `-h`는 OpenSSH 8.9부터 있고, 에이전트를 넘겨 쓸 때는 거치는 서버의 ssh와 sshd도 지원해야 합니다. 그래도 소켓을 가진 사람이 허용한 대상으로 키를 쓰는 것까지는 막지 못합니다.

확인이 끝나면 작업 폴더로 돌아가 `cd / && rm -r -- "$work"`로 지웁니다. `config.bak`이 필요하면 먼저 다른 곳에 옮깁니다.
