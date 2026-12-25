---
title: "원격 서버의 방화벽을 바꾸다 SSH가 끊기지 않으려면"
description: "nftables 규칙을 바꾸기 전에 자동 복구를 예약하고, 새 규칙으로 SSH에 다시 접속할 수 있을 때만 예약을 취소합니다."
category: sre
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "기존 SSH 연결의 패킷에도 새 규칙이 적용됩니다. `established` 상태의 패킷을 먼저 허용하면 새 연결만 막힐 수 있습니다."
  - "복구 파일 맨 앞에 `flush ruleset`을 쓰고 그 뒤에 `nft list ruleset` 출력을 붙입니다. `nft -c`로 복구 파일과 새 규칙 파일을 모두 검사합니다."
  - "규칙을 바꾸기 전에 `systemd-run --on-active`로 자동 복구를 예약합니다. 새 규칙이 적용된 상태에서 `ssh -S none`으로 다시 접속할 수 있으면 예약을 취소합니다."
tags: [nftables, SSH, 방화벽, systemd-run, conntrack, 롤백]
needs: [firewall-hooks]
next: [first-15-minutes]
sources:
  - { t: "nft(8) 매뉴얼, -c 검사와 list ruleset", u: "https://www.netfilter.org/projects/nftables/manpage.html" }
  - { t: "nftables 위키(보관본), Atomic rule replacement", u: "https://web.archive.org/web/20260219183717/https://wiki.nftables.org/wiki-nftables/index.php/Atomic_rule_replacement" }
  - { t: "nftables 위키(보관본), ct state로 상태 기반 방화벽 만들기", u: "https://web.archive.org/web/2026/https://wiki.nftables.org/wiki-nftables/index.php/Matching_connection_tracking_stateful_metainformation" }
  - { t: "systemd-run(1) 매뉴얼, --on-active와 --unit", u: "https://www.freedesktop.org/software/systemd/man/latest/systemd-run.html" }
  - { t: "systemd v263 소스, systemd-run이 찍는 단위 이름", u: "https://github.com/systemd/systemd/blob/v263/src/run/run.c#L3005-L3030" }
---

원격 서버 `web-01`에 SSH로 접속해 nftables의 관리 PC 주소 목록을 고쳤습니다. 새 규칙을 적용한 뒤에도 명령이 잘 실행돼서 터미널을 닫았습니다. 그런데 다음 날 아침 다시 접속하니 서버가 응답하지 않습니다.

## 기존 연결은 왜 계속 통할까요

리눅스 커널의 conntrack은 연결 상태를 추적합니다. SSH로 접속할 때 처음 보내는 TCP 연결 요청(SYN) 패킷의 상태는 `new`입니다. conntrack이 양방향 패킷을 확인하면 상태가 `established`로 바뀝니다. 주소 변환과의 관계는 [NAT와 conntrack 글](/posts/nat-conntrack/)에서 설명합니다.

`ct state established,related accept`는 기존 연결과 그에 관련된 트래픽을 허용합니다. 이 규칙을 맨 앞에 두면 기존 SSH 연결의 패킷은 바로 통과합니다. 방화벽은 같은 체인의 나머지 규칙을 건너뜁니다.

새 SSH 연결을 요청하면 방화벽은 뒤에 있는 22번 포트 규칙에서 출발지 주소를 검사합니다. 관리 PC 주소가 허용 목록에 없으면 요청은 SSH 서버 프로그램인 `sshd`에 도달하지 못합니다.

```seq
title: 관리 PC의 주소가 허용 목록에서 빠진 경우
actors: [관리 PC, web-01 방화벽, sshd]
msgs:
  - { note: 새 규칙 적용, at: web-01 방화벽, tone: orange }
  - { from: 관리 PC, to: web-01 방화벽, t: 열린 세션의 패킷, d: established }
  - { from: web-01 방화벽, to: sshd, t: 통과, tone: green }
  - { from: 관리 PC, to: web-01 방화벽, t: 새 접속 SYN, d: new, tone: blue }
  - { note: 허용 목록에 없음, at: web-01 방화벽, tone: red }
  - { from: web-01 방화벽, to: sshd, t: 버림, lost: true, tone: red }
```

`established` 허용 규칙이 없으면 기존 연결의 패킷도 22번 포트 규칙을 다시 거칩니다. 관리 PC 주소가 목록에 있으면 기존 연결은 유지됩니다. 목록에서 빠졌다면 아래 예시처럼 기본 정책이 `drop`일 때 기존 세션도 응답이 끊깁니다. 어느 경우든 확인은 새 접속으로 합니다.

