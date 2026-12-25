---
title: "SSH로 처음 접속할 때 yes를 입력해도 될까"
description: "SSH 첫 접속 화면에 뜬 지문을 관리자에게 받은 지문과 대조하고, 다음 접속 때는 내 PC가 어떤 키를 확인하는지 살펴봅니다."
category: security
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "처음 접속할 때는 믿을 수 있는 다른 경로로 그 서버의 호스트 키 지문을 받습니다."
  - "키 종류와 지문 전체가 접속 화면과 같을 때만 `yes`를 입력합니다."
  - "키가 바뀌었다는 경고가 뜨면 변경 이유와 새 지문을 따로 확인할 때까지 접속을 멈춥니다."
tags: [SSH, 호스트 키, 지문, known_hosts, ssh-keygen]
needs: []
next: [first-commands, crlf-ssh-key, ssh-ca]
sources:
  - { t: "OpenSSH 매뉴얼 ssh(1), 서버에서 호스트 키 지문 확인하기", u: "https://man.openbsd.org/ssh.1#VERIFYING_HOST_KEYS" }
  - { t: "OpenSSH 매뉴얼 ssh-keygen(1), 지문 출력과 호스트 이름 조회", u: "https://man.openbsd.org/ssh-keygen.1" }
  - { t: "OpenSSH 매뉴얼 ssh_config(5), StrictHostKeyChecking의 기본값과 동작", u: "https://man.openbsd.org/ssh_config.5#StrictHostKeyChecking" }
  - { t: "OpenSSH 8.0 변경 사항, 첫 접속 때 지문을 직접 입력하는 기능", u: "https://www.openssh.org/txt/release-8.0" }
  - { t: "RFC 4251 4.1절, 서버 이름과 호스트 키를 대조하는 이유", u: "https://www.rfc-editor.org/rfc/rfc4251.html#section-4.1" }
---

서버 `web-01`에 `app` 계정으로 처음 로그인하려고 합니다. 내 PC에서 `ssh app@web-01`을 입력합니다. 비밀번호를 물어볼 줄 알았는데 영문과 숫자가 길게 뜹니다. 그 아래에 접속을 계속할지 묻는 문장이 보입니다.

## 비밀번호를 묻기 전에 누가 누구를 확인할까

내 PC가 먼저 서버를 확인합니다. 비밀번호를 건네기 전에 상대가 정말 `web-01`인지 알아야 하니까요.

