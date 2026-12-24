---
title: "VIP는 어떻게 다른 서버로 옮겨 갈까"
description: "keepalived를 쓰는 웹 서버 두 대 중 한 대가 VRRP 광고를 멈추면 백업이 어떻게 VIP를 넘겨받고 ARP로 알리는지 살펴봅니다."
category: network
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "VRRP 마스터는 기본 설정에서 1초마다 광고를 보냅니다. 이때 우선순위가 100인 백업은 3.61초 동안 광고를 받지 못하면 VIP를 넘겨받습니다."
  - "VIP를 넘겨받은 서버는 gratuitous ARP를 보냅니다. 같은 망의 장비는 이웃 테이블에 이미 등록된 VIP의 MAC 주소를 새 서버의 MAC 주소로 바꿉니다."
  - "방화벽이 VRRP 광고(IP 프로토콜 112)를 막으면 두 서버가 모두 마스터가 됩니다. 웹 서비스만 멈춰도 VIP를 넘기려면 상태 검사 스크립트로 우선순위를 낮춥니다."
tags: [VRRP, keepalived, VIP, gratuitous ARP, 고가용성]
needs: [arp-next-hop]
next: [ecmp-hash, metallb-vs-cilium]
sources:
  - { t: "RFC 9568 §6, VRRP 버전 3의 타이머와 상태 변화", u: "https://www.rfc-editor.org/rfc/rfc9568.html#section-6" }
  - { t: "keepalived v2.4.3 keepalived.conf(5), vrrp_instance와 vrrp_script", u: "https://github.com/acassen/keepalived/blob/v2.4.3/doc/man/man5/keepalived.conf.5.in" }
  - { t: "keepalived v2.4.3 소스, gratuitous ARP를 만드는 vrrp_arp.c", u: "https://github.com/acassen/keepalived/blob/v2.4.3/keepalived/vrrp/vrrp_arp.c" }
  - { t: "리눅스 6.12 소스, gratuitous ARP로 이웃 항목을 고치는 arp_process", u: "https://github.com/torvalds/linux/blob/v6.12/net/ipv4/arp.c#L892-L934" }
  - { t: "tcpdump 4.99.7 시험 자료, VRRP 광고의 출력(vrrp.out)", u: "https://github.com/the-tcpdump-group/tcpdump/blob/tcpdump-4.99.7/tests/vrrp.out" }
---

웹 서버 `web-01`(192.0.2.11)과 `web-02`(192.0.2.12)가 주소 하나를 나눠 맡습니다. 사용자는 늘 `192.0.2.100`으로 접속합니다. `web-01`의 전원을 끄자 몇 초 동안 접속이 안 됩니다. 잠시 뒤 같은 주소로 접속하면 `web-02`가 응답합니다.

## 마스터는 1초마다 살아 있다고 알립니다

`192.0.2.100`처럼 서버 간에 옮길 수 있는 주소를 VIP(가상 IP)라고 합니다. VRRP는 여러 서버 가운데 어느 서버가 VIP를 맡을지 정하는 규약입니다. VIP를 맡은 서버가 마스터이고 나머지는 백업입니다. 최신 표준인 RFC 9568은 마스터를 Active로, keepalived는 MASTER로 표기합니다. 마스터는 자신이 VIP를 맡고 있다고 백업에 주기적으로 알립니다. 이 패킷을 VRRP 광고(advertisement)라고 합니다.

두 서버에 keepalived와 curl이 설치돼 있다고 가정합니다.

`web-01`에서 빈 작업 폴더를 만들고 keepalived 설정 파일을 작성합니다. `eth0`은 실제 랜카드 이름으로 바꿉니다. `web-02`에는 `priority`만 100으로 바꾼 같은 파일을 만듭니다.

```bash
work=$(mktemp -d /tmp/vrrp.XXXXXXXX) || exit 1
cd "$work" || exit 1
cat > keepalived.conf <<'EOF'
global_defs {
    enable_script_security
    script_user nobody
}
vrrp_script chk_web {
    script "/usr/bin/curl -fsS -o /dev/null http://127.0.0.1/"
    interval 2
    fall 2
    rise 2
    weight -60
}
vrrp_instance VI_1 {
    state BACKUP
    interface eth0
    virtual_router_id 51
    priority 150
    advert_int 1
    virtual_ipaddress {
        192.0.2.100/24
    }
    track_script {
        chk_web
    }
}
EOF
sudo keepalived -t -f "$work/keepalived.conf" && echo '문법 확인 끝'
```

`-t`를 쓰면 keepalived는 설정만 검사하고 종료합니다. 마스터에서 keepalived를 다시 시작하면 VIP가 잠시 백업으로 옮겨 갑니다. 운영 중이라면 점검 시간에 백업부터 바꿉니다.

