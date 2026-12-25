---
title: "요청을 늘려도 처리량이 그대로일 때, 파드를 한 소켓에 묶기"
description: "CPU 사용률로는 원격 메모리를 기다리는 시간이 보이지 않습니다. IPC를 재고 kubelet 설정으로 파드의 CPU와 메모리를 한 NUMA 노드에 둡니다."
category: kubernetes
level: 3
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "CPU 사용률은 코어가 쉬지 않은 시간입니다. 메모리를 기다리는 동안에도 올라가므로, CPU가 실제로 일한 정도는 `perf stat`의 사이클당 명령 수(IPC)로 가늠합니다."
  - "kubelet의 CPU Manager `static` 정책은 Guaranteed 파드에서 CPU를 정수로 요청한 컨테이너에만 CPU를 따로 떼어 줍니다."
  - "CPU Manager `static`에 Memory Manager `Static`과 Topology Manager `single-numa-node`를 더하면, CPU와 메모리를 한 NUMA 노드에서 줄 수 없는 Guaranteed 파드는 노드가 `TopologyAffinityError`로 거절합니다."
tags: [CPU Manager, Topology Manager, NUMA, IPC, perf stat, kubelet]
needs: [numa, requests-limits, cpu-throttling]
next: [nic-irq-socket, qos-eviction]
sources:
  - { t: "토스증권 기술 블로그, CPU 뼛속까지 써먹고, Milvus 사이징 기준을 만들기까지", u: "https://toss.tech/article/milvus-optimization-and-sizing" }
  - { t: "쿠버네티스 문서, Control CPU Management Policies on the Node", u: "https://kubernetes.io/docs/tasks/administer-cluster/cpu-management-policies/" }
  - { t: "쿠버네티스 문서, Control Topology Management Policies on a Node", u: "https://kubernetes.io/docs/tasks/administer-cluster/topology-manager/" }
  - { t: "쿠버네티스 문서, Memory Manager의 reservedMemory와 정책 바꾸기", u: "https://kubernetes.io/docs/tasks/administer-cluster/memory-manager/" }
  - { t: "리눅스 6.12, perf-stat 문서와 출력 예", u: "https://github.com/torvalds/linux/blob/v6.12/tools/perf/Documentation/perf-stat.txt" }
---

벡터 검색 서버를 쿠버네티스에 올렸습니다. 동시 요청을 10개에서 300개로 30배 늘렸는데 초당 처리량(QPS)은 357에서 468로 약 31%만 늘었습니다. CPU 사용률 그래프에는 이상한 점이 보이지 않습니다.

토스증권 기술 블로그가 이 문제를 다뤘습니다. 원인은 검색 프로세스의 메모리 읽기 가운데 절반 가까이가 다른 소켓의 메모리로 간 데 있었습니다. 이 글을 따라가면 노드에서 IPC를 재고, kubelet 설정으로 파드의 CPU와 메모리를 한 NUMA 노드에 묶고, 실제로 묶였는지 확인할 수 있습니다.

## 사용률은 일한 양을 말해 주지 않습니다

CPU 사용률은 코어가 쉬지 않은 시간의 비율입니다. 원문의 말대로, 실행 중인 스레드가 메모리에서 데이터를 기다리는 동안에도 CPU 사용 시간은 쌓입니다. 계산이 바빠서인지 메모리를 기다려서인지 사용률로는 구분할 수 없습니다.

`perf stat`은 CPU의 하드웨어 카운터를 읽습니다. `cycles`는 CPU 클록이 흐른 횟수, `instructions`는 그동안 끝낸 명령 수입니다. 아래는 perf-stat 문서에 나온 `make` 예의 출력에서 두 줄만 남긴 것입니다.

```console
$ perf stat -- make
...
     229,570,665,834      cycles:u                  #    2.742 GHz
     313,163,853,778      instructions:u            #    1.36  insn per cycle
...
```

`insn per cycle`이 IPC입니다. `313,163,853,778 ÷ 229,570,665,834 ≈ 1.36`이라 한 사이클에 명령을 1.36개 끝냈습니다. 노드에서 `sudo perf stat -a -e cycles,instructions -- sleep 30`을 실행하면 30초 동안 노드 전체의 값이 같은 형식으로 나옵니다. 원문은 검색 부하를 건 전용 노드에서 `perf stat -a`로 IPC 약 0.37을 얻었습니다. IPC는 명령의 종류와 분기 예측 실패에도 영향을 받습니다. 그래서 원문은 메모리 읽기를 따로 쟀습니다.

