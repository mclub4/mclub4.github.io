---
title: "쿠버네티스 노드에 스왑을 켜면 어느 파드가 쓸까"
description: "LimitedSwap에서 스왑을 받는 파드를 가리고 그 양을 계산한 뒤, 컨테이너 cgroup의 memory.swap.max로 확인합니다."
category: kubernetes
level: 2
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "kubelet은 failSwapOn 기본값(true)이면 스왑이 켜진 노드에서 시작하지 않습니다. failSwapOn만 false로 바꾸면 swapBehavior 기본값이 NoSwap이라 파드는 스왑을 쓰지 못합니다."
  - "v1.38.0의 LimitedSwap에서는 중요 파드가 아닌 Burstable 파드의 컨테이너 가운데 메모리 요청량이 있고 한도와 다른 것만 스왑을 받습니다(파드 단위 resources가 없는 파드 기준). 양은 요청량 ÷ 노드 메모리 × 노드 스왑입니다."
  - "cgroup v2 노드에서만 동작하고, 스케줄러는 스왑을 계산하지 않습니다."
tags: [스왑, LimitedSwap, failSwapOn, memory.swap.max, kubelet, cgroup v2]
needs: [qos-eviction, zram, cgroup-memory]
next: [off-heap-memory, priority-preemption]
sources:
  - { t: "쿠버네티스 문서, Swap memory management", u: "https://kubernetes.io/docs/concepts/cluster-administration/swap-memory-management/" }
  - { t: "쿠버네티스 블로그, Fresh Swap Features for Linux Users in Kubernetes 1.32 (2025-03-25)", u: "https://kubernetes.io/blog/2025/03/25/swap-linux-improvements/" }
  - { t: "쿠버네티스 v1.38.0 소스, 스왑을 받을 수 있는 파드와 컨테이너", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/cm/helpers.go#L52-L121" }
  - { t: "쿠버네티스 v1.38.0 소스, 요청량에 비례한 스왑 계산", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/cm/helpers_linux.go#L72-L85" }
  - { t: "리눅스 6.12 커널 문서, cgroup v2의 memory.swap.max", u: "https://www.kernel.org/doc/html/v6.12/admin-guide/cgroup-v2.html#memory-interface-files" }
---

메모리가 16GiB인 워커 노드에서 파드가 자꾸 메모리 부족으로 밀려납니다. 메모리를 늘리기 전에 4GiB 스왑을 붙여 보기로 합니다. 스왑은 당장 쓰지 않는 메모리 페이지를 디스크로 옮겨 두는 공간입니다. 그런데 스왑을 켜고 kubelet을 다시 띄우자 kubelet이 시작하지 않습니다. 설정을 고쳐 띄워도 스왑을 쓰는 파드는 일부뿐입니다. 이 글을 따라 하면 어느 파드가 스왑을 얼마나 받는지 계산하고, 컨테이너의 cgroup 파일로 확인할 수 있습니다.

## kubelet은 오랫동안 스왑을 거부했습니다

스왑이 끼면 파드가 실제로 RAM을 얼마나 쓰는지 보장하고 계산하기 어렵습니다. 그래서 쿠버네티스는 v1.22 전까지 리눅스 스왑을 지원하지 않았습니다. kubelet 설정 `failSwapOn`의 기본값은 지금도 `true`입니다. 이때 kubelet은 시작하면서 `/proc/swaps`를 읽고, 스왑이 있으면 `running with swap on is not supported` 오류를 내고 멈춥니다.

스왑 지원(`NodeSwap`)은 [v1.34에서 정식 기능(GA)](https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/)이 됐습니다. 그래도 `failSwapOn: false`만 주면 `memorySwap.swapBehavior`의 기본값 `NoSwap`이 적용됩니다. 파드는 스왑을 쓰지 못하고, kubelet 같은 노드의 데몬만 씁니다. 파드에 스왑을 나눠 주는 값이 `LimitedSwap`입니다.

이 글은 v1.38.0 기준입니다. v1.38에 알파로 들어온 `WorkloadControlledSwap` 기능 게이트는 기본값대로 꺼져 있다고 봅니다.

## 시험 노드 한 대에 스왑을 붙입니다

kubelet은 cgroup v2 노드에서만 파드에 스왑을 줍니다. cgroup은 프로세스 묶음마다 자원 한도를 거는 커널 기능입니다. 시험할 워커 노드 `worker-01`에서 확인합니다. 쿠버네티스 문서대로 cgroup v2면 `cgroup2fs`가 나옵니다.

```console
$ stat -fc %T /sys/fs/cgroup/
cgroup2fs
```

같은 노드에서 kubelet 설정 파일을 작업 폴더에 복사해 둡니다. kubeadm으로 만든 노드는 `/var/lib/kubelet/config.yaml`입니다. 직접 고친 값은 `kubeadm upgrade` 때 덮어써집니다. 출력된 폴더 경로는 되돌릴 때 다시 씁니다.

```bash
work=$(mktemp -d) &&
sudo cp /var/lib/kubelet/config.yaml "$work/config.yaml.before" && echo "$work"
```

`sudoedit /var/lib/kubelet/config.yaml`로 원본 파일을 열고 아래 값을 넣습니다. 이미 있는 키는 값만 바꿉니다.

```yaml
failSwapOn: false
memorySwap:
  swapBehavior: LimitedSwap
```

스왑은 [공식 튜토리얼](https://kubernetes.io/docs/tutorials/cluster-management/provision-swap-memory/)처럼 4GiB 파일을 암호화해 만듭니다. 메모리에 있던 비밀 값이 디스크에 평문으로 남지 않게 하려는 것입니다. 같은 노드에서 실행합니다. 같은 이름의 파일이나 장치가 있으면 처음 두 줄에서 멈춥니다.

```bash
( set -e
  test ! -e /swapfile-k8s
  test ! -e /dev/mapper/cryptswap
  sudo fallocate --length 4GiB /swapfile-k8s
  sudo chmod 600 /swapfile-k8s
  sudo cryptsetup --type plain --cipher aes-xts-plain64 --key-size 256 \
    -d /dev/urandom open /swapfile-k8s cryptswap
  sudo mkswap /dev/mapper/cryptswap
  sudo swapon /dev/mapper/cryptswap )
```

같은 노드에서 스왑 목록을 보고 kubelet을 다시 띄웁니다. 스왑 줄은 튜토리얼에 나온 출력에서 세 칸을 고른 것입니다. 장치 이름은 노드마다 다를 수 있습니다.

```console
$ awk '{print $1, $3, $4}' /proc/swaps
Filename Size Used
/dev/dm-0 4194300 0
$ sudo systemctl restart kubelet && systemctl is-active kubelet
active
```

`active`가 아니면 `sudo journalctl -u kubelet -n 20`으로 이유를 봅니다. 아직 스왑을 받은 파드가 없으니 drain 없이 글 끝의 `( set -e ... )` 블록으로 되돌립니다. `Size`의 단위는 KiB입니다. 4GiB는 4,194,304KiB인데, 첫 4KiB는 `mkswap`이 스왑 정보를 적는 자리라 빠집니다.

## Burstable 파드만 몫을 받습니다

kubelet v1.38.0은 컨테이너를 만들 때 이 순서로 스왑 한도를 정합니다.

```flow
title: LimitedSwap 노드에서 컨테이너의 스왑 한도
dir: down
steps:
  - t: QoS 확인
    d: Burstable만 다음으로, 나머지는 0
  - t: 중요 파드 확인
    d: 우선순위 20억 이상이거나 정적 파드면 0
  - t: 요청량 확인
    d: 요청량이 없거나 한도와 같으면 0
  - t: 비례 계산
    d: 요청량 ÷ 노드 메모리 × 노드 스왑
    tone: green
```

[QoS 등급](/posts/qos-eviction/)은 요청량과 한도로 정해집니다. 모든 컨테이너의 CPU와 메모리 요청량이 한도와 같으면 Guaranteed, 아무것도 없으면 BestEffort, 나머지는 Burstable입니다. 공식 문서는 이유를 이렇게 적습니다. BestEffort는 메모리를 얼마나 쓸지 알 수 없습니다. Guaranteed는 메모리가 늘 바로 쓸 수 있는 상태여야 합니다.

중요 파드는 우선순위가 20억 이상인 파드입니다. `system-cluster-critical`과 `system-node-critical` 클래스가 여기에 듭니다. kubelet이 노드의 파일을 읽어 직접 띄우는 정적 파드도 중요 파드로 봅니다.

이 규칙은 컨테이너에만 resources를 적은 파드 기준입니다. 파드 단위 `spec.resources`(v1.38에서 GA)를 쓰면 파드 cgroup에도 한도가 걸리고, 그 안에서는 요청량이 없는 컨테이너도 스왑을 씁니다.

노드 메모리(`MemTotal`)가 정확히 16GiB라고 가정하고 세 파드를 계산합니다. 노드 스왑은 위의 4,194,300KiB입니다.

| 파드 | QoS | 메모리 요청량 / 한도 | 스왑 한도 |
| --- | --- | --- | --- |
| `batch` | Burstable | 2Gi / 4Gi | 536,866,816바이트 |
| `web` | Guaranteed | 1Gi / 1Gi | 0 |
| `log-agent` | BestEffort | 없음 | 0 |

`batch`는 노드 메모리의 8분의 1을 요청했습니다. 그래서 스왑도 8분의 1을 받습니다. `4,194,300 × 1,024 ÷ 8 = 536,870,400`바이트입니다. 커널은 이 한도를 페이지 단위(x86-64에서는 4KiB)로 내려 저장합니다. 131,071페이지, 즉 536,866,816바이트가 남습니다. 실제 `MemTotal`은 16GiB보다 조금 작아서 몫은 이보다 조금 커집니다.

Guaranteed 파드의 몫은 아무도 쓰지 않고 남습니다. 공식 문서는 이 몫을 시스템 데몬이 쓸 여유로 봅니다.

## 컨테이너 cgroup 파일로 확인합니다

내 PC에서 실습용 네임스페이스와 파드 두 개를 만듭니다. 같은 이름의 네임스페이스가 있으면 첫 줄에서 멈춥니다.

```bash
kubectl create namespace swap-lab &&
kubectl apply -n swap-lab -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata: { name: batch }
spec:
  nodeSelector: { kubernetes.io/hostname: worker-01 }
  containers:
  - name: batch
    image: busybox:1.38.0
    command: ["sleep", "3600"]
    resources: { requests: { memory: 2Gi }, limits: { memory: 4Gi } }
---
apiVersion: v1
kind: Pod
metadata: { name: web }
spec:
  nodeSelector: { kubernetes.io/hostname: worker-01 }
  containers:
  - name: web
    image: busybox:1.38.0
    command: ["sleep", "3600"]
    resources:
      requests: { cpu: 100m, memory: 1Gi }
      limits: { cpu: 100m, memory: 1Gi }
EOF
```

같은 PC에서 QoS 등급을 봅니다.

```console
$ kubectl get pod -n swap-lab -o custom-columns=NAME:.metadata.name,QOS:.status.qosClass
NAME    QOS
batch   Burstable
web     Guaranteed
```

kubelet은 한도를 컨테이너 런타임에 넘기고, 런타임이 컨테이너 cgroup의 `memory.swap.max`에 씁니다. `worker-01`에서 컨테이너 이름으로 cgroup을 찾아 두 파일을 읽는 함수를 만듭니다. `crictl`로 컨테이너의 PID를 얻고, `/proc/<PID>/cgroup`에서 cgroup 경로를 읽습니다.

```bash
swapof() {
  id=$(sudo crictl ps --label io.kubernetes.pod.namespace=swap-lab --name "^$1\$" -q) &&
  pid=$(sudo crictl inspect --output go-template --template '{{.info.pid}}' "$id") &&
  cg=/sys/fs/cgroup$(awk -F: '$1 == "0" {print $3}' /proc/"$pid"/cgroup) &&
  cat "$cg/memory.swap.max" "$cg/memory.swap.current"
}
```

같은 셸에서 두 컨테이너를 차례로 봅니다. 앞의 계산과 커널 문서의 형식을 따른 예시입니다.

```console
$ swapof batch
536866816
0
$ swapof web
0
0
```

첫 줄이 한도, 둘째 줄이 지금 쓰는 스왑이며 단위는 바이트입니다. 노드 메모리가 넉넉하면 `memory.swap.current`는 0입니다. 메모리가 빠듯해 커널이 `batch`의 페이지를 내보내면 늘어납니다. 한도에 닿으면 커널은 그 cgroup의 익명 메모리를 더 내보내지 않습니다.

> [!WARNING]
> 스케줄러는 메모리 요청량만 보고 스왑은 계산하지 않습니다. 스왑을 켠 노드에는 taint를 붙여 스왑을 쓸 파드만 받게 합니다. 공식 문서는 컨트롤 플레인 노드에는 스왑을 두지 말라고 권합니다.

## 되돌릴 때는 스왑을 먼저 비웁니다

내 PC에서 실습 네임스페이스를 지우고 노드를 비웁니다. 스왑에 있던 페이지는 끌 때 RAM으로 돌아와야 하므로 파드를 먼저 옮깁니다.

```bash
kubectl delete namespace swap-lab && kubectl drain worker-01 --ignore-daemonsets
```

`worker-01`에서 `free -h`로 `Swap:` 줄의 `used`가 `Mem:` 줄의 `available`보다 작은지 봅니다. 작으면 아래를 실행합니다. 새 셸이라면 `work`에 앞에서 출력된 폴더 경로를 다시 넣습니다. 백업한 설정은 `failSwapOn`이 기본값이므로 스왑을 끈 뒤에 되돌립니다.

```bash
( set -e
  test -f "$work/config.yaml.before"
  sudo swapoff /dev/mapper/cryptswap
  sudo cryptsetup close cryptswap
  sudo rm /swapfile-k8s
  sudo cp "$work/config.yaml.before" /var/lib/kubelet/config.yaml
  sudo systemctl restart kubelet )
```

같은 노드에서 확인합니다. 스왑 목록에는 머리글만 남습니다.

```console
$ awk '{print $1, $3, $4}' /proc/swaps
Filename Size Used
$ systemctl is-active kubelet
active
```

내 PC에서 `kubectl uncordon worker-01`로 노드를 다시 엽니다. 확인이 끝났으면 같은 노드에서 `sudo rm -r -- "$work"`로 작업 폴더를 지웁니다.