검사에 통과하면 두 서버에서 각각 같은 셸로 작업을 이어 갑니다. 기존 설정을 작업 폴더에 백업한 뒤 새 설정을 설치하고 keepalived를 다시 시작합니다.

```bash
if [ -e /etc/keepalived/keepalived.conf ]; then
  sudo cp -a /etc/keepalived/keepalived.conf "$work/keepalived.conf.orig" || exit 1
fi
sudo install -m 0644 "$work/keepalived.conf" /etc/keepalived/keepalived.conf
sudo systemctl restart keepalived
```

`web-02`에서 `224.0.0.18`로 가는 광고(IP 프로토콜 112)를 확인합니다. tcpdump 4.99.7 시험 자료(vrrp.out)의 출력 형식에 위 설정값을 넣은 예시입니다.

```console
$ sudo tcpdump -i eth0 -n -t -c 2 'ip proto 112'
...
IP 192.0.2.11 > 224.0.0.18: VRRPv2, Advertisement, vrid 51, prio 150, authtype none, ...
IP 192.0.2.11 > 224.0.0.18: VRRPv2, Advertisement, vrid 51, prio 150, authtype none, ...
...
```

`vrid`는 설정 파일의 `virtual_router_id`이고 `prio`는 `web-01`의 우선순위입니다. keepalived는 IPv4에서 기본으로 VRRP 버전 2를 씁니다.

## `web-02`는 마지막 광고를 받고 3.61초를 기다립니다

백업은 광고를 받을 때마다 타이머를 다시 맞춥니다. 대기 시간은 광고 간격의 세 배에 Skew_Time을 더한 값입니다. Skew_Time은 우선순위가 높을수록 짧습니다. 그래서 백업이 여럿이면 우선순위가 높은 서버가 먼저 VIP를 넘겨받습니다.