다른 컴퓨터에 원격으로 로그인할 때 쓰는 SSH 프로그램 중 하나가 OpenSSH입니다. 아래는 처음 접속할 때 나오는 안내 중 일부로, OpenSSH 10.6p2 [`sshconnect.c`](https://github.com/openssh/openssh-portable/blob/V_10_6_P2/sshconnect.c#L1226-L1244)의 형식을 따른 예시입니다. 지문은 뒤에서 만드는 시험용 키 `first.pub`의 값입니다.

```text
...
ED25519 key fingerprint is: SHA256:gettnDubfqWfvTU/DvozHqFUXpoqTo+udR1PrAPes1M
This key is not known by any other names.
Are you sure you want to continue connecting (yes/no/[fingerprint])?
```

서버가 자기 신원을 증명할 때 쓰는 키를 **호스트 키**라고 합니다. 서버는 개인 키를 보관하고 짝이 되는 공개 키를 내 PC에 보냅니다. 공개 키는 길어서 대조하기 어렵습니다. 그래서 내 PC의 SSH 프로그램이 공개 키로 짧은 값을 계산해 보여 줍니다. 이 값이 지문(`fingerprint`)입니다.

첫 줄의 `ED25519`는 키 종류입니다. `SHA256:`부터 줄 끝까지가 지문입니다. 앞에 붙은 `SHA256`은 지문을 계산한 방법을 가리킵니다.

서버는 개인 키로 전자 서명을 만들어 공개 키와 함께 보냅니다. 내 PC는 공개 키로 서명을 검사합니다. 서명이 맞으면 상대가 그 공개 키와 짝을 이루는 개인 키를 갖고 있다는 뜻입니다. 다만 다른 서버도 자기 키로 서명할 수 있습니다. 그래서 이 공개 키가 `web-01`의 키인지 따로 확인해야 합니다.

비밀번호 대신 내 키로 로그인한다면 이제 내가 서명할 차례입니다.

```seq
title: 처음 접속할 때 서버 지문을 대조하고 내 키로 로그인하는 순서
actors: [내 PC, 서버]
msgs:
  - { from: 서버, to: 내 PC, t: 서버의 공개 키와 서명 }
  - { note: 따로 받은 지문과 대조, at: 내 PC, tone: blue }
  - { note: 지문과 서버 서명이 모두 맞으면 계속, tone: green }
  - { from: 내 PC, to: 서버, t: 내 공개 키와 서명 }
  - { note: 계정에 허용한 키인지 확인, at: 서버 }
  - { note: 내 서명 확인, at: 서버 }
```

내 로그인용 키는 서버가 나를 확인하는 키라서 그 지문으로는 첫 화면에 뜬 키가 `web-01`의 키인지 알 수 없습니다.

## 비교할 지문은 어디서 받을까

평소 쓰던 연락처로 관리자에게 “`web-01`의 ED25519 호스트 키 지문을 보내 주세요”라고 요청합니다. 서버 한 대가 여러 종류의 키를 쓸 수 있어서 종류도 함께 말합니다.

클라우드 서버를 직접 관리한다면 관리 화면에서 서버 콘솔을 열어도 됩니다. 콘솔은 서버에 직접 명령을 내리는 화면입니다. 이때는 지금 확인하려는 SSH 연결을 거치지 않는 콘솔을 고릅니다. 서버가 기본 위치의 ED25519 키를 쓴다면 그 콘솔에서 OpenSSH 매뉴얼에 나온 다음 명령을 실행합니다.

```bash
ssh-keygen -l -f /etc/ssh/ssh_host_ed25519_key.pub
```

출력은 뒤에 나오는 `ssh-keygen -l -f first.pub`와 같은 꼴입니다. 둘째 칸의 `SHA256:…`이 지문이고 맨 끝 괄호 안이 키 종류입니다. 키 종류와 지문 전체가 내 PC에 뜬 값과 같으면 `yes`를 입력합니다. 값이 다르거나 비교할 지문이 없으면 `no`로 접속을 중단합니다.

OpenSSH 8.0부터는 `yes` 자리에 **관리자에게 받은 지문**을 붙여 넣어도 됩니다. `SHA256:`으로 시작하는 부분만 다음 공백 전까지 복사합니다. 그러면 SSH가 지문을 직접 비교하고 일치할 때만 키를 받아들입니다.

> [!WARNING]
> 접속 화면에 뜬 지문을 복사해 바로 아래에 붙여 넣으면 엉뚱한 서버에 연결됐어도 일치합니다. 같은 주소로 다시 접속해서 똑같은 지문을 봐도 마찬가지입니다.

## 다음 접속부터는 무엇과 비교할까

내 PC의 `~/.ssh/known_hosts` 파일에 저장해 둔 공개 키와 비교합니다. OpenSSH가 처음 보는 키를 어떻게 처리할지는 `StrictHostKeyChecking` 설정에 달려 있습니다. 기본값인 `ask`에서는 사용자가 승인해야 서버 이름과 공개 키를 이 파일에 기록합니다.

서버 이름은 그대로 두고 키만 바꿔 봅니다. 실제 서버는 없어도 됩니다. OpenSSH가 설치된 내 리눅스 PC의 Bash에서 빈 작업 폴더를 열고 그 안에 시험용 키 두 쌍을 만듭니다.

```bash
work=$(mktemp -d /tmp/ssh-demo.XXXXXXXX) && cd "$work" &&
ssh-keygen -q -t ed25519 -N '' -C web-01 -f first &&
ssh-keygen -q -t ed25519 -N '' -C web-01 -f second
```

`-C web-01`은 두 키에 같은 설명을 붙입니다. `.pub`으로 끝나는 파일이 공개 키입니다. 같은 PC의 작업 폴더에서 `-f`로 파일을 고르고 `-l`로 지문을 봅니다.

```console
$ ssh-keygen -l -f first.pub
256 SHA256:gettnDubfqWfvTU/DvozHqFUXpoqTo+udR1PrAPes1M web-01 (ED25519)
$ ssh-keygen -l -f second.pub
256 SHA256:4CYn5uWY4hisp1Lw0d7pwpcgUV6M8saKNhcr4Z+7n2Y web-01 (ED25519)
```

두 줄 다 `web-01 (ED25519)`로 끝나지만 지문이 다릅니다. 직접 키를 만들면 지문은 매번 달라집니다.

첫 번째 키를 승인했다고 가정합니다. 같은 PC의 작업 폴더에 실습용 파일 `demo_known_hosts`를 새로 만듭니다. 이 파일에 서버 이름과 첫 번째 공개 키를 한 줄로 씁니다. 이어서 `-F web-01`로 해당 서버의 키를 찾습니다.

```console
$ printf 'web-01 %s\n' "$(cat first.pub)" > demo_known_hosts
$ ssh-keygen -F web-01 -l -f demo_known_hosts
# Host web-01 found: line 1
web-01 ED25519 SHA256:gettnDubfqWfvTU/DvozHqFUXpoqTo+udR1PrAPes1M web-01
```

조회한 지문이 `first.pub`의 지문과 같습니다. 실제로 저장한 키는 `-f ~/.ssh/known_hosts`와 접속할 때 쓴 서버 이름으로 찾습니다.

## 어제 접속한 서버에서 키가 바뀌었다고 합니다

내 PC에 첫 번째 키가 남아 있는데 서버의 키가 두 번째 키로 바뀌었다고 해 봅니다. 같은 이름으로 다시 접속하면 이번에는 `yes`를 입력할 자리가 없습니다. 같은 `sshconnect.c`의 경고 형식을 따른 예시입니다.

```text
...
@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @
...
The fingerprint for the ED25519 key sent by the remote host is
SHA256:4CYn5uWY4hisp1Lw0d7pwpcgUV6M8saKNhcr4Z+7n2Y.
...
Host key verification failed.
```

경고에 나온 지문은 `second.pub`의 지문입니다. 내 PC에 저장한 값과 달라서 기본 설정인 `ask`에서는 접속을 거절합니다.

서버를 재설치하면서 호스트 키를 새로 만들었을 수도 있습니다. 다른 서버에 연결됐을 때도 같은 경고가 뜰 수 있습니다. 기록부터 지우면 다음 접속 때 처음 보는 서버처럼 묻기만 하므로 **기록은 아직 지우지 않습니다.**

기록을 남겨 둔 채 관리자에게 서버 재설치나 키 교체가 있었는지 확인합니다. 작업을 했다면 새 지문을 따로 받아 경고에 나온 지문과 대조합니다. 바뀐 이유와 새 지문이 모두 확인될 때까지 접속을 멈춥니다.

둘 다 확인됐다면 옛 기록을 지웁니다. 실습 파일로 먼저 해 봅니다. 출력은 OpenSSH 10.6p2 [`ssh-keygen.c`](https://github.com/openssh/openssh-portable/blob/V_10_6_P2/ssh-keygen.c#L1374-L1375)의 형식을 따른 예시입니다.

```console
$ ssh-keygen -R web-01 -f demo_known_hosts
# Host web-01 found: line 1
demo_known_hosts updated.
Original contents retained as demo_known_hosts.old
```

실제로는 `ssh-keygen -R web-01`로 `~/.ssh/known_hosts`의 기록을 지웁니다. 다시 접속해 첫 화면의 지문을 관리자에게 받은 새 지문과 대조한 뒤 `yes`를 입력합니다.
실습이 끝나면 `cd ~ && rm -r "$work"`로 작업 폴더를 지웁니다.
