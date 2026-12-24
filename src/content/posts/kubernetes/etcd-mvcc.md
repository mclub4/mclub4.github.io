---
title: "etcd는 왜 같은 키만 고쳐도 용량이 찰까"
description: "etcd에서 옛 값을 읽어 보고, compaction 뒤에도 DB 파일이 줄지 않는 이유를 살펴봅니다."
category: kubernetes
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "etcd에서 같은 키만 고쳐도 옛 값이 쌓여 DB 파일 크기가 한도에 이를 수 있습니다."
  - "compaction으로 생긴 빈자리가 많으면 멤버별로 defrag를 해서 DB 파일을 줄일 수 있습니다."
  - "멤버마다 새 값을 쓸 만큼 한도에 여유가 있고 NOSPACE만 남았을 때 알람을 풉니다."
tags: [etcd, MVCC, revision, compaction, defrag, NOSPACE]
needs: [etcd-quorum]
next: [etcd-watch, secret-encryption]
sources:
  - { t: "etcd 3.7, 이전 revision의 값 읽기", u: "https://etcd.io/docs/v3.7/dev-guide/interacting_v3/#read-past-version-of-keys" }
  - { t: "etcd 3.7, 기록 정리와 용량 초과 복구", u: "https://etcd.io/docs/v3.7/op-guide/maintenance/" }
  - { t: "etcd 3.7, 저장 용량의 기본 한도와 권장 상한", u: "https://etcd.io/docs/v3.7/dev-guide/limit/" }
  - { t: "etcd 3.7.5, physical 옵션이 기다리는 범위", u: "https://github.com/etcd-io/etcd/blob/v3.7.5/api/etcdserverpb/rpc.proto#L696-L699" }
  - { t: "etcdctl 3.7.5, 멤버별 DB 크기와 한도 표시", u: "https://raw.githubusercontent.com/etcd-io/etcd/v3.7.5/etcdctl/ctlv3/command/printer.go" }
---

쿠버네티스에서 웹 서버를 한 대 더 띄우려고 합니다. 지금 몇 대가 떠 있는지는 잘 보이는데 대수를 늘리면 오류가 납니다. `etcdserver: mvcc: database space exceeded`라고 뜹니다. 디스크에는 아직 자리가 넉넉합니다.

## 어디가 꽉 찼을까

쿠버네티스가 설정을 저장하는 곳이 etcd입니다. etcd는 서버 한 대(멤버)마다 데이터베이스(DB) 파일 크기에 따로 한도를 둡니다.

etcd와 관리 도구 `etcdctl`은 3.7.5를 씁니다. [앞 글](/posts/etcd-quorum/)처럼 멤버 한 대의 주소와 관리용 인증서, 개인 키를 준비합니다. 관리 서버의 새 Bash 셸에서 예시 주소와 경로를 바꿔 설정합니다.

```bash
unset ETCDCTL_ENDPOINTS
endpoint=https://etcd-0.example.com:2379
export ETCDCTL_CACERT="$HOME/etcd/ca.crt"
export ETCDCTL_CERT="$HOME/etcd/client.crt"
export ETCDCTL_KEY="$HOME/etcd/client.key"
```

관리 서버의 같은 셸에서 알람을 봅니다. etcd 공식 문서에 나온 출력입니다.

```console
$ etcdctl --endpoints="$endpoint" alarm list
memberID:13803658152347727308 alarm:NOSPACE
```

앞의 긴 숫자는 한도에 걸린 멤버의 번호입니다. 한 대만 한도에 걸려도 클러스터 전체에 `NOSPACE` 알람이 뜹니다. 이때는 값을 읽거나 지울 수 있지만 새로 쓰거나 고칠 수는 없습니다.

etcd의 `--quota-backend-bytes`로 이 한도를 정합니다. 기본값은 **2 GiB**입니다. 일반적인 환경에서 etcd가 권하는 최댓값은 8 GiB입니다.

웹 서버 대수를 바꿀 때는 같은 설정에서 숫자만 고칩니다. 새 설정을 추가하지 않아도 용량이 찰 수 있을까요?

## 새 값을 쓴 뒤에도 옛 값을 읽을 수 있습니다