여기서 쓰는 VRRP 버전 2([RFC 3768](https://www.rfc-editor.org/rfc/rfc3768.html#section-6.1))에서는 Skew_Time이 `(256 - 우선순위) / 256`초입니다. 버전 3에서는 광고 간격도 곱해 `(256 - 우선순위) / 256 × 광고 간격`으로 계산합니다.

`web-02`의 우선순위는 100이고 광고 간격은 1초입니다. Skew_Time은 `156 / 256 = 0.61`초이므로 대기 시간은 `3 + 0.61 = 3.61`초입니다.

```seq
title: web-01의 전원이 꺼질 때
actors: [web-01, web-02, 같은 망의 장비]
msgs:
  - { from: web-01, to: web-02, t: 광고 prio 150, d: 1초마다 }
  - { note: 전원 꺼짐, at: web-01, tone: red }
  - { gap: 3.61초 동안 광고 없음 }
  - { note: MASTER가 되고 VIP를 붙임, at: web-02, tone: green }
  - { from: web-02, to: 같은 망의 장비, t: gratuitous ARP, d: 192.0.2.100은 web-02의 MAC, tone: blue }
```

`web-01`에서 keepalived를 정상 종료하면 우선순위가 0인 광고를 보냅니다. 이 광고를 받은 백업은 Skew_Time인 0.61초만 기다립니다.

`web-01`을 다시 켜면 우선순위가 150으로 `web-02`의 100보다 높아 VIP를 되찾습니다. 이를 선점(preempt)이라고 합니다. RFC에서는 선점이 기본 동작입니다. 접속이 한 번 더 끊기는 일을 피하려면 `nopreempt`를 설정합니다.

## VIP를 넘겨받은 서버는 gratuitous ARP를 보냅니다

같은 망의 장비는 [이웃 테이블](/posts/arp-next-hop/)에 VIP와 `web-01`의 MAC 주소를 짝지어 둡니다. 이 항목이 그대로면 패킷은 전원이 꺼진 `web-01`로 갑니다.

`web-02`는 VIP를 넘겨받자마자 같은 망 전체에 ARP 요청을 보냅니다(브로드캐스트). 이 요청을 gratuitous ARP라고 합니다. 송신자 IP와 대상 IP가 모두 VIP입니다.

keepalived는 기본으로 랜카드의 실제 MAC 주소를 담아 보냅니다. `use_vmac`을 설정하면 RFC가 정한 가상 MAC 주소 `00:00:5e:00:01:33`(VRID 51)을 씁니다. 처음에 요청을 5개 보내고 5초 뒤에 5개 더 보냅니다.

같은 망의 다른 리눅스 서버에서 VIP가 옮겨 가기 전과 후에 이웃 테이블을 봅니다. `ip neigh` 출력 형식과 리눅스 6.12의 ARP 처리 코드에 맞춘 예시입니다.

```console
$ ip neigh show 192.0.2.100
192.0.2.100 dev eth0 lladdr 00:00:5e:00:53:11 REACHABLE
$ ip neigh show 192.0.2.100
192.0.2.100 dev eth0 lladdr 00:00:5e:00:53:12 STALE
```

`lladdr` 뒤의 MAC 주소가 `web-01`의 주소에서 `web-02`의 주소로 바뀌었습니다.

리눅스는 `arp_accept`가 기본값 0이어도 gratuitous ARP를 받으면 기존 항목을 갱신합니다. 브로드캐스트로 받은 요청이라 상태는 `STALE`로 바뀝니다.

## nginx만 멈춰도 백업이 VIP를 넘겨받습니다

`web-01`에서 nginx만 멈추면 keepalived는 계속 광고를 보냅니다. 설정의 `chk_web`이 이 경우를 맡습니다.

앞의 설정에서 `chk_web`은 2초마다 `curl`로 웹 서버에 요청을 보냅니다. 두 번 연속 실패하면 keepalived가 우선순위를 60만큼 낮춥니다. `web-01`의 우선순위는 `150 - 60 = 90`으로 `web-02`의 100보다 낮아집니다.

`web-01`에서 nginx를 멈춘 뒤 두 서버에서 `journalctl -u keepalived -o cat`을 실행합니다. keepalived v2.4.3 소스의 로그 문구에 맞춘 예시입니다. 구분하기 쉽도록 줄 앞에 서버 이름을 붙였습니다.

```text
web-01: Script `chk_web` now returning 7
web-01: VRRP_Script(chk_web) failed (exited with status 7)
web-01: (VI_1) Changing effective priority from 150 to 90
web-02: (VI_1) received lower priority (90) advert from 192.0.2.11 - discarding
...
web-02: (VI_1) Entering MASTER STATE
web-01: (VI_1) Master received advert from 192.0.2.12 with higher priority 100, ours 90
web-01: (VI_1) Entering BACKUP STATE
```

첫 줄의 7은 `curl`이 연결에 실패했을 때의 종료 코드입니다. `web-02`는 우선순위가 낮은 광고를 무시하므로 타이머가 끝나면 마스터가 됩니다. `web-01`은 우선순위가 더 높은 `web-02`의 광고를 받고 백업으로 돌아갑니다.

## 광고가 막히면 둘 다 마스터가 됩니다

`web-02`의 방화벽이 IP 프로토콜 112번을 막으면 keepalived가 광고를 받지 못합니다. 3.61초 뒤 `web-02`도 마스터가 되어 같은 VIP를 사용합니다.

두 서버는 번갈아 gratuitous ARP를 보내고 ARP 요청에도 둘 다 답합니다. 같은 망의 장비에서 이웃 테이블을 보면 VIP 항목에 두 MAC 주소가 번갈아 나타납니다. 이때 기존 연결이 끊길 수 있습니다.

```compare
title: web-02가 광고를 받을 때와 못 받을 때
panels:
  - t: 광고가 도착함
    tone: green
    steps:
      - "web-01 | MASTER, VIP 있음"
      - "web-02 | BACKUP, 타이머를 계속 다시 맞춤"
    note: VIP의 MAC 주소는 web-01 하나입니다.
  - t: 프로토콜 112가 막힘
    tone: red
    steps:
      - "web-01 | MASTER, VIP 있음"
      - "web-02 | 3.61초 뒤 MASTER, VIP 있음"
    note: 이웃 테이블의 MAC 주소가 두 서버 사이를 오갑니다.
```

두 서버에서 keepalived 로그와 `ip -4 addr show dev eth0` 출력을 확인합니다. 양쪽 모두 로그에 `Entering MASTER STATE`가 있고 같은 VIP가 보이면 둘 다 마스터입니다.

`web-02`에서 앞의 `tcpdump` 명령을 다시 실행합니다. 리눅스에서 tcpdump는 들어오는 패킷을 방화벽보다 앞에서 잡습니다. `192.0.2.11`의 광고가 보이는데도 `web-02`가 마스터라면 `web-02`의 방화벽이 광고를 막고 있습니다. 광고가 보이지 않으면 `web-01`의 방화벽과 스위치를 확인합니다.

두 서버의 방화벽에서 `224.0.0.18`로 오는 IP 프로토콜 112번 패킷을 허용합니다. `web-01`의 광고가 다시 도착하면 `web-02`는 상대의 우선순위가 150으로 더 높아 VIP를 제거합니다. 이때 로그에 `Entering BACKUP STATE`가 남습니다.

> [!WARNING]
> 스위치가 멀티캐스트 패킷을 걸러 광고가 도착하지 않아도 같은 일이 생깁니다. 멀티캐스트를 쓸 수 없는 망에서는 `unicast_peer`에 상대 서버 주소를 지정해 광고를 직접 보냅니다.
