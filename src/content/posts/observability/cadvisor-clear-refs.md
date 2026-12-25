---
title: "모니터링 에이전트가 왜 검색 요청 100만 건 중 하나를 100배 느리게 했을까"
description: "cAdvisor의 container_referenced_bytes가 큰 메모리를 쓰는 프로세스의 페이지 표를 훑는 동안 무엇이 멈추는지 보고, 내 노드에서 켜져 있는지 확인해 끕니다."
category: observability
level: 3
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "cAdvisor의 container_referenced_bytes는 컨테이너 안 프로세스마다 /proc/PID/smaps를 읽습니다. 커널은 읽을 때마다 그 프로세스의 페이지 표 전체를 훑습니다."
  - "--referenced_reset_interval을 0보다 크게 주면 clear_refs에 1도 씁니다. 리눅스 6.12에서는 이 순회가 지나간 영역에서 난 페이지 폴트가 순회가 끝날 때까지 기다립니다."
  - "kubelet에 든 cAdvisor(v1.38.0)는 이 지표를 모으지 않고, 따로 띄운 cAdvisor(v0.62.0)도 기본값으로 끕니다. 다만 --disable_metrics에 referenced_memory가 빠진 목록을 주면 기본 목록이 대체돼 다시 켜집니다."
tags: [cAdvisor, container_referenced_bytes, clear_refs, smaps, 페이지 표, 지연 시간]
needs: [page-fault, rss-pss, va-to-pa]
next: [flame-graph, use-method]
sources:
  - { t: "Pinterest Engineering, Debugging the One-in-a-Million Failure", u: "https://medium.com/pinterest-engineering/debugging-the-one-in-a-million-failure-migrating-pinterests-search-infrastructure-to-kubernetes-bef9af9dabf4" }
  - { t: "cAdvisor v0.62.0 소스, referenced bytes를 읽고 지우는 코드", u: "https://github.com/google/cadvisor/blob/v0.62.0/lib/container/libcontainer/handler.go#L634-L716" }
  - { t: "cAdvisor v0.62.0 소스, 기본으로 끄는 지표 목록", u: "https://github.com/google/cadvisor/blob/v0.62.0/cmd/cadvisor.go#L81-L106" }
  - { t: "리눅스 6.12 문서, /proc/PID/smaps와 clear_refs", u: "https://github.com/torvalds/linux/blob/v6.12/Documentation/filesystems/proc.rst" }
  - { t: "리눅스 6.12 소스, clear_refs_write()", u: "https://github.com/torvalds/linux/blob/v6.12/fs/proc/task_mmu.c#L1530-L1607" }
---

검색 서버를 쿠버네티스로 옮긴 뒤 시험 트래픽을 보냅니다. 평소 60ms 안에 끝나던 요청 가운데 아주 일부가 5초까지 걸립니다. p99.99까지는 정상이고 최댓값만 튑니다. 노드 하나만 보면 몇 분마다 뾰족하게 솟았다가 다시 내려옵니다.