## 콘솔로 로그인해 보고 현재 규칙을 저장합니다

서버 방화벽을 거치지 않고 접속할 방법부터 확인합니다. 물리 서버에서는 하드웨어 관리 장치(BMC)의 원격 콘솔을 쓸 수 있습니다. 클라우드에서는 시리얼 콘솔을 지원하는지 확인합니다. 작업 전에 해당 콘솔로 직접 로그인해 봅니다.

> [!WARNING]
> 새 규칙을 적용할 때도 복구할 때도 `flush ruleset`으로 모든 테이블을 지웁니다. 아래 예시는 nftables 규칙 전체를 직접 관리할 때만 씁니다. Docker 같은 프로그램도 규칙을 만든다면 두 파일 모두 직접 관리하는 테이블만 교체하도록 고칩니다.

`web-01`의 SSH 세션에서 빈 폴더를 만들고 현재 규칙을 `before.nft`에 저장합니다. `nft list ruleset` 출력 앞에 `flush ruleset`을 넣습니다. 나중에 `nft -f`로 이 파일을 읽으면 기존 규칙을 지우고 저장한 규칙을 불러오는 작업을 한 번에 처리합니다.

```bash
work=$(mktemp -d "$HOME/fw-change.XXXXXXXX") && cd "$work" &&
{ echo 'flush ruleset' && sudo nft list ruleset; } > before.nft
```

백업에 실패하면 `flush ruleset`만 남을 수 있으니, 오류가 보이면 다음 단계로 가지 않습니다. 복구가 끝나거나 예약을 취소할 때까지 폴더와 파일은 그대로 둡니다.

같은 폴더에 `new.nft`를 만듭니다. nftables 위키의 서버 예시를 줄이고 SSH를 허용할 IPv4 주소 목록(`admin`)을 추가했습니다. **예시 주소는 서버에서 보이는 관리 PC의 출발지 주소로 바꿉니다.**

`icmpv6`로 시작하는 줄은 IPv6에서 이웃 장비를 찾는 데 쓰는 패킷을 허용합니다. IPv6를 쓰는 서버라면 이웃 탐색 패킷을 받아야 하므로 그 줄도 남깁니다.

이 예시의 `admin` 집합은 IPv4 주소(`ipv4_addr`)만 담고 SSH 허용 규칙도 `ip saddr`만 봅니다. 적용하면 IPv6로 들어오는 SSH는 모두 막힙니다. IPv6로도 접속한다면 `ipv6_addr` 집합과 `ip6 saddr` 규칙을 더하고, 아래 접속 시험을 `ssh -6`로도 합니다.

```bash
cat > new.nft <<'EOF'
flush ruleset

table inet filter {
    set admin {
        type ipv4_addr
        flags interval
        elements = { 192.0.2.10, 198.51.100.0/24 }
    }

    chain input {
        type filter hook input priority filter; policy drop;
        ct state vmap { established : accept, related : accept, invalid : drop }
        iifname lo accept
        icmpv6 type { nd-neighbor-solicit, nd-router-advert, nd-neighbor-advert } accept
        ip saddr @admin tcp dport 22 accept
        tcp dport { 80, 443 } accept
    }
}
EOF
```

nft(8) 매뉴얼에 따르면 `-c`는 규칙을 적용하지 않고 검사만 합니다. 같은 폴더에서 두 파일을 모두 검사합니다. 되돌릴 파일이 틀리면 예약이 실행돼도 복구되지 않기 때문입니다. 두 명령 모두 종료 코드가 0이면 다음 단계로 넘어갑니다.

```bash
sudo nft -c -f before.nft && sudo nft -c -f new.nft
```

## 새 규칙을 적용하기 전에 자동 복구를 예약합니다

`systemd-run`은 명령을 임시 서비스로 실행합니다. `--on-active=5min`을 붙이면 타이머가 시작된 시점부터 5분 뒤로 실행을 예약합니다. 기본 설정(`AccuracySec=1min`)에서는 5분에서 6분 사이에 실행 시각이 잡힙니다.

서버의 작업 폴더에서 `before.nft`를 불러오도록 예약합니다. 출력은 systemd v263 소스의 메시지 형식에 맞춘 예입니다.

```console
$ sudo systemd-run --unit=fw-rollback --on-active=5min \
    /usr/sbin/nft -f "$work/before.nft"
Running timer as unit: fw-rollback.timer
Will run service as unit: fw-rollback.service
```

서버에서 `systemctl list-timers fw-rollback.timer`를 실행합니다. `NEXT`에서 다음 실행 시각을, `LEFT`에서 남은 시간을 확인합니다.

