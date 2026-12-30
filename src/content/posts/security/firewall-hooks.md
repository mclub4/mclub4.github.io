---
title: "방화벽에서 22번을 허용했는데 왜 SSH가 막힐까"
description: "리눅스 라우터에서 SSH 허용 규칙의 카운터가 그대로일 때와 늘어날 때, 각각 어느 규칙을 확인할지 짚습니다."
category: security
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "리눅스 라우터가 뒤쪽 서버로 전달할 SSH 요청은 `forward`를 거치므로 `input`의 허용 규칙에선 카운터가 늘지 않습니다."
  - "같은 지점(hook)에 체인이 여러 개 있으면 `priority` 값이 작은 체인부터 검사합니다."
  - "앞 체인에서 `accept`로 허용한 패킷도 뒤 체인에서 `drop`하면 버립니다."
tags: [nftables, 방화벽, SSH, hook, priority, 카운터]
needs: [refused-vs-timeout]
next: [nat-conntrack, policy-match, remote-firewall-rollback, docker-network]
sources:
  - { t: "nft(8) 매뉴얼, 규칙 조회와 체인별 판정 순서", u: "https://www.netfilter.org/projects/nftables/manpage.html" }
  - { t: "nftables 위키, SSH 허용 규칙과 전달 차단 규칙이 있는 설정 예시", u: "https://wiki.nftables.org/wiki-nftables/index.php/Advanced_ruleset_for_dynamic_environments" }
  - { t: "nftables 위키, Configuring chains의 두 input 체인 예시", u: "https://wiki.nftables.org/wiki-nftables/index.php/Configuring_chains" }
  - { t: "nftables 위키, 규칙 안에서 카운터를 읽는 순서", u: "https://wiki.nftables.org/wiki-nftables/index.php/Counters" }
  - { t: "리눅스 6.12 소스, nf_hook_slow가 NF_ACCEPT와 NF_DROP을 처리하는 차이", u: "https://github.com/torvalds/linux/blob/v6.12/net/netfilter/core.c#L617-L652" }
---

내 PC에서 SSH로 서버에 접속하려는데 한참 뒤에 [연결 시간 초과](/posts/refused-vs-timeout/)가 뜹니다. 내 PC와 서버 사이에서 데이터를 전달하는 라우터의 방화벽을 확인합니다. SSH에 쓰는 22번 포트를 허용하는 규칙이 있습니다. 그런데 몇 번을 다시 시도해도 이 규칙 옆에 적힌 숫자는 0 그대로입니다.

## 22번이 적힌 줄 위를 봅니다

네트워크로 주고받는 데이터의 단위를 패킷이라고 합니다. 리눅스 방화벽인 nftables에서는 규칙에 `counter`를 넣어 패킷을 셀 수 있습니다.