어느 회사의 사고 보고서([Pinterest Engineering](https://medium.com/pinterest-engineering/debugging-the-one-in-a-million-failure-migrating-pinterests-search-infrastructure-to-kubernetes-bef9af9dabf4))에 나온 장면입니다. 원인은 노드에서 컨테이너 지표를 모으는 cAdvisor였습니다. 이 글에서는 cAdvisor의 한 지표가 앱을 멈추는 원리를 커널 소스로 따라갑니다. 그다음 내 노드에서 그 지표를 모으는지 확인하고 끕니다.

## 노드의 프로세스를 하나씩 멈춰 찾았습니다

보고서의 팀은 먼저 변수를 줄였습니다. 검색 파드에 노드를 통째로 주고, 인덱스가 메모리에 다 들어가는 큰 인스턴스로 옮기고, cgroup 한도를 없앴습니다. 컨테이너 밖에서 직접 실행해도 지연은 그대로였습니다.

그래서 노드에 떠 있는 데몬을 `kill -STOP`으로 하나씩 멈췄습니다. `SIGSTOP`을 받은 프로세스는 잡거나 무시할 수 없고 `SIGCONT`를 받을 때까지 멈춥니다. 로그와 지표 파이프라인, 보안 에이전트, kubelet 등을 멈춰 보다가 cAdvisor를 멈추자 지연이 사라졌습니다.

같은 방법을 쓸 때는 시험 노드에서 한 번에 하나만 멈춥니다. 노드에서 root 권한으로 실행합니다. `state`는 상태를 한 글자로 보여 주고, `T`는 ps(1) 매뉴얼에서 작업 제어 신호로 멈춘 상태를 뜻합니다.

```console
$ pid=$(pgrep -xo cadvisor)
$ sudo kill -STOP "$pid"
$ ps -o state=,comm= -p "$pid"
T cadvisor
$ sudo kill -CONT "$pid"
```

지연이 몇 분마다 튀었다면 멈춘 채로 튀던 주기를 두세 번 넘겨 봅니다. 그사이 그 노드의 지표는 비고, 멈춘 데몬에 기대는 기능도 함께 멈춥니다.

> [!WARNING]
> kubelet을 멈추면 노드 상태 보고도 멈춥니다. 쿠버네티스 v1.38.0의 컨트롤러 관리자는 기본 50초(`--node-monitor-grace-period`) 동안 보고가 없으면 노드를 NotReady로 바꿉니다. 그 전에 `SIGCONT`를 보냅니다.

## cAdvisor는 smaps의 Referenced를 더합니다

범인은 `container_referenced_bytes` 지표였습니다. cAdvisor는 컨테이너의 프로세스마다 [`/proc/PID/smaps`](https://github.com/torvalds/linux/blob/v6.12/Documentation/filesystems/proc.rst)를 읽어 `Referenced:` 줄을 모두 더합니다. smaps는 프로세스의 메모리 영역(VMA)마다 사용량을 보여 주는 파일입니다. 아래는 커널 문서에 나온 한 영역의 예에서 몇 줄만 남긴 것입니다.

```text
08048000-080bc000 r-xp 00000000 03:02 13130      /bin/bash

Size:               1084 kB
Rss:                 892 kB
...
Referenced:          892 kB
```

`Referenced`는 지금 참조됐다고 표시된 메모리의 양입니다. x86-64의 페이지 표 항목(PTE)에는 5번 비트 [Accessed](https://github.com/torvalds/linux/blob/v6.12/arch/x86/include/asm/pgtable_types.h#L15)가 있습니다. CPU는 그 항목으로 주소를 변환할 때 이 비트를 1로 바꿉니다. 페이지 표의 구조는 [가상 주소 글](/posts/va-to-pa/)에서 다뤘습니다.

이 비트를 0으로 지우는 방법이 `/proc/PID/clear_refs`에 1을 쓰는 것입니다. 지운 뒤 다시 smaps를 읽으면 그사이 건드린 페이지만 남습니다. 이 양을 작업 집합(working set)이라고 합니다. [Brendan Gregg의 wss 도구](https://github.com/brendangregg/wss/blob/8951296bd0acb680b21ac165750f8ea8ba0728e8/README.md)가 쓰는 방법입니다.

[cAdvisor v0.62.0](https://github.com/google/cadvisor/blob/v0.62.0/lib/container/libcontainer/handler.go#L692-L716)은 `--referenced_reset_interval`이 N일 때 N번째 수집마다 clear_refs에 1을 씁니다. 기본값 0이면 smaps만 읽고 지우지는 않습니다. 보고서는 매 수집마다 비트를 지웠다고 적었지만, 그 노드의 cAdvisor 인자는 밝히지 않았습니다. cAdvisor의 [지표 문서](https://github.com/google/cadvisor/blob/v0.62.0/docs/storage/prometheus.md)도 이 수집이 지연을 더할 수 있다고 경고합니다.

수집 주기는 컨테이너마다 [기본 1초](https://github.com/google/cadvisor/blob/v0.62.0/lib/manager/container.go#L273-L294)에서 시작합니다. 값이 바뀌지 않을 때만 두 배씩 늘려 최대 1분까지 갑니다. 바쁜 컨테이너일수록 자주 읽힙니다. 보고서의 노드는 30초마다 수집했습니다.

## 100GiB를 훑는 동안 무엇이 멈출까

보고서의 검색 서버는 수백 GB짜리 인덱스를 메모리에 `mmap`으로 매핑해 둡니다. 4KiB 페이지로 100GiB가 메모리에 올라와 있으면 PTE는 `100 × 2³⁰ ÷ 2¹² = 26,214,400`개입니다. 보고서도 100GB에 약 2,500만 개라고 어림했습니다.

smaps를 읽으면 커널은 영역마다 이 항목을 모두 확인합니다. 읽는 동안 그 프로세스의 [`mmap_lock`을 읽기로](https://github.com/torvalds/linux/blob/v6.12/fs/proc/task_mmu.c#L166) 잡습니다. 큰 영역 하나를 훑는 사이 같은 프로세스의 `mmap`, `munmap`은 쓰기 잠금을 얻지 못해 기다립니다.

clear_refs는 더 셉니다. 리눅스 6.12의 [`clear_refs_write()`](https://github.com/torvalds/linux/blob/v6.12/fs/proc/task_mmu.c#L1530-L1607)는 `mmap_lock`을 쓰기로 잡고 영역마다 쓰기 잠금을 겁니다. 그 상태로 PTE의 Accessed 비트를 차례로 지웁니다. 순회가 지나간 영역에서 페이지 폴트가 나면 [폴트 처리](/posts/page-fault/)도 잠금이 풀리기를 기다립니다. 영역 단위 잠금(`CONFIG_PER_VMA_LOCK`)이 없는 커널에서는 영역과 상관없이 기다립니다.

```seq
title: clear_refs 순회 중에 검색 스레드가 페이지 폴트를 내면
actors: [검색 스레드, 커널, cAdvisor]
msgs:
  - { from: cAdvisor, to: 커널, t: clear_refs에 1 쓰기 }
  - { note: mmap_lock 쓰기 잠금, at: 커널, tone: orange }
  - { gap: 모든 PTE의 Accessed 비트 지우기 }
  - { from: 검색 스레드, to: 커널, t: 페이지 폴트, tone: red }
  - { note: 잠금이 풀릴 때까지 대기, at: 검색 스레드, tone: red }
  - { from: 커널, to: cAdvisor, t: 쓰기 끝, dash: true }
  - { from: 커널, to: 검색 스레드, t: 폴트 처리 후 재개, tone: green }
```

wss 도구의 설명서는 커널이 페이지 구조를 훑는 동안 앱 지연이 늘고, 100GB가 넘는 프로세스에서는 그 구간이 1초 넘게 이어질 수 있다고 경고합니다. 요청 대부분은 이 구간을 비켜 갑니다. 순회와 겹치고 그사이 잠금이 필요한 일을 한 요청만 늦어져서 최댓값에만 드러납니다. 보고서도 이를 가장 그럴듯한 원인으로 적었고, 커널 소스까지 확인하지는 않았다고 밝혔습니다.

보고서는 TLB도 비운다고 적었습니다. 리눅스 6.12의 x86 코드는 Accessed 비트를 지울 때 [TLB를 비우지 않습니다](https://github.com/torvalds/linux/blob/v6.12/arch/x86/mm/pgtable.c#L557-L614). 다른 아키텍처는 따로 확인해야 합니다.

## 내 노드의 cAdvisor가 이 지표를 모을까

kubelet 안에도 cAdvisor가 들어 있습니다. [쿠버네티스 v1.38.0](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/cadvisor/cadvisor_linux.go#L94-L113)의 kubelet은 CPU, 메모리, 디스크 I/O, 네트워크 같은 지표만 켜고 `referenced_memory`는 켜지 않습니다.

따로 띄운 cAdvisor v0.62.0도 [기본으로 끄는 목록](https://github.com/google/cadvisor/blob/v0.62.0/cmd/cadvisor.go#L81-L106)에 `referenced_memory`를 넣었습니다. 이 지표가 처음 들어온 [2020년 커밋](https://github.com/google/cadvisor/commit/7ab5e27909c5b72363641ed6e683be42488e0365)부터 그랬습니다. 그런데 `--disable_metrics` 값은 기본 목록에 더해지지 않고 [목록을 통째로 바꿉니다](https://github.com/google/cadvisor/blob/v0.62.0/lib/container/factory.go#L140-L153). `--enable_metrics`를 주면 끄는 목록은 아예 무시합니다.

```compare
title: 따로 띄운 cAdvisor v0.62.0에서 끄는 목록을 줄 때
panels:
  - t: 다시 켜짐
    tone: red
    sub: "`--disable_metrics=tcp,udp`"
    list:
      - 기본 목록이 tcp, udp 두 개로 바뀜
      - referenced_memory가 빠져 수집을 시작
  - t: 계속 꺼짐
    tone: green
    sub: "`--disable_metrics=tcp,udp,referenced_memory`"
    list:
      - 목록에 직접 넣음
      - 인자를 빼면 기본 목록으로 돌아감
```

[공식 예제](https://github.com/google/cadvisor/blob/v0.62.0/deploy/kubernetes/base/daemonset.yaml)대로 `cadvisor` 네임스페이스에 DaemonSet으로 띄우고 인자를 더한 경우를 봅니다. 이 예제의 이미지는 0.54.0이고, 기본 목록과 `--disable_metrics`의 동작은 v0.62.0과 같습니다. kubectl이 있는 내 PC에서 인자를 읽습니다. 출력은 예시입니다.

```console
$ kubectl -n cadvisor get ds cadvisor -o jsonpath='{.spec.template.spec.containers[0].args}'
["--housekeeping_interval=30s","--disable_metrics=tcp,udp"]
```

`referenced_memory`가 없으니 수집합니다. 같은 셸에서 `web-01` 노드의 cAdvisor 파드가 내놓는 지표를 API 서버를 거쳐 읽습니다. 출력은 cAdvisor 소스에 적힌 지표 설명입니다.

```console
$ on='--field-selector=spec.nodeName=web-01'
$ pod=$(kubectl -n cadvisor get pod -l name=cadvisor "$on" -o name)
$ url="/api/v1/namespaces/cadvisor/pods/${pod#pod/}:8080/proxy/metrics"
$ kubectl get --raw "$url" | grep -m1 'HELP container_referenced'
# HELP container_referenced_bytes Container referenced bytes during last measurements cycle
```

## 목록에 referenced_memory를 넣습니다

내 PC에서 빈 작업 폴더를 만들고 지금 DaemonSet을 저장합니다. 그 폴더에 고칠 내용을 담은 `patch.yaml`도 씁니다.

```bash
work=$(mktemp -d) && cd "$work" &&
kubectl -n cadvisor get ds cadvisor -o yaml > ds-before.yaml &&
cat > patch.yaml <<'EOF'
- op: test
  path: /spec/template/spec/containers/0/args/1
  value: --disable_metrics=tcp,udp
- op: replace
  path: /spec/template/spec/containers/0/args/1
  value: --disable_metrics=tcp,udp,referenced_memory
- op: replace
  path: /spec/updateStrategy
  value: { type: OnDelete }
EOF
```

`test`는 두 번째 인자가 앞에서 본 값과 같을 때만 나머지를 적용합니다. 값이 다르면 아무것도 바꾸지 않고 실패합니다. `OnDelete`로 바꾸면 파드를 지운 노드만 새 인자로 뜹니다.

같은 폴더에서 패치를 적용하고 `web-01`의 파드만 바꿉니다. 새 파드가 뜨면 지표를 작업 폴더에 받아 다시 셉니다. 받기가 실패하면 `0`을 출력하지 않습니다.

```console
$ kubectl -n cadvisor patch ds cadvisor --type=json --patch-file=patch.yaml
daemonset.apps/cadvisor patched
$ kubectl -n cadvisor delete pod -l name=cadvisor "$on"
$ sleep 10
$ kubectl -n cadvisor wait pod -l name=cadvisor "$on" --for=condition=Ready --timeout=120s
$ pod=$(kubectl -n cadvisor get pod -l name=cadvisor "$on" -o name)
$ url="/api/v1/namespaces/cadvisor/pods/${pod#pod/}:8080/proxy/metrics"
$ kubectl get --raw "$url" > after.txt && grep -c '^container_referenced_bytes' after.txt
0
```

그 노드에서 최대 지연이 몇 시간 동안 평소 수준을 지키면 나머지 노드의 파드를 한 대씩 지웁니다. 다 바꾼 뒤에는 `ds-before.yaml`에 적힌 원래 `updateStrategy`로 되돌립니다. 원래 값이 기본값인 `RollingUpdate`였다면 `kubectl -n cadvisor patch ds cadvisor -p '{"spec":{"updateStrategy":{"type":"RollingUpdate"}}}'`를 실행합니다. 인자를 되돌릴 때는 `kubectl -n cadvisor rollout undo daemonset/cadvisor`를 실행합니다. 아직 `OnDelete`라면 파드를 한 대씩 지웁니다. 끝나면 `cd / && rm -r -- "$work"`로 작업 폴더를 지웁니다.
