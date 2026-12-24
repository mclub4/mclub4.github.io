---
title: "etcd는 왜 같은 키만 고쳐도 용량이 찰까"
description: "etcd에서 옛 값을 읽어 보고, compaction 뒤에도 DB 파일이 줄지 않는 이유를 살펴봅니다."
category: kubernetes
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "etcd는 키를 고칠 때마다 옛 값도 남겨 두므로 키 개수가 그대로여도 용량이 찰 수 있습니다."
  - "compaction은 옛 기록을 지워 파일 안에 빈자리를 만들고, defrag는 흩어진 데이터를 모아 파일을 줄입니다."
  - "NOSPACE 알람은 모든 멤버의 파일 크기가 한도 아래로 내려간 뒤에 풉니다."
tags: [etcd, MVCC, revision, compaction, defrag, NOSPACE]
needs: [etcd-quorum]
next: [etcd-watch]
sources:
  - { t: "etcd 3.6, 이전 revision의 값 읽기", u: "https://etcd.io/docs/v3.6/dev-guide/interacting_v3/#read-past-version-of-keys" }
  - { t: "etcd 3.6, 기록 정리와 용량 초과 복구", u: "https://etcd.io/docs/v3.6/op-guide/maintenance/" }
  - { t: "etcd 3.6, 저장 용량의 기본 한도와 권장 상한", u: "https://etcd.io/docs/v3.6/dev-guide/limit/" }
  - { t: "etcd 3.6, 멤버별 상태 표 출력 예시", u: "https://etcd.io/docs/v3.6/downgrades/downgrade_3_6/" }
  - { t: "쿠버네티스 API 서버, --etcd-compaction-interval 기본값", u: "https://kubernetes.io/docs/reference/command-line-tools-reference/kube-apiserver/" }
---

쿠버네티스에서 웹 서버를 한 대 더 띄우려고 합니다. 지금 몇 대가 떠 있는지는 잘 보이는데 대수를 늘리면 오류가 납니다. `etcdserver: mvcc: database space exceeded`라고 뜹니다. 디스크에는 아직 자리가 넉넉합니다.

## 어디가 꽉 찼을까

쿠버네티스가 설정을 저장하는 곳이 etcd입니다. etcd는 데이터베이스(DB) 파일 크기에 따로 한도를 둡니다. `etcdctl`에 접속 주소와 인증서를 설정한 뒤 알람을 확인합니다.

```console
$ etcdctl alarm list
memberID:13803658152347727308 alarm:NOSPACE
```

앞의 긴 숫자는 한도에 걸린 멤버의 번호입니다. 뒤의 `NOSPACE`는 용량이 부족하다는 알람입니다. 한 대만 한도에 걸려도 클러스터 전체에서 새 값을 쓰거나 기존 값을 고칠 수 없습니다. 값을 읽거나 지울 수는 있습니다.

etcd의 `--quota-backend-bytes`로 이 한도를 정합니다. 기본값은 **2 GiB**입니다. 일반적인 환경에서 etcd가 권하는 최댓값은 8 GiB입니다.

웹 서버 대수를 바꿀 때는 같은 설정에서 숫자만 고칩니다. 이렇게 새 설정을 추가하지 않고도 용량이 찰 수 있을까요?

## 새 값을 쓴 뒤에도 옛 값을 읽을 수 있습니다