내 PC에서 SSH 접속을 시도하기 전과 후에 리눅스 라우터에서 규칙을 한 번씩 조회합니다. 아래는 [nftables 위키의 설정 예시](https://wiki.nftables.org/wiki-nftables/index.php/Advanced_ruleset_for_dynamic_environments)를 조회 결과 형식으로 줄인 화면입니다. 카운터 값은 문서 그대로입니다.

```console
$ sudo nft list ruleset
table ip filter {
    ...
    chain input {
        type filter hook input priority filter; policy drop;
        ...
        tcp dport 22 counter packets 0 bytes 0 accept
        ...
    }
    ...
    chain forward {
        type filter hook forward priority filter; policy drop;
        log prefix "nft-forward-drop " level debug counter packets 104 bytes 4910 drop
    }
}
...
```

규칙 한 줄은 왼쪽부터 읽습니다. `tcp dport 22`로 목적지 포트가 22번인 TCP 패킷을 고릅니다. 이 조건을 통과해야 `counter`가 패킷 수(`packets`)와 바이트 수(`bytes`)를 더합니다. 그다음 `accept`로 패킷을 허용합니다.

이제 22번이 적힌 줄에서 위로 두 줄 올라가 **`hook input`**을 봅니다. 리눅스 커널이 패킷을 처리하는 도중에 방화벽 규칙을 검사할 수 있는 지점을 hook이라고 합니다. 규칙을 순서대로 모은 목록이 체인(chain)입니다. 그중 hook에 직접 연결한 체인을 base chain이라고 합니다.

`chain input`에서 `input`은 사람이 붙인 이름입니다. 이름을 `services`로 바꿔도 `hook input`이면 이 라우터가 직접 받을 패킷을 검사합니다.

## 라우터가 받을까, 서버로 전달할까

내 PC에서 라우터 뒤 서버로 보낸 요청은 라우터의 `forward`를 거칩니다. 라우터에서 직접 같은 서버로 접속하면 요청은 `output`을 거칩니다. 이번에는 라우터에서 실행한 프로그램이 패킷을 만들었기 때문입니다.

위에서 생략한 `output` 체인에도 카운터가 있습니다. `oif "eth1"`은 패킷이 나갈 네트워크 장치가 `eth1`인지 확인하는 조건입니다.

라우터에서 IPv4 전달 기능을 켜 두고 주소와 포트는 바꾸지 않는다고 해 봅니다. 새 연결의 첫 패킷이 해당 체인까지 왔을 때 어느 카운터가 늘어나는지 비교해 봅니다.

| TCP 22번으로 보낸 요청 | 라우터의 hook | 위키 예시에서 패킷을 세는 규칙 |
| --- | --- | --- |
| 내 PC에서 라우터로 | `input` | 앞선 규칙을 지나 `tcp dport 22`에 도달하면 허용 |
| 내 PC에서 라우터 뒤 서버로 | `forward` | `nft-forward-drop`을 기록하고 차단 |
| 라우터에서 뒤쪽 서버로 | `output` | `eth1`으로 나가면 `oif "eth1"` 허용 |

첫째 줄에서도 SSH 카운터가 그대로일 수 있습니다. 위 화면에서는 생략했지만 위키 예시에는 내부망에서 온 패킷을 먼저 허용하는 규칙이 있습니다. 거기서 허용한 패킷은 같은 체인 아래쪽의 22번 규칙까지 가지 않습니다.

처음에 접속을 시도한 경로는 둘째 줄입니다. 패킷이 라우터에 들어왔다가 나가니 `input`과 `output`을 차례로 거칠 것 같지만, 둘 다 지나지 않습니다. 이 예시의 `forward` 체인에는 패킷을 기록하고 버리는 규칙 하나만 있습니다.

따라서 접속 전후에 비교할 곳은 **`packets 104`가 적힌 줄**입니다. 104는 이 규칙이 그동안 센 패킷 수입니다. 다른 통신도 함께 세므로 숫자가 늘었다는 사실만으로는 내 요청을 버렸는지 알 수 없습니다.

`log prefix`는 로그에 붙일 문구를 지정합니다. 내 PC에서 접속을 시도한 직후 라우터에서 커널 로그를 찾습니다. `-o cat`은 시각과 호스트 이름을 빼고 메시지만 보여 줍니다. 아래 줄은 리눅스 6.12 [`nf_log_syslog.c`](https://github.com/torvalds/linux/blob/v6.12/net/netfilter/nf_log_syslog.c#L120-L122)의 형식을 따른 예시이고, 주소는 예시용입니다.

```console
$ sudo journalctl -k -o cat -g nft-forward-drop --since "10 min ago"
nft-forward-drop IN=eth0 ... SRC=192.0.2.10 DST=198.51.100.20 ... PROTO=TCP ... DPT=22
```

`SRC=`가 내 PC, `DST=`가 서버의 IP인지 봅니다. `PROTO=TCP`이고 `DPT=`(목적지 포트)가 22이면 이 규칙이 내 요청을 버린 것입니다.

## forward에 허용 규칙을 넣고 다시 확인합니다

라우터에서 지금 규칙을 작업 폴더의 `before.nft`에 저장해 바뀐 점을 비교할 수 있게 합니다. 그런 다음 그 서버로 가는 SSH만 `forward` 맨 앞에 허용합니다. 서버의 응답도 같은 체인을 지나므로 이미 맺은 연결의 패킷도 함께 허용합니다. 이 명령은 실행 중인 규칙만 바꾸고 재부팅하면 사라집니다.

```bash
work=$(mktemp -d) &&
sudo nft list ruleset > "$work/before.nft" &&
sudo nft insert rule ip filter forward ct state established,related counter accept &&
sudo nft insert rule ip filter forward ip daddr 198.51.100.20 tcp dport 22 counter accept
```

내 PC에서 다시 접속한 뒤 라우터에서 `sudo nft list chain ip filter forward`로 조회합니다. 새 22번 규칙의 `packets`가 0에서 늘고, 앞의 `journalctl`에 새 `nft-forward-drop` 줄이 더 나오지 않으면 고쳐진 것입니다. 결과가 기대와 다르면 `sudo nft -a list chain ip filter forward`로 두 규칙의 `handle` 번호를 보고 `sudo nft delete rule ip filter forward handle <번호>`로 지웁니다. 확인이 끝나면 두 규칙을 부팅 때 읽는 설정 파일(데비안 계열은 `/etc/nftables.conf`)에 적습니다. `forward` 체인의 `log` 줄보다 위에 넣고 `sudo nft -c -f /etc/nftables.conf`로 문법을 검사합니다.

## 허용 규칙의 카운터가 늘어도 막힐 수 있습니다

이번에는 라우터 자체에 SSH로 접속합니다. nftables 위키의 다른 예시인 [Configuring chains](https://wiki.nftables.org/wiki-nftables/index.php/Configuring_chains)에는 `hook input`에 연결한 체인이 두 개 있습니다. `services`는 SSH를 허용하고, `input`은 규칙이 비어 있는데도 패킷을 버립니다.

체인 끝까지 판정이 나지 않으면 `policy`에 적힌 기본 동작을 따릅니다. 빈 체인에 `policy drop`이 있으면 들어오자마자 패킷을 버립니다.

같은 hook에 연결한 체인들의 검사 순서는 `priority`로 정합니다. 값이 작을수록 먼저 검사하고, 값이 같으면 순서를 보장하지 않습니다. 앞서 본 `table ip filter`에서 `priority filter`는 숫자로 0입니다.

`services`의 SSH 허용 규칙에 카운터를 붙였다고 가정해 봅니다. 빈 체인의 순서만 달라져도 카운터 값이 달라집니다.

```compare
title: 라우터 자체로 온 SSH 요청을 검사하는 순서
desc: "두 체인 모두 hook input에 연결했습니다. services는 SSH를 허용하고 빈 input 체인의 정책은 drop입니다."
panels:
  - t: 허용이 먼저
    steps:
      - { t: services, d: "priority 0, 카운터 증가 후 accept", tone: blue }
      - { t: input, d: "priority 1, 기본 정책으로 drop", tone: red }
  - t: 차단이 먼저
    steps:
      - { t: input, d: "priority -1, 기본 정책으로 drop", tone: red }
      - { t: services, d: "priority 0, 카운터 그대로", tone: gray }
```

`accept`는 지금 검사하는 base chain에서 판정을 끝냅니다. 같은 hook에 다음 체인이 있으면 커널은 거기서 검사를 이어 갑니다. 반면 `drop`은 그 자리에서 패킷을 버리므로 뒤에 있는 허용 규칙까지 갈 수 없습니다.

라우터에서 `sudo nft list ruleset`으로 규칙을 조회할 때는 체인을 묶어 둔 테이블도 살펴봅니다. IPv4 패킷에는 IPv4용 `ip` 테이블과 IPv4·IPv6 공용 `inet` 테이블이 모두 적용될 수 있습니다. `ip`에서 SSH를 허용했어도 `inet`에 같은 hook을 쓰는 체인이 있다면 그 체인의 규칙과 `policy`까지 확인합니다.
