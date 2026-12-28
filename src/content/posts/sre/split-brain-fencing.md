---
title: "주 서버를 바꿨는데 옛 주 서버는 왜 계속 쓰기를 받을까"
description: "PostgreSQL 복제본을 승격하고 DNS를 바꿔도 옛 주 서버가 쓰기를 받는 이유와, 승격 전에 옛 주 서버를 바깥에서 막는 펜싱을 확인합니다."
category: sre
level: 3
date: 2026-12-28
checked: 2026-12-28
tldr:
  - "복제본을 승격하고 DNS를 바꿔도 옛 PostgreSQL 주 서버는 멈추지 않습니다. 이미 열린 연결과 옛 DNS 응답을 쓰는 클라이언트의 쓰기를 계속 받을 수 있습니다."
  - "과반수 투표(쿼럼)는 새 주인을 누가 맡을지 정할 뿐입니다. 옛 주 서버는 전원, 네트워크, 저장소처럼 그 서버 바깥에서 막아야 하고, 이 일을 펜싱이라고 합니다."
  - "Pacemaker는 fencing-enabled가 기본값 true일 때 펜싱 장치가 하나도 없으면 자원을 시작하지 않습니다. 두 노드 클러스터는 two_node나 qdevice로 쿼럼을 맞추고, 펜싱 장치는 따로 둡니다."
tags: [split brain, 펜싱, STONITH, Pacemaker, corosync, PostgreSQL]
needs: [etcd-quorum, vrrp-vip, sentinel-votes]
next: [failover-data-loss, redis-unlock]
sources:
  - { t: "ClickHouse, 살아 있을지 모르는 PostgreSQL 주 서버를 펜싱하기(2026-11-04)", u: "https://clickhouse.com/blog/fencing-a-postgres-primary-that-might-still-be-alive" }
  - { t: "Pacemaker Explained 3.0, 8장 Fencing", u: "https://clusterlabs.org/projects/pacemaker/doc/3.0/Pacemaker_Explained/html/fencing.html" }
  - { t: "Pacemaker Explained 3.0, fencing-enabled와 no-quorum-policy", u: "https://clusterlabs.org/projects/pacemaker/doc/3.0/Pacemaker_Explained/html/cluster-options.html" }
  - { t: "corosync v3.2.0, votequorum(5)의 two_node", u: "https://github.com/corosync/corosync/blob/v3.2.0/man/votequorum.5" }
  - { t: "corosync-qdevice v3.0.5, corosync-qdevice(8)의 ffsplit", u: "https://github.com/corosync/corosync-qdevice/blob/v3.0.5/man/corosync-qdevice.8" }
---

주문 데이터베이스의 PostgreSQL 주 서버 `db-01`이 감시 서버의 확인에 답하지 않습니다. 장애 조치 도구가 복제본 `db-02`를 새 주 서버로 올리고 DNS 이름 `db.example.com`도 `db-02`로 바꿉니다. 그런데 몇 분 뒤 `db-01`에도 새 주문이 쌓여 있습니다. 두 서버가 서로 다른 주문을 받았습니다.

## 두 서버가 모두 주 서버라고 답합니다