실습용으로 [etcd 컨테이너](https://etcd.io/docs/v3.6/op-guide/container/)를 하나 따로 띄웁니다. 빈 저장소에서 시작해야 아래와 같은 번호가 나옵니다.

```bash
docker run --rm --name etcd gcr.io/etcd-development/etcd:v3.6.18
```

다른 터미널을 열고 컨테이너 안에서 `etcdctl`을 실행합니다. `put`은 이름과 값을 짝지어 저장하고 `get`은 그 이름으로 값을 읽습니다. 이때 이름을 키라고 합니다. 키 두 개를 만든 뒤 첫 번째 키의 값만 바꿔 봅니다.

```console
$ docker exec etcd etcdctl put foo bar
OK
$ docker exec etcd etcdctl put foo1 bar1
OK
$ docker exec etcd etcdctl put foo bar_new
OK
$ docker exec etcd etcdctl get foo
foo
bar_new
$ docker exec etcd etcdctl get --rev=3 foo
foo
bar
```

두 번 다 `foo`를 읽었습니다. 그냥 읽으면 방금 쓴 `bar_new`가 나오고, `--rev=3`을 붙이면 처음에 쓴 `bar`가 나옵니다. 3은 어디서 나온 숫자일까요?

etcd는 저장한 내용이 바뀔 때마다 번호를 하나씩 올립니다. 이 번호가 revision입니다. [빈 저장소의 revision](https://etcd.io/docs/v3.6/learning/data_model/)은 1입니다. 그래서 위의 `put` 세 번에 차례로 2, 3, 4가 붙습니다.

| revision | 방금 쓴 키 | 이때 `foo`를 읽으면 | 이때 `foo1`을 읽으면 |
| --- | --- | --- | --- |
| 2 | `foo` | `bar` | 아직 없음 |
| 3 | `foo1` | `bar` | `bar1` |
| 4 | `foo` | `bar_new` | `bar1` |

3번에서 바뀐 키는 `foo1`입니다. 그런데도 3번을 지정해 `foo`를 읽을 수 있습니다. **revision은 모든 키가 함께 쓰는 번호**이기 때문입니다. 3번 변경이 끝났을 때 `foo`의 값은 아직 `bar`였습니다.

etcd는 매번 표 한 줄을 통째로 복사하지 않습니다. 바뀐 키의 새 값만 번호와 함께 기록하고 옛 값은 남겨 둡니다. 이렇게 여러 버전을 두고 읽기와 쓰기를 함께 처리하는 방식을 MVCC라고 합니다. 같은 키만 계속 고쳐도 그 키의 옛 값들이 쌓입니다.

## 4번을 기준으로 정리하면 3번에 쓴 값도 사라질까

쌓인 기록 중 더는 필요 없는 부분을 지우는 작업이 compaction입니다. 어디까지 정리할지는 revision으로 정합니다. 실습용 컨테이너에서 4번부터 읽을 수 있게 정리해 봅니다.

```console
$ docker exec etcd etcdctl compact 4
compacted revision 4
$ docker exec etcd etcdctl get foo1
foo1
bar1
```

이제 앞에서처럼 3번을 지정해 읽으면 오류가 납니다. `required revision has been compacted`는 그 시점의 기록을 이미 정리했다는 뜻입니다.

그런데 3번에 쓴 `bar1`은 남았습니다. 4번 시점에도 `foo1`의 값은 여전히 `bar1`이니까요. 지워도 되는 값은 `bar_new`로 바뀐 `bar`뿐입니다.

쿠버네티스에서는 API 서버(`kube-apiserver`)가 기본으로 **5분마다** etcd에 정리를 요청합니다. 이 간격을 정하는 옵션이 `--etcd-compaction-interval`입니다. API 서버는 [지난번에 확인한 revision](https://github.com/kubernetes/kubernetes/blob/v1.36.0/staging/src/k8s.io/apiserver/pkg/storage/etcd3/compact.go#L185-L239)을 이번 정리의 기준으로 씁니다. 한 번 정리한 직후에 같은 키를 여러 번 고쳤다면 그 기록은 다음 정리 때도 남습니다.

## 기록을 지웠는데 파일 크기는 그대로입니다

etcd는 옛 값을 지운 자리에 다음 값을 쓸 수 있습니다. 하지만 그 자리도 여전히 DB 파일 안에 있습니다. 디스크에서 파일이 차지하는 공간까지 줄이려면 남은 데이터를 모아 파일을 다시 써야 합니다. 이 작업을 defrag라고 합니다.

```layers
title: 같은 파일 안에서 세 값이 차지하는 자리
layers:
  - t: 정리 전
    items: [foo = bar, foo1 = bar1, foo = bar_new]
  - t: compact 4
    items: [빈자리, foo1 = bar1, foo = bar_new]
    tone: orange
  - t: defrag
    items: [foo1 = bar1, foo = bar_new]
    tone: green
foot: 값이 놓인 순서와 크기는 설명을 위해 단순하게 그렸습니다.
```

파일 안에 빈자리가 얼마나 될까요? [etcdctl 3.6부터](https://github.com/etcd-io/etcd/blob/main/CHANGELOG/CHANGELOG-3.6.md) 상태 표에 `IN USE` 열이 나옵니다. 공식 문서의 상태 표에서 한 멤버의 두 열만 골라 봅니다.

```console
$ etcdctl endpoint status -w table | awk -F'|' 'NF>1 {print "|"$6"|"$7"|"}'
| DB SIZE | IN USE |
|   20 kB |  16 kB |
```

`DB SIZE`는 빈자리까지 합친 파일 크기입니다. `IN USE`는 그중 실제로 쓰고 있는 공간입니다. 20 kB에서 16 kB를 빼면 다시 쓸 수 있는 공간이 약 4 kB입니다.

etcd는 [새 값을 써도 될지 판단할 때](https://github.com/etcd-io/etcd/blob/v3.6.0/server/storage/quota.go#L126-L133) 20 kB에 새 값이 차지할 예상 크기를 더합니다. 그래서 compaction으로 `IN USE`가 줄어도 한도에 계속 걸릴 수 있습니다.

정리가 끝난 뒤에도 `DB SIZE`만 한도에 가깝다면 defrag로 줄일 여지가 큽니다. 두 열이 모두 한도에 가깝다면 defrag를 해도 파일이 별로 줄지 않습니다. 이때는 쿠버네티스에서 [어떤 종류의 자원이 많이 쌓였는지](https://etcd.io/blog/2023/how_to_debug_large_db_size_issue/)부터 확인합니다.

## NOSPACE 알람은 언제 풀까

처음에 쓰기가 막힌 클러스터로 돌아가 봅니다. 먼저 백업을 확인합니다. 불필요한 자원은 쿠버네티스 API로 지웁니다. etcd에서 키를 직접 지우면 쿠버네티스가 삭제 절차를 밟을 수 없습니다.

다만 알람이 켜져 있으면 쿠버네티스에서도 일부 삭제가 실패합니다. 파드 삭제는 먼저 파드에 삭제 표시를 써야 해서 거절됩니다. ConfigMap처럼 바로 지워지는 것은 지울 수 있습니다. 실패한 삭제는 알람을 푼 뒤에 다시 합니다.

`etcdctl endpoint status -w json` 출력에서 `Status.header.revision`을 찾습니다. 이 번호가 해당 멤버의 현재 revision입니다. 이전 값을 더는 읽을 필요가 없다면 `etcdctl compact --physical` 뒤에 이 번호를 붙여 실행합니다. `--physical` 옵션을 쓰면 etcd가 옛 기록을 실제로 지울 때까지 명령이 끝나지 않습니다. 정리 요청은 클러스터 전체에 한 번만 보냅니다.

DB 파일은 멤버마다 따로 있습니다. 기록 정리가 끝나면 `$endpoint`에 한 멤버의 접속 주소만 넣습니다. 이어서 `etcdctl --endpoints="$endpoint" defrag`를 실행합니다. 그 멤버가 다시 읽기 요청에 응답하는지 확인한 뒤 다음 멤버로 넘어갑니다.

> [!WARNING]
> defrag를 하는 동안 해당 멤버는 읽기와 쓰기를 처리하지 못합니다. [세 대 중 두 대가 멈추면 과반수가 남지 않습니다.](/posts/etcd-quorum/) 이미 한 대가 응답하지 않는다면 그 멤버부터 복구합니다.

이제 `etcdctl endpoint status --cluster -w table`로 멤버별 크기를 봅니다. 모든 멤버의 `DB SIZE`가 한도 아래로 내려갔다면 `etcdctl alarm list`를 실행합니다. `NOSPACE`만 남았을 때 `etcdctl alarm disarm`으로 알람을 풉니다. 이 명령은 [다른 알람까지 한꺼번에 풉니다](https://github.com/etcd-io/etcd/blob/v3.6.0/etcdctl/README.md#alarm-disarm).

알람을 푼 뒤에는 `etcdctl alarm list`의 출력이 비었는지 확인합니다. 그리고 쿠버네티스에서 웹 서버를 몇 대 띄우도록 설정했는지 다시 읽어 봅니다. 한도에 걸린 순간에는 etcd가 값을 저장하고도 오류를 돌려줄 수 있습니다. 원하는 대수가 아직 반영되지 않았을 때만 다시 요청합니다.