Docker로 [실습용 컨테이너](https://etcd.io/docs/v3.7/op-guide/container/)를 따로 띄웁니다. 빈 저장소에서 시작해야 아래와 같은 번호가 나옵니다. 용량 변화를 보기 쉽게 [한 번에 정리할 기록 수](https://raw.githubusercontent.com/etcd-io/etcd/v3.7.5/server/embed/config.go)를 8개로 제한합니다.

내 PC의 새 Bash 셸에서 컨테이너 ID를 `lab`에 담습니다. `labctl`은 그 안에서 `etcdctl`을 실행하는 함수입니다.

```bash
lab=$(docker run -d --rm gcr.io/etcd-development/etcd:v3.7.5 \
  /usr/local/bin/etcd --compaction-batch-limit=8) || exit 1
labctl() { docker exec "$lab" /usr/local/bin/etcdctl "$@"; }
labctl endpoint health
```

[`is healthy`](https://raw.githubusercontent.com/etcd-io/etcd/v3.7.5/etcdctl/ctlv3/command/printer_simple.go)가 나오면 준비가 끝났습니다. 시작 중이라면 내 PC에서 마지막 줄만 다시 실행합니다.

`put`은 이름과 값을 짝지어 저장하고 `get`은 그 이름으로 값을 읽습니다. 이때 이름을 키라고 합니다.

내 PC의 같은 셸에서 키 두 개를 만든 뒤 첫 번째 키의 값만 바꿉니다. etcd 공식 문서의 예에서 처음 세 번의 쓰기와 `foo`의 조회 결과만 골랐습니다.

```console
$ labctl put foo bar
OK
$ labctl put foo1 bar1
OK
$ labctl put foo bar_new
OK
$ labctl get foo
foo
bar_new
$ labctl get --rev=3 foo
foo
bar
```

두 번 다 `foo`를 읽었습니다. 그냥 읽으면 방금 쓴 `bar_new`가 나오고, `--rev=3`을 붙이면 처음에 쓴 `bar`가 나옵니다.

etcd는 저장한 내용이 바뀔 때마다 번호를 하나씩 올립니다. 이 번호가 revision입니다. [빈 저장소의 revision](https://etcd.io/docs/v3.7/learning/data_model/)은 1입니다. 그래서 위의 `put` 세 번에 차례로 2, 3, 4가 붙습니다.

| revision | 방금 쓴 키 | 이때 `foo`를 읽으면 | 이때 `foo1`을 읽으면 |
| --- | --- | --- | --- |
| 2 | `foo` | `bar` | 아직 없음 |
| 3 | `foo1` | `bar` | `bar1` |
| 4 | `foo` | `bar_new` | `bar1` |

3번에서 바뀐 키는 `foo1`입니다. 그런데도 3번을 지정해 `foo`를 읽을 수 있습니다. **revision은 모든 키가 함께 쓰는 번호**이기 때문입니다.

etcd는 매번 표 한 줄을 통째로 복사하지 않습니다. 바뀐 키의 새 값만 번호와 함께 기록하고 옛 값은 남겨 둡니다. 이렇게 여러 버전을 두고 읽기와 쓰기를 함께 처리하는 방식을 MVCC라고 합니다. 같은 키만 계속 고쳐도 그 키의 옛 값들이 쌓입니다.

## 4번을 기준으로 정리하면 3번에 쓴 값도 사라질까

3번에 쓴 `bar1`은 남습니다. 4번 시점에도 `foo1`의 값은 여전히 `bar1`입니다. 이렇게 기준 시점의 값을 남기고 더는 필요 없는 기록을 지우는 작업이 compaction입니다.

내 PC에서 기록을 정리하고 4번과 3번을 읽어 봅니다. 공식 문서와 etcdctl 소스의 [성공 메시지](https://raw.githubusercontent.com/etcd-io/etcd/v3.7.5/etcdctl/ctlv3/command/compaction_command.go), [오류 문구](https://raw.githubusercontent.com/etcd-io/etcd/v3.7.5/api/v3rpc/rpctypes/error.go)를 따른 예시입니다.

```console
$ labctl compact 4
compacted revision 4
$ labctl get --rev=4 foo1
foo1
bar1
$ labctl get --rev=3 foo
...
Error: etcdserver: mvcc: required revision has been compacted
```

3번을 지정하면 오류가 납니다. 그래도 세 값 중 지워지는 건 `bar_new`로 바뀐 `bar`뿐입니다.

쿠버네티스 API 서버의 [정리 요청 간격](https://kubernetes.io/docs/reference/command-line-tools-reference/kube-apiserver/)(`--etcd-compaction-interval`)은 기본 5분입니다. API 서버는 [지난번에 확인한 revision](https://raw.githubusercontent.com/kubernetes/kubernetes/v1.38.0/staging/src/k8s.io/apiserver/pkg/storage/etcd3/compact.go)을 기준으로 기록을 정리합니다. 그래서 정리 직후 같은 키를 여러 번 고치면 다음 정리 때도 그 기록이 남습니다.

## 기록을 지웠는데 파일 크기는 그대로입니다

etcd는 옛 값을 지운 자리에 다음 값을 쓸 수 있습니다. 하지만 그 자리도 여전히 DB 파일 안에 있습니다. 파일을 줄이려면 남은 데이터를 모아 다시 써야 합니다. 이 작업을 defrag라고 합니다.

```layers
title: 4번을 기준으로 정리하고 파일을 다시 쓰는 과정
layers:
  - t: 정리 전
    items: [foo = bar, foo1 = bar1, foo = bar_new]
  - t: 옛 값을 지운 뒤
    items: [빈자리, foo1 = bar1, foo = bar_new]
    tone: orange
  - t: defrag 뒤
    items: [foo1 = bar1, foo = bar_new]
    tone: green
foot: 값이 놓인 순서와 크기는 설명을 위해 단순하게 그렸습니다.
```

같은 컨테이너에서 크기를 비교해 봅니다. 상태 표의 `DB SIZE`는 빈자리까지 합친 파일 크기입니다. `IN USE`는 그중 실제로 쓰는 공간입니다.

`foo`만 64번 고칩니다. `printf`로 숫자 앞에 0을 채워 값 하나를 65,536바이트(64 KiB)로 맞춥니다. 값만 합치면 64 KiB × 64 = 4 MiB입니다. 쓰기가 다 끝나면 revision은 4 + 64 = 68입니다.

내 PC의 같은 셸에서 `sizes`로 두 열을 네 번 확인합니다. `--physical`을 붙여 실습용 멤버가 옛 값을 지울 때까지 기다립니다.

```bash
sizes() {
  labctl endpoint status -w table | awk -F'│' 'NF>1 {print "|"$6"|"$7"|"}'
}
sizes
for ((i=1; i<=64; i++)); do
  printf '%065536d' "$i" |
    docker exec -i "$lab" /usr/local/bin/etcdctl put foo || exit 1
done
sizes
labctl compact --physical 68 && sizes &&
  labctl defrag && sizes
```

etcd 공식 문서에 따라 단계별 변화를 비교한 표입니다. 파일에는 키와 revision도 들어가므로 파일 크기는 값의 합계와 다릅니다.

| 같은 키를 고친 실습 | DB SIZE | IN USE |
| --- | --- | --- |
| 64번 쓰고 나면 | 커집니다 | 커집니다 |
| 68번을 기준으로 옛 값을 지우면 | 줄지 않습니다 | 줄어듭니다 |
| 빈자리가 많을 때 defrag를 하면 | 줄어듭니다 | DB SIZE와 비슷해집니다 |

etcd는 [새 값을 써도 될지 판단할 때](https://raw.githubusercontent.com/etcd-io/etcd/v3.7.5/server/storage/quota.go) 파일 크기에 쓰기 요청의 예상 크기를 더합니다. 이 합이 한도보다 작아야 합니다. 그래서 compaction으로 `IN USE`가 줄어도 한도에 계속 걸릴 수 있습니다.

정리 뒤 `DB SIZE`만 한도에 가깝다면 defrag로 줄일 여지가 큽니다. 두 열 모두 한도에 가깝다면 파일이 별로 줄지 않습니다. 이때는 쿠버네티스에서 [어떤 자원이 많이 쌓였는지](https://etcd.io/blog/2023/how_to_debug_large_db_size_issue/)부터 확인합니다.

내 PC에서 `docker stop "$lab"`으로 실습용 컨테이너를 멈춥니다. `--rm`으로 띄웠으므로 실습 데이터도 함께 사라집니다.

## NOSPACE 알람은 언제 풀까

처음에 쓰기가 막힌 클러스터로 돌아갑니다. 복구에 쓸 백업과 멤버별 디스크 여유를 확인합니다. defrag 중에는 [새 DB 파일을 만들 공간](https://raw.githubusercontent.com/etcd-io/etcd/v3.7.5/server/storage/backend/backend.go)도 필요합니다.

불필요한 자원은 쿠버네티스 API로 지웁니다. [삭제 표시를 먼저 써야 하는 자원](https://kubernetes.io/docs/concepts/overview/working-with-objects/finalizers/)은 쓰기가 막혀 삭제에 실패할 수 있습니다. 그래도 etcd에서 키를 직접 지우지 않습니다. 쿠버네티스의 삭제 절차를 건너뛰기 때문입니다.

이제 JSON에서 값을 꺼내는 `jq`가 필요합니다. 관리 서버에서 접속 정보를 설정해 둔 셸로 돌아갑니다. 멤버가 빠짐없이 응답하는지 봅니다.

```bash
etcdctl --endpoints="$endpoint" endpoint status --cluster -w table
```

> [!WARNING]
> defrag를 하는 동안 해당 멤버는 읽기와 쓰기를 처리하지 못합니다. [세 대 중 두 대가 멈추면 과반수가 남지 않습니다.](/posts/etcd-quorum/) 이미 한 대가 응답하지 않는다면 그 멤버부터 복구합니다.

이전 값이 더는 필요 없다면 관리 서버에서 멤버 한 대의 현재 revision을 구합니다. 이 번호로 정리를 한 번만 요청합니다.

```bash
rev=$(etcdctl --endpoints="$endpoint" endpoint status -w json |
  jq -er '.[0].Status.header.revision') || exit 1
etcdctl --endpoints="$endpoint" compact --physical "$rev"
```

정리 기준은 클러스터 전체에 적용됩니다. 다만 `--physical`은 **요청을 받은 멤버의 DB**에서 옛 기록을 지울 때까지만 기다립니다. 다른 멤버는 아직 정리 중일 수 있습니다.

각 멤버의 etcd 로그에서 [`finished scheduled compaction`](https://raw.githubusercontent.com/etcd-io/etcd/v3.7.5/server/storage/mvcc/kvstore_compaction.go)을 찾습니다. `compact-revision`이 요청한 번호와 같으면 그 멤버는 정리를 마쳤습니다.

관리 서버에서 예시 주소를 정리가 끝난 멤버 한 대의 주소로 바꿉니다. defrag 뒤에 읽기와 파일 크기를 차례로 확인합니다.

```bash
endpoint=https://etcd-0.example.com:2379
etcdctl --endpoints="$endpoint" defrag &&
  etcdctl --endpoints="$endpoint" get /health --count-only -w fields &&
  etcdctl --endpoints="$endpoint" endpoint status -w table
```

`/health` 키가 없어도 `Count`가 나오면 읽기 요청에 성공한 겁니다. 오류나 시간 초과가 나면 멈춥니다. 파일 크기까지 확인한 뒤 주소를 바꿔 다음 멤버로 넘어갑니다.

관리 서버에서 각 멤버의 파일 크기와 사용량, 한도를 바이트로 비교합니다. 한 대라도 응답이 빠지면 알람을 풀지 않습니다.

```bash
etcdctl --endpoints="$endpoint" endpoint status --cluster -w json |
  jq '.[] | {Endpoint, sizes: (.Status | {dbSize, dbSizeInUse, dbSizeQuota})}'
etcdctl --endpoints="$endpoint" alarm list
```

정리와 defrag 뒤에도 한도에 걸리고 삭제까지 막혔다면 백업과 디스크 여유를 다시 확인합니다. 여유가 있다면 `--quota-backend-bytes`를 [각 멤버에 같은 값으로](https://github.com/etcd-io/etcd/discussions/19204) 높일지 검토합니다. etcd는 시작할 때 이 값을 읽으므로 멤버를 한 대씩 재시작해야 새 값이 적용됩니다. 정족수를 지키려면 재시작한 멤버가 정상인지 확인한 뒤 다음 멤버로 넘어가야 합니다. 변경 뒤에는 관리 서버에서 위 명령으로 `dbSizeQuota`를 다시 봅니다.

멤버마다 새 값을 쓸 여유가 있고 `NOSPACE`만 남았을 때 알람을 풉니다. `alarm disarm`은 [다른 알람도 함께 풉니다](https://raw.githubusercontent.com/etcd-io/etcd/v3.7.5/etcdctl/README.md).

관리 서버에서 알람을 풀고 다시 조회합니다. etcd 공식 문서와 etcdctl 설명서에 나온 출력입니다.

```console
$ etcdctl --endpoints="$endpoint" alarm disarm
memberID:13803658152347727308 alarm:NOSPACE
$ etcdctl --endpoints="$endpoint" alarm list
```

`disarm`은 방금 푼 알람을 보여 줍니다. 다시 조회하니 아무것도 나오지 않습니다. 이제 실패했던 삭제를 다시 시도합니다.

웹 서버 대수는 쿠버네티스에서 먼저 다시 읽어 봅니다. 한도에 걸린 순간에는 etcd가 값을 저장하고도 오류를 돌려줄 수 있습니다. 원하는 대수가 아직 반영되지 않았을 때만 다시 요청합니다.