복제본은 주 서버의 변경 기록(WAL)을 받아 재생하는 동안 복구(recovery) 상태에 있습니다. [`pg_is_in_recovery()`](https://www.postgresql.org/docs/19/functions-admin.html)가 `t`면 복제본이고, `f`면 쓰기를 받는 주 서버입니다.

두 서버에 모두 접속되는 관리 서버에서 차례로 묻습니다. `-At`는 값만 찍습니다. 출력은 PostgreSQL 19 문서의 반환값 형식을 따른 예시입니다.

```console
$ psql -X -At -h db-01.example.com -U app -d shop -c 'SELECT pg_is_in_recovery()'
f
$ psql -X -At -h db-02.example.com -U app -d shop -c 'SELECT pg_is_in_recovery()'
f
```

둘 다 `f`입니다. 두 쪽이 서로를 못 보는 동안 각자 주인으로 동작하는 이 상태를 **split brain**이라고 합니다.

같은 관리 서버에서 `db-01`에 아직 붙어 있는 `app` 계정의 연결을 셉니다. 내 접속은 `pg_backend_pid()`로 뺍니다. 앱 서버 두 대가 연결 10개짜리 풀을 하나씩 쓴다면 `2 × 10 = 20`이 나옵니다. [`pg_stat_activity`](https://www.postgresql.org/docs/19/monitoring-stats.html#MONITORING-PG-STAT-ACTIVITY-VIEW)의 형식을 따른 예시입니다.

```console
$ psql -X -At -h db-01.example.com -U app -d shop -c "
  SELECT count(*) FROM pg_stat_activity
  WHERE backend_type = 'client backend' AND usename = 'app'
    AND pid <> pg_backend_pid()"
20
```

## 승격과 DNS 변경은 옛 주 서버에 닿지 않습니다

ClickHouse가 2026년 11월에 공개한 [관리형 PostgreSQL 운영 글](https://clickhouse.com/blog/fencing-a-postgres-primary-that-might-still-be-alive)이 이 장면을 다룹니다. 승격은 복제본에서 `pg_promote()`를 실행하고 DNS 레코드를 새 주 서버로 바꾸는 두 단계입니다. 둘 다 옛 주 서버에는 아무 명령도 보내지 않습니다.

클라이언트는 DNS 응답을 [TTL](/posts/dns-ttl/) 동안 다시 쓰므로 그사이 새 연결도 옛 주소로 갈 수 있습니다. 앞에서 센 20개처럼 이미 열린 연결은 DNS를 다시 묻지 않고 그대로 `db-01`에 씁니다. 그래서 이 운영 글의 서비스는 승격하기 전에 옛 주 서버부터 막으려고 합니다.

## 쿼럼은 새 주인을 고를 뿐입니다

[etcd](/posts/etcd-quorum/)와 [Redis Sentinel](/posts/sentinel-votes/)은 과반수 투표로 새 주인을 고릅니다. 과반수는 한 번에 한쪽에만 생기므로 새 주인이 둘 뽑히지는 않습니다. 남는 문제는 옛 주인입니다.

etcd의 옛 리더는 쓰기마다 과반수의 기록이 필요해서 혼자 남으면 쓰기를 확정하지 못합니다. 비동기 복제의 PostgreSQL 주 서버는 커밋할 때 누구에게도 묻지 않습니다. 그만 쓰라는 명령도 서버가 멈췄거나 망이 끊겼다면 닿지 않습니다.

그래서 [Pacemaker 문서](https://clusterlabs.org/projects/pacemaker/doc/3.0/Pacemaker_Explained/html/fencing.html)는 펜싱 장치가 대상 노드의 정상 동작에 기대면 안 된다고 합니다. SSH로 들어가 종료 명령을 내리는 장치는 운영에 쓰지 말라고 합니다.

```compare
title: 과반수 투표와 펜싱이 맡는 일
panels:
  - t: 쿼럼
    tone: blue
    steps:
      - 표를 셈 | 서로 연락이 닿는 노드끼리
      - 새 주인 결정 | 과반수를 얻은 한쪽
      - 옛 주인 | 연락이 끊겨 결과를 모름
    note: 쓰기마다 과반수를 묻는 시스템만 옛 주인이 스스로 멈춥니다.
  - t: 펜싱
    tone: green
    steps:
      - 바깥에서 막음 | 전원, 네트워크, 저장소
      - 성공 확인 | 장치나 API가 끝났다고 답함
      - 승격 | 그다음에 새 주인을 올림
    note: 옛 주인이 응답하지 않아도 동작해야 합니다.
```

## 막는 쪽은 옛 주 서버 바깥에 있습니다

펜싱은 노드가 더는 자원을 돌리지 못하게 만드는 일입니다. 가장 흔한 방법이 전원을 끄는 것이라 펜싱을 STONITH(Shoot The Other Node In The Head)라고도 부릅니다.

| 방법 | 누가 막는가 | 이미 열린 연결 | 조건 |
| --- | --- | --- | --- |
| 전원 끄기(STONITH) | IPMI, 전원 분배기, 하이퍼바이저 | 서버가 꺼져 끊김 | 장치 하나는 노드와 전원을 따로 씀 |
| 네트워크 끊기 | 호스트, 클라우드 API | 인터페이스가 사라져 끊김 | 호스트나 API가 응답해야 함 |
| 저장소 쪽 차단 | 공유 디스크, SCSI 예약 | 디스크 쓰기가 거절됨 | 데이터가 공유 저장소에 있을 때만 |

노드 보드에 붙은 IPMI는 노드와 전원을 같이 써서 정전 때 함께 꺼집니다. 저장소가 순번으로 옛 쓰기를 거절하는 펜싱 토큰은 [Redis 락 글](/posts/redis-unlock/)에서 다룹니다.

PostgreSQL 안에서 막는 두 방법은 부족합니다. `pg_hba.conf`의 규칙은 [접속을 시도할 때](https://www.postgresql.org/docs/19/auth-pg-hba-conf.html)만 검사하므로 열린 세션은 그대로입니다. 서버를 멈춰도 자동 시작 설정이 있으면 재부팅 뒤 다시 뜹니다. 둘 다 그 VM에 SSH로 들어갈 수 있어야 합니다.

그래서 이 운영 글의 서비스는 네트워크를 바깥에서 끊습니다. 베어메탈에서는 호스트가 VM의 [veth](https://man7.org/linux/man-pages/man4/veth.4.html) 한쪽을 내립니다. AWS에서는 사용자 트래픽을 실은 보조 NIC를 떼고, GCP에서는 Dynamic NIC를 지웁니다. 보안 그룹이나 방화벽 규칙은 이미 추적 중인 연결을 남겨서 쓰지 않았습니다.

## 두 노드 Pacemaker는 양쪽 모두 쿼럼을 가집니다

Pacemaker는 노드 사이 통신과 투표를 corosync에 맡깁니다. 두 대가 한 표씩이면 과반수는 2라서 한 대만 꺼져도 클러스터가 멈춥니다. [votequorum(5)](https://github.com/corosync/corosync/blob/v3.2.0/man/votequorum.5)의 `two_node: 1`은 쿼럼을 1로 낮춥니다. 함께 켜지는 `wait_for_all` 때문에 처음 시작할 때는 두 노드가 한 번은 함께 보여야 합니다.

두 노드의 `/etc/corosync/corosync.conf`에서 해당 부분입니다.

```text
quorum {
    provider: corosync_votequorum
    two_node: 1
}
```

두 노드 사이 회선만 끊겼을 때 `db-01`에서 투표 상태를 봅니다. corosync v3.2.0 [`corosync-quorumtool` 소스](https://github.com/corosync/corosync/blob/v3.2.0/tools/corosync-quorumtool.c#L671-L716)의 출력 형식에 이 상황의 값을 넣은 예시입니다.

```console
$ sudo corosync-quorumtool -s
Quorum information
------------------
...
Quorate:          Yes

Votequorum information
----------------------
Expected votes:   2
Highest expected: 2
Total votes:      1
Quorum:           1
Flags:            2Node Quorate WaitForAll
...
```

표는 1개뿐인데 `Quorum`도 1이라 `Quorate`입니다. `db-02`도 같습니다. corosync [소스의 주석](https://github.com/corosync/corosync/blob/v3.2.0/exec/votequorum.c#L998-L1007)대로 이때 두 노드는 서로를 펜싱하려 하고, 살아남은 한쪽만 자원을 돌립니다.

동시에 서로의 전원을 끄면 둘 다 꺼질 수 있습니다. 장치마다 `pcmk_delay_base`를 다르게 주면 지연이 짧은 장치로 펜싱되는 노드가 집니다. 아래 그림은 `db-01`을 끄는 장치에만 10초를 준 경우입니다.

```seq
title: 회선이 끊긴 두 노드가 서로를 펜싱할 때
actors: [db-01, db-01의 IPMI, db-02의 IPMI, db-02]
msgs:
  - { from: db-01, to: db-02의 IPMI, t: db-02 전원 끄기, d: 지연 없음, tone: blue }
  - { note: 10초 기다림, at: db-02, tone: orange }
  - { from: db-02의 IPMI, to: db-02, t: 전원 차단, tone: red }
  - { from: db-02, to: db-01의 IPMI, t: db-01 전원 끄기, lost: true, tone: red }
  - { note: 자원을 계속 돌림, at: db-01, tone: green }
foot: db-02의 요청은 10초 지연이 끝나기 전에 전원이 꺼져 보내지지 않습니다.
```

세 번째 서버의 `corosync-qnetd`가 한 표를 더하는 qdevice도 있습니다. 기본 알고리즘 ffsplit은 활성 노드가 많은 쪽에 표를 주고, 같으면 점수와 `tie_breaker` 등으로 고릅니다. `two_node`와 qdevice를 함께 설정하면 corosync는 [설정 오류](https://github.com/corosync/corosync/blob/v3.2.0/exec/votequorum.c#L1333-L1340)로 봅니다. 표를 받지 못한 쪽에서는 같은 명령이 이렇게 보입니다(같은 소스 형식).

```console
$ sudo corosync-quorumtool -s
...
Expected votes:   3
Highest expected: 3
Total votes:      1
Quorum:           2 Activity blocked
...
```

쿼럼을 잃은 쪽의 Pacemaker는 기본값 `no-quorum-policy=stop`대로 자원을 멈춥니다. 노드가 멈춰 있으면 이것도 일어나지 않으니 qdevice를 써도 펜싱 장치는 따로 둡니다.

## 펜싱 장치가 없으면 자원을 시작하지 않습니다

Pacemaker 3.0.2부터 펜싱을 켜는 클러스터 속성은 `fencing-enabled`입니다. 옛 이름 `stonith-enabled`도 아직 읽지만 3.0.3 [소스](https://github.com/ClusterLabs/pacemaker/blob/Pacemaker-3.0.3/lib/common/options.c#L1340-L1350)는 없어질 이름이라고 경고합니다. 기본값 true에서는 펜싱 장치가 하나 이상 있어야 자원이 돕니다. false로 바꾸면 응답 없는 노드를 자원이 없는 노드로 여기고 바로 복구한다고 [문서](https://clusterlabs.org/projects/pacemaker/doc/3.0/Pacemaker_Explained/html/cluster-options.html)가 경고합니다.

펜싱 장치가 없는 클러스터의 노드에서 설정을 검사합니다. 출력은 Pacemaker 3.0.3의 [오류 문구](https://github.com/ClusterLabs/pacemaker/blob/Pacemaker-3.0.3/lib/pengine/unpack.c#L887-L903)와 [`crm_verify`의 출력 방식](https://github.com/ClusterLabs/pacemaker/blob/Pacemaker-3.0.3/tools/crm_verify.c#L124-L138)을 따른 예시입니다.

```console
$ sudo crm_verify -L -V
error: Resource start-up disabled since no fencing resources have been defined. ...
error: CIB did not pass schema validation
Configuration invalid
```

시험 클러스터의 `db-01`에서 지금 설정을 작업 폴더에 저장하고 장치를 만듭니다. IPMI는 클러스터 통신과 다른 관리망에 둡니다. `/etc/cluster/ipmi-pass.sh`는 IPMI 비밀번호를 출력하는 root 전용 스크립트로, 두 노드에 미리 둡니다. `fence-db-01`에만 10초 지연을 주어 경주에서 `db-01`이 이기게 합니다. 매개변수 이름은 fence-agents 4.17.0의 것이니 설치된 판에서는 `pcs stonith describe fence_ipmilan`으로 먼저 확인합니다.

```bash
work=$(mktemp -d /tmp/fence.XXXXXXXX) && cd "$work" &&
sudo pcs cluster cib "$work/cib-before.xml" &&
sudo pcs stonith create fence-db-01 fence_ipmilan ip=192.0.2.21 username=fencing \
  password_script=/etc/cluster/ipmi-pass.sh lanplus=1 pcmk_host_list=db-01 \
  pcmk_delay_base=10s &&
sudo pcs stonith create fence-db-02 fence_ipmilan ip=192.0.2.22 username=fencing \
  password_script=/etc/cluster/ipmi-pass.sh lanplus=1 pcmk_host_list=db-02
```

같은 노드에서 `sudo crm_verify -L -V`를 다시 실행합니다. 오류와 경고가 없으면 아무것도 찍지 않습니다.

장치가 실제로 노드를 끄는지는 대기 노드부터 확인합니다. `db-01`에서 `db-02`를 펜싱합니다. `pcs stonith fence`는 `--off`를 주지 않으면 재부팅합니다. 출력은 pcs 0.12.4 [소스의 성공 문구](https://github.com/ClusterLabs/pcs/blob/v0.12.4/pcs/stonith.py#L305-L325)입니다.

```console
$ sudo pcs stonith fence db-02
Node: db-02 fenced
```

`db-02`가 다시 켜져 클러스터에 붙으면 `sudo corosync-quorumtool -s`의 `Total votes`가 2로 돌아옵니다. 장치를 지우려면 `sudo pcs stonith delete fence-db-01 fence-db-02`를 실행합니다. 지연만 빼려면 `sudo pcs stonith update fence-db-01 pcmk_delay_base=`처럼 값을 비웁니다. 저장한 `cib-before.xml`은 바뀐 곳을 견줄 때 쓰고, 끝나면 `cd / && rm -r -- "$work"`로 지웁니다.

## 모든 펜싱이 실패하면 고를 것이 남습니다

이 운영 글의 서비스는 여러 펜싱을 동시에 시도하고, 모두 실패해도 승격합니다. 주 서버 없이 사람을 기다리는 대신 가용성을 고른 fail-open 설계라고 밝혔습니다.

Pacemaker의 기본값은 반대쪽입니다. `requires=fencing`인 자원은 실패했거나 상태를 모르는 노드가 펜싱된 뒤에만 시작합니다. 장치가 닿지 않으면 사람이 그 노드의 전원이 꺼졌는지 직접 확인하고 `sudo pcs stonith confirm db-01`로 알립니다. 실제로 켜져 있는데 이 명령을 쓰면 데이터가 깨질 수 있다고 pcs 매뉴얼이 경고합니다.

> [!WARNING]
> 펜싱 장치는 격리된 시험 클러스터에서 먼저 시험합니다. 운영에서는 대기 노드부터 펜싱해 보고, 주 서버를 펜싱하는 시험은 장애 조치까지 일어나도 되는 점검 시간에 합니다.
