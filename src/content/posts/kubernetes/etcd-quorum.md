---
title: "etcd는 왜 3대 아니면 5대일까"
description: "etcd 서버 한 대를 점검하는 동안 다른 한 대가 고장 나면, 네 대로도 부족합니다."
category: kubernetes
level: 3
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "etcd는 투표권이 있는 멤버의 과반수가 서로 통신하며 같은 변경을 기록해야 쓰기를 확정합니다."
  - "3대와 4대는 한 대까지, 5대는 두 대까지 멈춰도 과반수가 남습니다."
  - "7대는 세 대의 고장까지 견디지만 복제할 곳이 늘어 쓰기가 느려질 수 있습니다."
tags: [etcd, Raft, 쿼럼, 과반수, 쿠버네티스, fsync]
needs: []
next: [etcd-mvcc, page-cache-fsync, backup-restore]
sources:
  - { t: "etcd 3.7 FAQ, 멤버 수와 장애 허용 범위, 디스크 지연", u: "https://etcd.io/docs/v3.7/faq/" }
  - { t: "etcd 3.7, 쿠버네티스에서 멤버 목록 확인하기", u: "https://etcd.io/docs/v3.7/op-guide/kubernetes/" }
  - { t: "etcd 3.7, 스냅샷을 요청할 멤버 지정하기", u: "https://etcd.io/docs/v3.7/tasks/operator/how-to-save-database/" }
  - { t: "Prometheus, histogram_quantile로 백분위수 구하기", u: "https://prometheus.io/docs/prometheus/3.17/querying/functions/#histogram_quantile" }
  - { t: "쿠버네티스 공식 문서, etcd 장애와 백업", u: "https://kubernetes.io/docs/tasks/administer-cluster/configure-upgrade-etcd/" }
---

쿠버네티스 설정을 보관하는 etcd 서버가 세 대 있습니다. 한 대를 점검하는 동안 또 한 대가 고장 날까 봐 네 대로 늘렸습니다. 그런데 두 대가 멈추자 남은 두 대로는 새 설정을 저장할 수 없습니다.

## 몇 대가 동의해야 할까

네 번째 서버를 넣기 전으로 돌아가 봅니다. etcd에서 한 묶음으로 일하는 서버들을 클러스터라고 합니다. 여기에 속한 서버 한 대가 멤버입니다.

etcd에 명령을 보내는 도구가 `etcdctl`입니다. 여기서는 etcd 3.7에 접속할 수 있는 관리 서버에서 `etcdctl` 3.7을 씁니다. 멤버 목록 조회와 백업 권한이 있는 계정의 인증서와 개인 키를 준비합니다.

예시 주소는 멤버 한 대의 접속 주소로 바꿉니다. 호스트 이름은 서버 인증서와 일치해야 합니다. 파일 경로는 차례로 서버를 검증할 CA 인증서, 클라이언트 인증서, 개인 키에 맞춥니다.