원문은 CPU의 하드웨어 이벤트로 DRAM 읽기를 자기 소켓과 다른 소켓으로 나눴습니다. 세 노드 모두 48.9~49.6%가 다른 소켓에서 왔습니다. 이벤트 이름은 CPU마다 달라서 이 글에서는 다루지 않습니다. 메모리 위치와 거리는 [NUMA 글](/posts/numa/)에서 설명합니다.

## 쿠버네티스는 기본값에서 CPU를 고정하지 않습니다

kubelet의 CPU Manager 기본 정책은 `none`입니다. CPU 한도는 [CFS 쿼터](/posts/cpu-throttling/)로만 지키고, 컨테이너는 노드의 어느 CPU에서든 돌 수 있습니다. 원문의 노드는 소켓이 두 개였습니다. 배치를 정하지 않으면 컨테이너의 스레드와 메모리가 어느 소켓에 놓일지 정해져 있지 않습니다.

`static` 정책은 조건이 맞는 컨테이너에 CPU를 따로 떼어 cpuset으로 묶습니다. cpuset은 프로세스가 쓸 CPU와 메모리 노드를 정하는 cgroup 기능입니다. [쿠버네티스 문서](https://kubernetes.io/docs/concepts/policy/node-resource-managers/)의 예를 표로 옮겼습니다. Guaranteed는 모든 컨테이너의 CPU와 메모리에서 [요청량과 한도가 같은](/posts/requests-limits/) 파드입니다.

| 컨테이너의 CPU 요청량과 한도 | QoS | `static`에서 도는 곳 |
| --- | --- | --- |
| 적지 않음 | BestEffort | 공유 풀 |
| 요청량 1, 한도 2 | Burstable | 공유 풀 |
| 둘 다 1.5 | Guaranteed | 공유 풀(정수가 아님) |
| 둘 다 2 | Guaranteed | 전용 CPU 2개 |

전용이라는 말은 다른 파드와 나누지 않는다는 뜻입니다. 문서에 따르면 kubelet과 컨테이너 런타임 같은 시스템 서비스는 이 CPU에서도 돌 수 있습니다.

CPU Manager는 CPU만 고릅니다. 메모리를 같은 NUMA 노드에 두려면 Memory Manager `Static` 정책을 켭니다. 두 관리자의 결정을 맞추는 쪽은 Topology Manager입니다. `single-numa-node` 정책은 CPU와 메모리를 모두 한 NUMA 노드에서 줄 수 있을 때만 파드를 받습니다. 기본 범위(`container`)에서는 컨테이너마다 따로 맞춥니다. 한 파드의 컨테이너를 모두 한 노드에 두려면 `topologyManagerScope: pod`를 씁니다.

## 정책은 노드를 비우고 바꿉니다

예로 드는 노드 `node-01`은 [NUMA 글](/posts/numa/)의 `numactl --hardware` 출력처럼 노드 0에 CPU 0~3, 노드 1에 CPU 4~7이 있습니다. kubeadm으로 만든 노드라서 kubelet 설정 파일은 `/var/lib/kubelet/config.yaml`입니다.

[문서](https://kubernetes.io/docs/tasks/administer-cluster/cpu-management-policies/)의 순서는 노드 비우기, kubelet 멈추기, 상태 파일 지우기, 설정 바꾸기, kubelet 시작입니다. 상태 파일을 남기면 kubelet이 이전 정책과 다르다는 오류를 내며 다시 시작하기를 반복합니다.

클러스터 관리 권한이 있는 PC에서 노드의 파드를 다른 노드로 내보냅니다.

```bash
kubectl drain node-01 --ignore-daemonsets
```

노드에 접속해 빈 작업 폴더에 원래 설정을 저장하고, 바꿀 항목이 이미 있는지 봅니다.

```bash
work=$(mktemp -d) && cd "$work" &&
sudo cp /var/lib/kubelet/config.yaml config.yaml.orig &&
grep -n -E '^(cpuManagerPolicy|memoryManagerPolicy|topologyManager[A-Za-z]*):' \
  config.yaml.orig
grep -n -E '^(reservedSystemCPUs|reservedMemory|kubeReserved|systemReserved|evictionHard):' \
  config.yaml.orig
```

아무것도 나오지 않을 때를 가정합니다. 같은 폴더에서 kubelet을 멈추고 상태 파일을 지운 뒤 설정을 덧붙입니다.

```bash
sudo systemctl stop kubelet &&
sudo rm -f /var/lib/kubelet/cpu_manager_state /var/lib/kubelet/memory_manager_state &&
sudo tee -a /var/lib/kubelet/config.yaml <<'EOF'
cpuManagerPolicy: static
memoryManagerPolicy: Static
topologyManagerPolicy: single-numa-node
reservedSystemCPUs: "4"
reservedMemory:
  - numaNode: 0
    limits:
      memory: 100Mi
EOF
sudo systemctl start kubelet
```

`static`은 CPU 예약이 0보다 커야 합니다. 원문은 검색용 소켓의 CPU를 모두 쓰려고 반대편 소켓의 CPU 네 개(`24-25,72-73`)를 예약했습니다. 여기서는 노드 1의 CPU 4를 예약했습니다.

Memory Manager `Static`은 `reservedMemory`가 꼭 있어야 합니다. 그 합은 `kubeReserved`, `systemReserved`의 메모리와 축출 기준 `memory.available`의 합과 같아야 합니다. 앞의 `grep`에서 아무것도 안 나왔다면 기본 축출 기준 100Mi만 남으므로 100Mi로 적었습니다. 값이 있었다면 그 합으로 바꿉니다.

같은 노드에서 `systemctl is-active kubelet`이 `active`를 출력하면 관리 PC에서 `kubectl uncordon node-01`로 노드를 되살립니다.

## 한 노드에 안 맞는 파드는 거절됩니다

관리 PC에서 시험용 네임스페이스를 만들고 파드를 띄웁니다. 같은 이름의 네임스페이스가 있으면 `create`가 실패하고 거기서 멈춥니다. 파드는 CPU 5개를 요청합니다. 한 NUMA 노드의 CPU 수보다 하나 많습니다. 자기 노드에서는 그 노드의 값에 맞춰 바꿉니다.

```bash
work=$(mktemp -d) && cd "$work" &&
kubectl create namespace numa-test &&
cat > pod.yaml <<'EOF' &&
apiVersion: v1
kind: Pod
metadata:
  name: guaranteed
spec:
  nodeSelector:
    kubernetes.io/hostname: node-01
  containers:
  - name: guaranteed
    image: busybox:1.38.0
    command: ["sleep", "3600"]
    resources:
      limits: { cpu: "5", memory: 1Gi }
    securityContext:
      runAsNonRoot: true
      runAsUser: 65534
      allowPrivilegeEscalation: false
      capabilities: { drop: [ALL] }
      seccompProfile: { type: RuntimeDefault }
EOF
kubectl apply -n numa-test -f pod.yaml
```

한도만 적으면 요청량도 같은 값이 되어 Guaranteed 파드가 됩니다. 노드의 할당 가능한 CPU는 예약한 하나를 뺀 7개라서 스케줄러는 이 파드를 `node-01`에 보냅니다. 노드 0은 CPU 4개, 노드 1은 예약을 빼면 3개뿐입니다. 아래는 쿠버네티스 문서의 [문제 해결 페이지](https://kubernetes.io/docs/tasks/debug/debug-cluster/topology/)에 나온 출력입니다.

```console
$ kubectl get pods -n numa-test
NAME         READY   STATUS                  RESTARTS   AGE
guaranteed   0/1     TopologyAffinityError   0          113s
```

이벤트에는 `Resources cannot be allocated with Topology locality`가 남습니다. [Topology Manager 문서](https://kubernetes.io/docs/tasks/administer-cluster/topology-manager/)에 따르면 스케줄러는 NUMA 노드를 모릅니다. 거절된 파드는 `Terminated` 상태가 되고 스케줄러가 다시 배치하지 않습니다.

```map
title: CPU 4개를 요청한 파드를 받은 뒤
size: [12, 6]
groups:
  - { t: NUMA 노드 0, x: 0, y: 0, w: 5.6, h: 6, tone: blue }
  - { t: NUMA 노드 1, x: 6.4, y: 0, w: 5.6, h: 6 }
nodes:
  - { id: c0, x: 0.4, y: 0.9, w: 4.8, h: 1.8, t: CPU 0~3, d: guaranteed 전용, tone: blue }
  - { id: m0, x: 0.4, y: 3.6, w: 4.8, h: 1.8, t: 메모리, d: 파드의 메모리도 여기서, tone: blue }
  - { id: c4, x: 6.8, y: 0.9, w: 2.2, h: 1.8, t: CPU 4, d: 예약, tone: orange }
  - { id: c5, x: 9.4, y: 0.9, w: 2.2, h: 1.8, t: CPU 5~7, d: 공유 풀 }
  - { id: m1, x: 6.8, y: 3.6, w: 4.8, h: 1.8, t: 메모리 }
edges:
  - { from: c0, to: m0, plain: true, tone: blue }
foot: 상태 파일의 공유 풀(defaultCpuSet)은 4~7입니다. 예약한 CPU 4는 전용으로 내주지 않습니다.
```

관리 PC의 같은 폴더에서 파드를 지우고 요청을 4로 줄여 다시 띄웁니다.

```bash
kubectl delete pod guaranteed -n numa-test &&
sed -i 's/cpu: "5"/cpu: "4"/' pod.yaml &&
kubectl apply -n numa-test -f pod.yaml
```

## 상태 파일과 cgroup으로 확인합니다

노드에서 상태 파일의 세 항목만 봅니다. 쿠버네티스 v1.38.0의 [상태 파일 구조](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/cm/cpumanager/state/checkpoint.go#L60-L92)를 따른 예시입니다. 파드 UID는 문서의 예에서 가져왔습니다.

```console
$ sudo jq '{policyName, defaultCpuSet, entries}' /var/lib/kubelet/cpu_manager_state
{
  "policyName": "static",
  "defaultCpuSet": "4-7",
  "entries": {
    "fa9bdd38-6df9-4cf9-aa67-8c4814da37a8": {
      "guaranteed": "0-3"
    }
  }
}
```

`entries`가 컨테이너에 준 전용 CPU이고 `defaultCpuSet`이 공유 풀입니다. 이제 노드에서 `-C 0-3`을 더해 `perf stat`을 실행하면 이 파드가 쓰는 CPU 0~3만 잽니다. 관리 PC에서 컨테이너 안 프로세스가 쓸 수 있는 CPU와 메모리 노드를 봅니다. [proc_pid_status(5)](https://man7.org/linux/man-pages/man5/proc_pid_status.5.html)의 형식을 따른 예시입니다.

```console
$ kubectl exec -n numa-test guaranteed -- grep _allowed_list /proc/1/status
Cpus_allowed_list:	0-3
Mems_allowed_list:	0
```

원문은 이렇게 배치한 뒤 다른 소켓에서 온 DRAM 읽기가 0.8%로, IPC가 0.55로 바뀌었습니다. 서버 3대, 동시 요청 90에서 잰 처리량은 아래와 같습니다. 검색 응답 시간의 p99는 측정 구간의 최댓값 기준으로 3.94초에서 2.04초로 줄었습니다. 실제 가장 가까운 벡터 10개 가운데 찾아낸 비율(recall@10)은 0.9541 그대로였습니다.

```bars
title: 원문에서 NUMA 배치 전후의 QPS
desc: 서버 3대 합계, 동시 요청 90
rows:
  - { t: ef48 전, v: 405, label: "405", tone: orange }
  - { t: ef48 후, v: 572, label: "572 (+41%)", tone: green }
  - { t: ef32 전, v: 433, label: "433", tone: orange }
  - { t: ef32 후, v: 712, label: "712 (+64%)", tone: green }
foot: "ef는 검색 범위 값입니다. ef32는 recall이 0.95보다 조금 낮은 참고 값입니다."
```

## 되돌릴 때도 같은 순서입니다

> [!WARNING]
> 노드마다 CPU 번호가 다를 수 있습니다. 한 노드에서 확인한 뒤 다음 노드로 넘어갑니다. kubeadm은 `join`과 `upgrade`를 할 때 `kubelet-config` ConfigMap으로 이 파일을 다시 씁니다.

관리 PC에서 `kubectl delete namespace numa-test`로 시험 자원을 지우고 `kubectl drain node-01 --ignore-daemonsets`로 다시 노드를 비웁니다. 노드에서는 앞서 작업 폴더를 만든 셸로 돌아가 원래 설정을 되돌립니다.

```bash
sudo systemctl stop kubelet &&
sudo rm -f /var/lib/kubelet/cpu_manager_state /var/lib/kubelet/memory_manager_state &&
sudo cp config.yaml.orig /var/lib/kubelet/config.yaml &&
sudo systemctl start kubelet
```

노드에서 `sudo jq .policyName /var/lib/kubelet/cpu_manager_state`가 `"none"`을 출력하면 관리 PC에서 `kubectl uncordon node-01`을 실행합니다. 두 곳 모두 `cd / && rm -r -- "$work"`로 작업 폴더를 지웁니다.