> [!NOTE]
> `systemd-run`이 없으면 `at`을 씁니다. 먼저 예약 작업을 처리하는 `atd`가 실행 중인지 확인합니다. `at`은 현재 폴더를 기억합니다. `before.nft`가 있는 폴더에서 다음 명령으로 예약합니다.
> `echo '/usr/sbin/nft -f before.nft' | sudo at now + 5 minutes`
>
> `sudo atq`로 작업 번호와 시각을 확인합니다. 취소할 때는 `sudo atrm` 뒤에 그 번호를 적습니다.

예약에 실패했거나 접속을 시험할 시간이 부족하면 여기서 멈춥니다. 준비가 끝나면 서버의 작업 폴더에서 새 규칙을 적용합니다. nft(8) 매뉴얼에 따르면 이 명령은 성공할 때 0으로 끝납니다.

```bash
sudo nft -f new.nft
```

적용에 실패하면 접속 시험을 멈추고 서버에서 `sudo nft list ruleset`으로 현재 규칙을 확인합니다.

## 새 SSH 연결을 확인한 뒤 예약을 취소합니다

기존 세션은 열어 두고 관리 PC에서 터미널을 하나 더 엽니다. **SSH는 설정에 따라 새 터미널에서도 기존 연결을 재사용할 수 있습니다.** `-S none`으로 연결 공유를 끄고 `-4`로 IPv4를 지정합니다.

서버에서 `true`를 실행하면 아무 일도 하지 않고 0으로 끝납니다. `echo $?`는 직전 명령인 `ssh`의 종료 코드를 보여 줍니다. ssh(1)과 true(1) 매뉴얼에 따른 성공 예입니다.

```console
$ ssh -4 -S none -o ConnectTimeout=10 web-01 true; echo $?
0
```

`ConnectTimeout=10`은 TCP 연결과 SSH 초기 협상, 키 교환의 제한 시간을 10초로 정합니다. `ssh`는 원격 명령의 종료 코드를 돌려줍니다. 시간 초과와 인증 실패 모두 255가 나오므로 이 값만으로는 방화벽 문제인지 알 수 없습니다.

```compare
title: 복구 타이머가 대기 중일 때 새 접속 결과에 따라
panels:
  - t: 0이 나옴
    tone: green
    steps:
      - 타이머를 멈춤 | 열린 세션에서 systemctl stop
      - 적용 상태 확인 | 새 규칙이 남아 있으면 설정 파일에 반영
  - t: 255가 나옴
    tone: red
    steps:
      - 자동 복구 | 예약한 시각에 복구를 시도
      - 또는 즉시 복구 | 열린 세션에서 서비스를 직접 시작
    note: 열린 세션도 끊겼다면 콘솔로 들어갑니다.
```

복구 전에 0이 나오면 처음 열어 둔 세션에서 타이머를 멈춥니다. `at`으로 예약했다면 앞에서 확인한 작업 번호로 예약을 취소합니다. 아래는 systemd v263 소스에 따른 타이머 중지 예입니다.

```console
$ sudo systemctl stop fw-rollback.timer
$ systemctl is-active fw-rollback.timer
inactive
```

타이머를 멈추기 전에 이미 복구가 끝났을 수도 있습니다. 서버에서 `sudo nft list ruleset`으로 새 규칙이 남아 있는지 확인합니다. 이전 규칙이 보이면 복구 예약부터 다시 시작합니다.

255가 나오면 자동 복구를 기다리거나 기존 세션에서 바로 복구합니다. 타이머를 썼다면 `sudo systemctl start fw-rollback.service`를 실행합니다. `at`을 썼다면 작업 폴더에서 `sudo nft -f before.nft`를 실행합니다.

서버에서 `sudo nft list ruleset`으로 이전 규칙이 돌아왔는지 확인합니다. 관리 PC에서 같은 `ssh` 명령을 다시 실행해 0이 나오는지 봅니다. 직접 복구했다면 남은 예약을 취소합니다.

> [!WARNING]
> `systemd-run`으로 만든 타이머는 임시 단위라 재부팅하면 사라집니다. Debian과 Ubuntu에서 부팅할 때 `nftables.service`가 시작되면 기본 설정 파일인 `/etc/nftables.conf`를 읽습니다. 새 규칙으로 접속을 확인하고 예약을 취소한 뒤에 이 파일을 고칩니다. 먼저 고치면 재부팅 후 잘못된 규칙이 적용돼도 자동으로 복구할 수 없습니다.