관리 서버의 새 Bash 셸에서 [접속 정보](https://raw.githubusercontent.com/etcd-io/etcd/v3.7.5/etcdctl/README.md)를 설정합니다. 명령에 주소를 직접 지정하므로 `unset`으로 기존 주소 설정을 풉니다.

```bash
unset ETCDCTL_ENDPOINTS
endpoint=https://etcd-0.example.com:2379
export ETCDCTL_CACERT="$HOME/etcd/ca.crt"
export ETCDCTL_CERT="$HOME/etcd/client.crt"
export ETCDCTL_KEY="$HOME/etcd/client.key"
```

관리 서버의 같은 셸에서 멤버 목록을 봅니다. etcdctl 3.7은 [표의 세로줄](https://github.com/olekukonko/tablewriter/blob/v1.1.4/README.md#default)을 `|`가 아닌 `│`로 그립니다. 그래서 `awk`로 이 문자를 기준으로 나눠 이름과 맨 끝 열만 고릅니다. 출력은 etcd 공식 문서의 표에서 같은 열을 고른 것입니다.

```console
$ etcdctl --endpoints="$endpoint" member list -w table |
  awk -F'│' 'NF>1 {print "|"$4"|"$7"|"}'
|  NAME  | IS LEARNER |
| etcd-2 |      false |
| etcd-0 |      false |
| etcd-1 |      false |
```

`IS LEARNER`가 `true`인 멤버는 데이터를 복사해 오지만 아직 투표권이 없습니다. 여기서는 세 대 모두 `false`라서 한 표씩 갖습니다. 앞으로는 투표권이 있는 멤버만 셉니다.

etcd 멤버들은 [Raft](https://raft.github.io/raft.pdf)라는 방식으로 변경 순서에 합의합니다. 쓰기를 확정하려면 **투표권이 있는 멤버의 과반수**가 같은 내용을 기록해야 합니다. 합의에 필요한 최소 멤버 수를 쿼럼(quorum)이라고 합니다.

| 투표권이 있는 멤버 수 | 쿼럼 | 남은 멤버가 서로 통신할 때 멈춰도 되는 수 |
| --- | --- | --- |
| 3대 | 2대 | 1대 |
| 4대 | 3대 | 1대 |
| 5대 | 3대 | 2대 |
| 6대 | 4대 | 2대 |
| 7대 | 4대 | 3대 |

과반수는 클러스터에 등록된 멤버의 절반을 넘어야 합니다. 서버를 꺼도 멤버 목록에는 그대로 남습니다. 네 대 중 두 대를 껐다면 남은 두 대는 딱 절반입니다. 세 대로 운영할 때보다 서버를 한 대 더 들였는데, 쿼럼도 두 대에서 세 대로 늘었습니다. 그래서 [etcd FAQ](https://etcd.io/docs/v3.7/faq/)는 고장 난 멤버를 바꿀 때 먼저 목록에서 지우고(`member remove`) 새 멤버를 넣으라고 권합니다.

네 대에서 다섯 대로 늘릴 때는 쿼럼이 세 대 그대로입니다. 이때 비로소 한 대를 점검하면서 다른 한 대의 고장까지 견딜 수 있습니다.

세 대의 고장까지 견디려면 일곱 대가 필요합니다. 다섯 대일 때는 한 대가 나머지 네 대에 변경을 보냅니다. 일곱 대일 때는 여섯 대에 보내야 합니다. 쿼럼도 네 대로 커져 쓰기가 느려질 수 있습니다. 그래서 두 대의 고장까지 견디면 충분할 때는 보통 다섯 대에서 멈춥니다.

## 세 번째 멤버를 기다리지 않습니다

etcd 서버가 세 대일 때 웹 파드를 두 개에서 세 개로 늘려 봅니다. 요청을 받은 쿠버네티스 API 서버는 먼저 ‘웹 파드를 세 개로 유지하라’는 설정을 etcd에 씁니다.

etcd 멤버 세 대를 A, B, C라고 부르겠습니다. 셋은 변경 순서를 정할 리더 한 대를 뽑습니다. 여기서는 A가 리더입니다.

각 멤버는 변경 내용을 순서대로 적어 둡니다. 이 기록을 로그라고 합니다. A는 파드 수를 3으로 바꾸라는 요청을 로그에 적고 B와 C에도 보냅니다.

```seq
title: 세 대 중 A와 B가 기록하면 C를 기다리지 않습니다
actors: [API 서버, 리더 A, B, C]
msgs:
  - { from: API 서버, to: 리더 A, t: 파드 수를 3으로 }
  - { from: 리더 A, to: B, t: 로그 복제 }
  - { from: 리더 A, to: C, t: 로그 복제, lost: true, tone: red }
  - { from: B, to: 리더 A, t: 기록 완료, dash: true }
  - { note: A와 B로 과반수, at: 리더 A, tone: blue }
  - { note: 변경 확정 후 적용, at: 리더 A, tone: green }
  - { from: 리더 A, to: API 서버, t: 저장 성공, tone: green }
```

리더 자신도 한 대로 칩니다. 그래서 A는 B의 답 하나만 받아도 변경을 확정할 수 있습니다. 여기서 성공했다는 말은 원하는 파드 수가 저장됐다는 뜻입니다. 세 번째 파드가 실제로 뜨기까지는 시간이 더 걸립니다.

## 방금 성공한 쓰기는 어떻게 될까

A가 저장에 성공했다고 답한 직후에 네트워크가 둘로 갈라졌다고 해 봅니다. A만 혼자 떨어지고 B와 C는 서로 통신할 수 있습니다. 그런데 B에는 파드 수를 3으로 바꾼 기록이 있고 C에는 아직 없습니다. C가 새 리더가 되면 다시 2로 돌아가지 않을까요?

리더를 뽑을 때도 과반수가 필요합니다. C가 자신에게 한 표를 줘도 B의 표가 있어야 합니다. B는 자기보다 로그가 뒤처진 C에게 표를 주지 않습니다. 반대로 B는 C의 표를 받아 리더가 될 수 있습니다.

처음에 변경을 기록한 두 대는 A와 B입니다. 이번에 리더를 뽑는 두 대는 B와 C입니다. **두 번 다 B가 끼어 있습니다.** 세 대 중에서 두 대씩 두 번 고르면 적어도 한 대는 겹칩니다. 다섯 대 중에서 세 대씩 골라도 마찬가지입니다.

혼자 남은 A는 자신이 여전히 리더라고 생각하는 동안에도 새 쓰기를 확정할 수 없습니다. 양쪽이 각자 다른 값을 저장하고 둘 다 성공이라고 답할 수 없는 이유입니다.

## 읽을 때도 과반수가 필요할까

B가 새 리더로 뽑힌 뒤 파드 수를 4로 늘려 봅니다. B와 C가 이 변경을 확정해도 A는 그 사실을 모릅니다. 이때 A가 파드 수를 3이라고 답하면 틀린 답이 됩니다.

etcd는 [기본 설정](https://etcd.io/docs/v3.7/learning/api_guarantees/)에서 값을 읽을 때도 과반수와 연락해 최신 값을 확인합니다. 그래서 혼자 남은 A는 이 방식으로는 답할 수 없습니다.

이전 값이라도 괜찮다면 `serializable` 방식으로 읽을 수 있습니다. 이때는 요청을 받은 멤버가 자기에게 있는 값으로 답합니다. A에서는 3이 나옵니다.

이제 B까지 꺼져서 A와 C가 한 대씩 따로 남으면 어느 쪽도 과반수가 안 됩니다. 이때도 이미 떠 있는 웹 파드는 계속 응답할 수 있습니다. 웹 페이지를 열 때마다 etcd에서 파드 수를 읽어 올 필요는 없으니까요.

문제는 웹 파드가 돌던 서버까지 꺼졌을 때입니다. 쿠버네티스가 새 파드를 다른 서버에 배치하려면 그 결정을 etcd에 써야 합니다. 그래서 다른 서버에 자리가 넉넉해도 파드를 새로 띄울 수 없습니다.

## 데이터센터 두 곳에 반씩 두면 어떨까

etcd 네 대를 데이터센터 두 곳에 두 대씩 나눠 봅니다. 센터 사이의 회선이 끊기면 양쪽 다 쓰기가 막힙니다. 다섯 대를 세 대와 두 대로 나누면 세 대가 있는 쪽은 계속 쓸 수 있습니다. 다만 그쪽 센터가 통째로 정전되면 남은 두 대로는 부족합니다.

어느 센터가 멈춰도 계속 쓸 수 있는지 확인하는 방법은 간단합니다. 멤버가 가장 많은 센터를 빼고 남은 멤버를 세어 봅니다.

```map
title: 다섯 대 중 1센터의 두 대가 멈춰도 세 대가 서로 통신합니다
size: [10, 5.4]
groups:
  - { t: 1센터 정전, x: 0, y: 0, w: 2.8, h: 5.4, tone: red }
  - { t: 2센터, x: 3.3, y: 0, w: 2.8, h: 5.4, tone: green }
  - { t: 3센터, x: 7.2, y: 0, w: 2.8, h: 5.4, tone: green }
nodes:
  - { id: a, x: 0.4, y: 1, w: 2, h: 1.5, t: A, d: 꺼짐, tone: red }
  - { id: b, x: 0.4, y: 3.4, w: 2, h: 1.5, t: B, d: 꺼짐, tone: red }
  - { id: c, x: 3.7, y: 1, w: 2, h: 1.5, t: C, tone: green }
  - { id: d, x: 3.7, y: 3.4, w: 2, h: 1.5, t: D, tone: green }
  - { id: e, x: 7.6, y: 2.2, w: 2, h: 1.5, t: E, tone: green }
edges:
  - { from: c, to: d, plain: true, tone: green }
  - { from: c, to: e, plain: true, tone: green }
  - { from: d, to: e, plain: true, tone: green }
```

이 배치라면 어느 한 센터가 빠져도 세 대 이상 남습니다. 남은 두 센터가 서로 통신할 수 있으면 과반수를 채웁니다. 대신 평소에도 쓰기 한 번에 다른 센터의 답이 적어도 하나 필요합니다. 센터 사이를 오가는 시간이 길면 그만큼 쓰기도 느려집니다.

## 리더가 자주 바뀌면 디스크도 봅니다

회선이 멀쩡해도 리더가 자주 바뀔 때가 있습니다. 리더가 다른 멤버에게 주기적으로 보내는 신호를 하트비트(heartbeat)라고 합니다. etcd [3.6](https://etcd.io/docs/v3.6/tuning/)과 [3.7](https://etcd.io/docs/v3.7/tuning/)에서 기본 간격은 100ms입니다. 신호가 끊기면 다른 멤버들은 얼마간 기다렸다가 선거를 시작합니다. 이때 기준이 되는 시간(election timeout)의 기본값은 1,000ms입니다.

리더가 로그를 디스크에 쓰느라 하트비트를 제때 보내지 못할 수도 있습니다. 이 지연이 길어지면 리더가 꺼졌을 때처럼 선거가 시작됩니다. 선거가 끝날 때까지 쓰기도 잠시 멈춥니다.

`fsync`는 파일에 쓴 내용이 디스크에 기록될 때까지 기다리는 함수입니다. [`etcd_disk_wal_fsync_duration_seconds`](https://etcd.io/docs/v3.7/metrics/)는 로그를 쓸 때 `fsync`에 걸린 시간을 초 단위로 잽니다. 시간 구간별로 횟수를 세는 히스토그램입니다.

걸린 시간을 짧은 순으로 줄 세웠을 때 99% 지점이 p99입니다. etcd 공식 문서는 **p99가 10ms 미만**인지 확인하라고 권합니다. 초 단위라면 0.01보다 작은지 봅니다.

Prometheus가 각 멤버의 지표를 따로 수집하는 환경에서 확인해 봅니다. 내 PC에서 Prometheus 조회 화면을 열고 리더가 바뀐 시각을 선택합니다. 그 시각은 [`etcd_server_leader_changes_seen_total`](https://etcd.io/docs/v3.7/metrics/)이 늘어난 때입니다. 다음 쿼리로 직전 5분간의 p99를 추정합니다.

```promql
histogram_quantile(0.99, rate(etcd_disk_wal_fsync_duration_seconds_bucket[5m]))
```

`rate`는 구간별 누적 횟수가 초당 얼마나 늘었는지 구합니다. `histogram_quantile`은 각 구간 안에서 측정값이 고르게 퍼졌다고 가정합니다. 결과에서 `instance`로 멤버를 구분합니다.

예를 들어 한 멤버의 측정값이 전부 [8ms 초과 16ms 이하 구간](https://raw.githubusercontent.com/etcd-io/etcd/v3.7.5/server/storage/wal/metrics.go)에 들었다고 해 봅니다. Prometheus 공식 문서의 계산법을 따르면 p99는 `8 + (16 - 8) × 0.99 = 15.92`ms입니다. 이 멤버의 결과는 초 단위로 `0.01592`입니다. 권장값을 넘었으니 그 시간대의 디스크 부하를 확인합니다.

## 다섯 대여도 백업은 따로 합니다

실수로 설정을 지우면 다른 멤버에서도 그 설정이 지워집니다. 그래서 지우기 전의 데이터를 따로 보관해야 합니다. 한 시점의 데이터를 담은 백업 파일을 스냅샷이라고 합니다.

> [!WARNING]
> 스냅샷에는 비밀번호 같은 정보도 들어갈 수 있으니 암호화해 보관합니다.

스냅샷은 멤버 한 대에만 요청합니다. `$HOME/backups`는 미리 준비한 암호화된 백업 폴더입니다. 관리 서버에서 앞서 접속 정보를 설정한 셸로 돌아갑니다. 매번 새 폴더를 만들어 그 안에 저장합니다. 폴더를 만들지 못하면 `cd`도 실행하지 않으니 거기서 멈춥니다. 아래는 [etcdctl 소스](https://raw.githubusercontent.com/etcd-io/etcd/v3.7.5/etcdctl/ctlv3/command/snapshot_command.go)에 나온 저장 성공 메시지입니다.

```console
$ work=$(mktemp -d "$HOME/backups/etcd.XXXXXXXX") && cd "$work"
$ etcdctl --endpoints="$endpoint" snapshot save snapshot.db
...
Snapshot saved at snapshot.db
...
```

같은 폴더에서 `etcdutl snapshot status snapshot.db -w table`을 실행해 파일이 온전한지 봅니다. [etcdutl v3.7.5](https://raw.githubusercontent.com/etcd-io/etcd/v3.7.5/etcdutl/etcdutl/snapshot_command.go)는 파일을 열어 해시와 revision, 키 개수를 보여 줍니다. 오류가 나면 그 파일은 복구에 쓰지 않습니다.
