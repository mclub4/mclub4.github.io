---
title: "노드는 Ready인데 GPU 하나가 ERR!라면 무엇을 볼까"
description: "노드의 Ready는 GPU 상태를 담지 않습니다. 커널 로그의 Xid 줄과 DCGM 건강 검사로 아픈 GPU를 찾고, 점검을 통과한 노드에만 GPU 작업을 보냅니다."
category: ai
level: 2
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "노드의 Ready는 kubelet이 노드가 파드를 받을 수 있다고 보고한 상태입니다. GPU가 고장 나도 노드는 Ready일 수 있고, 이미 그 GPU를 받은 파드는 재시작해도 같은 GPU에 묶여 있습니다."
  - "GPU 서버의 커널 로그에서 NVRM: Xid 줄을 찾아 PCI 주소로 GPU를 고르고, Xid 번호의 뜻과 조치는 NVIDIA Xid Catalog에서 찾습니다."
  - "nvidia-smi, 치명적인 Xid, dcgmi health 점검을 모두 통과한 노드에만 라벨을 붙이고 GPU 작업의 nodeSelector로 그 라벨을 요구하면 고장 난 노드에 새 작업이 가지 않습니다."
tags: [GPU, Xid, DCGM, nvidia-smi, 쿠버네티스, ECC]
needs: [nvidia-smi-read, ecc-events, pod-status]
next: [prefix-caching, gpu-sharing]
sources:
  - { t: "토스, GPU-aware를 넘어 GPU-native 클러스터", u: "https://toss.tech/article/gpu-native-cluster" }
  - { t: "NVIDIA Xid Errors, Xid Catalog", u: "https://docs.nvidia.com/deploy/xid-errors/analyzing-xid-catalog.html" }
  - { t: "NVIDIA DCGM 문서, 건강 감시와 실패 조건", u: "https://docs.nvidia.com/datacenter/dcgm/latest/learn/modules/health-monitoring.html" }
  - { t: "쿠버네티스 문서, device plugin과 고장 난 장치", u: "https://kubernetes.io/docs/concepts/extend-kubernetes/compute-storage-net/device-plugins/#device-plugin-and-unhealthy-devices" }
  - { t: "NVIDIA k8s-device-plugin v0.20.2 소스, Xid로 장치를 unhealthy로 바꾸는 부분", u: "https://github.com/NVIDIA/k8s-device-plugin/blob/v0.20.2/internal/rm/health.go#L229-L244" }
---

H100 네 장이 꽂힌 서버에서 GPU 지표를 내보내는 dcgm-exporter가 재시작을 되풀이합니다. `nvidia-smi`를 열었더니 GPU 1의 칸에 숫자 대신 `ERR!`가 찍혀 있습니다. 그런데 `kubectl get nodes`로 보면 이 노드는 `Ready`입니다. [사고 보고서](https://toss.tech/article/gpu-native-cluster)에 나온 장면입니다.

## Ready에는 GPU 상태가 들어 있지 않습니다

[노드 상태 문서](https://kubernetes.io/docs/reference/node/node-status/#condition)에 따르면 `Ready`는 노드마다 도는 kubelet이 보고하는 조건으로, 노드가 건강해 파드를 받을 수 있다는 뜻입니다. GPU 한 장 한 장의 상태는 들어가지 않습니다.

GPU는 device plugin이 장치 목록과 상태를 kubelet에 보고하고, NVIDIA GPU는 `nvidia.com/gpu` 자원으로 보입니다. 장치가 unhealthy로 바뀌면 kubelet은 새 파드에 줄 수 있는 수인 `allocatable`만 줄이고, 장치 수인 `capacity`는 그대로 둡니다.

내 PC에서 노드 `gpu-01`의 두 값을 봅니다. 아래는 한 장이 unhealthy라고 놓고 적은 예시입니다.

```console
$ kubectl get node gpu-01 -o \
  jsonpath='{.status.capacity.nvidia\.com/gpu} {.status.allocatable.nvidia\.com/gpu}{"\n"}'
4 3
```

[쿠버네티스 문서](https://kubernetes.io/docs/concepts/extend-kubernetes/compute-storage-net/device-plugins/#device-plugin-and-unhealthy-devices)에 따르면 고장 난 장치에 이미 배정된 파드는 그 장치에 계속 묶입니다. 컨테이너가 재시작해도 같은 GPU를 받으니 다시 실패할 수 있습니다.

NVIDIA device plugin v0.20.2는 드라이버가 알린 Xid로 장치를 unhealthy로 바꿉니다. 다만 앱 오류로 보는 Xid 13, 31, 43, 45, 68, 109는 건너뜁니다. 그래서 `4 4`여도 GPU가 건강하다고 볼 수 없습니다.

```compare
title: GPU 1이 고장 난 노드를 세 곳에서 보면
desc: device plugin이 그 Xid를 건너뛰지 않았을 때입니다.
panels:
  - t: kubelet
    tone: green
    sub: 노드 조건
    list: ["Ready: True"]
    note: GPU 상태는 들어가지 않습니다
  - t: device plugin
    tone: orange
    sub: "`nvidia.com/gpu`"
    list: [capacity 4, allocatable 3]
    note: 이미 GPU 1을 받은 파드는 그대로
  - t: NVIDIA 드라이버
    tone: red
    sub: 커널 로그
    list: ["`NVRM: Xid (...): 48`"]
    note: 어느 GPU에서 무슨 오류인지
```

## 커널 로그의 Xid 줄이 GPU와 오류를 알려 줍니다

Xid는 NVIDIA 드라이버가 GPU 오류를 커널 로그에 남기는 보고입니다. GPU 서버에서 root 권한으로 `NVRM: Xid`가 든 줄을 찾습니다. 아래는 [NVIDIA 메모리 오류 관리 문서](https://docs.nvidia.com/deploy/a100-gpu-mem-error-mgmt/user-visible-statistics.html)의 표에 실린 줄입니다. 앞의 시각과 줄 끝은 줄였습니다.

```console
$ sudo dmesg | grep 'NVRM: Xid'
[...] NVRM: Xid (PCI:0000:01:00): 94, pid=7062, Contained: CE User Channel (0x9). ...
```

괄호 안은 GPU의 PCI 주소, 94는 Xid 번호, `pid`는 오류를 만난 프로세스입니다. 같은 서버의 `nvidia-smi --query-gpu=index,pci.bus_id --format=csv`는 GPU마다 `00000000:01:00.0` 꼴의 주소를 보여 주고, 가운데 `01:00`이 같은 줄이 그 GPU입니다. 영문자는 두 출력에서 대소문자(`5a`, `5A`)가 다를 수 있습니다.

번호의 뜻은 [Xid Catalog](https://docs.nvidia.com/deploy/xid-errors/analyzing-xid-catalog.html)에서 찾습니다. 아래는 모두 H100에 해당하는 번호이고, 오른쪽 칸은 카탈로그의 즉시 조치입니다.

| Xid | 카탈로그의 설명 | 즉시 조치 |
| --- | --- | --- |
| 31 | GPU 메모리 page fault. 주로 앱 버그 | 앱 재시작 |
| 48 | 고칠 수 없는 ECC 오류(double bit error) | DBE 절차를 따름 |
| 63 | 메모리 행 교체(row remapping)를 기록함 | 나중에 GPU 리셋 |
| 64 | 메모리 행 교체 기록에 실패함 | GPU 리셋 |
| 79 | PCIe로 GPU에 닿지 못함 | 지원 요청 |
| 94 | 오류가 한 앱 안에 갇힘 | 그 앱만 재시작 |
| 95 | 오류가 여러 앱에 퍼짐 | GPU 리셋 |
| 119, 120 | GPU 안 GSP 펌웨어의 오류나 응답 없음 | GPU 리셋 |
| 154 | 필요한 복구 조치가 바뀜 | 줄에 적힌 조치 |

같은 보고서의 다른 H100에서는 HBM(GPU 메모리) 오류 하나 뒤로 아래 순서의 Xid가 남았고, 그 GPU의 vLLM 엔진이 두 번 죽었습니다.

```flow
title: HBM 오류 하나가 남긴 Xid
steps:
  - t: Xid 48
    d: 고칠 수 없는 메모리 오류
    tone: red
  - t: Xid 94
    d: 오류를 vLLM 프로세스에 가둠
    tone: orange
  - t: Xid 63
    d: 행 교체 기록, 리셋해야 적용
    tone: orange
  - t: Xid 154
    d: 비우고 리셋하라는 조치
    tone: ink
```

[NVIDIA GPU 점검 지침](https://docs.nvidia.com/deploy/gpu-debug-guidelines/gpu-node-triage.html)은 Xid 48 뒤에 63이나 64가 오면 노드를 [비우고](/posts/drain-pdb/) 작업이 끝난 뒤 그 GPU를 리셋하라고 합니다. 행 교체는 오류 난 메모리 행을 예비 행으로 바꾸는 기능입니다. 같은 서버의 `nvidia-smi -q -d ROW_REMAPPER -i 1`에서 `Pending`은 리셋을 기다리는 교체를, `Remapping Failure Occurred`는 교체 실패 이력을 알려 줍니다.

## DCGM 건강 검사는 남은 기록으로 판정합니다

DCGM은 NVIDIA의 데이터센터 GPU 관리 도구입니다. DCGM 호스트 엔진이 떠 있는 GPU 서버에서 `dcgmi group --create gpu-check --default`로 모든 GPU를 담은 그룹을 만듭니다. 아래에서는 `dcgmi group --list`에 나온 번호가 1이라고 놓습니다.

같은 서버에서 PCIe(`p`), 메모리(`m`), NVLink(`n`), 드라이버(`d`) 감시를 켭니다. 출력 문구는 DCGM 문서의 같은 명령 예를 따랐습니다.

```console
$ dcgmi health -g 1 -s pmnd
Health monitor systems set successfully.
```

표본이 60초쯤 쌓인 뒤에 판정을 봅니다. 아래는 DCGM 문서에 실린 출력의 앞부분으로, GPU 0의 PCIe 재전송을 잡은 경우입니다.

```console
$ dcgmi health -g 1 -c
Health Monitor Report
+----------------------------------------------------------------------------+
| Group 1          | Overall Health: Warning                                 |
+==================+=========================================================+
| GPU ID: 0        | Warning                                                 |
|                  | PCIe system: Warning - Detected more than 8 PCIe        |
|                  | replays per minute for GPU 0: 13                        |
...
```

표 모양은 판마다 다를 수 있습니다. DCGM 4.7.0 소스는 `Group 1` 줄 없이 `Overall Health`와 판정을 다른 칸에 찍고, 판정이 `Warning`이어도 0으로 끝납니다. 그래서 종료 코드가 아니라 출력에서 판정을 읽습니다.

메모리 감시는 마지막 리셋 뒤의 고칠 수 없는 오류와 Xid 64, 94, 95를, 드라이버 감시는 리셋이나 재부팅이 필요한 상태를 잡습니다.

`Healthy`는 남은 표본에서 문제를 찾지 못했다는 뜻이지 부하 시험의 결과가 아닙니다. 표본은 기본 600초만 남고, 감시 설정은 호스트 엔진이 다시 시작되면 사라집니다.

## 점검을 통과한 노드에만 GPU 작업을 보냅니다

보고서에서는 GPU 하나가 `ERR!`여도 `nvidia-smi`의 종료 코드가 0이었습니다. 그래서 출력의 `ERR!`, 최근 Xid, DCGM 판정도 봅니다. 여기서 치명적인 Xid는 카탈로그가 바로 GPU 리셋이나 지원 요청을 권하는 번호와, DBE 절차를 따르는 48입니다.

GPU 서버의 빈 작업 폴더에 점검 스크립트를 저장합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
cat > gpu-check.sh <<'EOF'
#!/bin/bash
# GPU 서버에서 root로 실행합니다. 문제가 있으면 1로 끝납니다.
group=${1:?DCGM 그룹 번호를 적습니다}
fatal='48|64|79|95|119|120'
out=$(nvidia-smi) || { echo "nvidia-smi 실패"; exit 1; }
if grep -q 'ERR!' <<<"$out"; then echo "ERR! 있음"; exit 1; fi
log=$(journalctl -k --since '10 min ago') && journalctl -k -b -q -n 1 | grep -q . ||
  { echo "커널 로그 확인 못 함"; exit 1; }
if grep -E "NVRM: Xid \([^)]*\): ($fatal)([^0-9]|$)" <<<"$log"; then exit 1; fi
# 판마다 표 모양이 달라서 Overall Health 줄에 Healthy가 있는지만 봅니다.
dcgmi health -g "$group" -c | grep 'Overall Health' | grep -qw 'Healthy' ||
  { echo "DCGM 판정이 Healthy가 아님"; exit 1; }
echo "통과"
EOF
```

Xid 번호 뒤에 쉼표가 없어도 숫자만 아니면 잡습니다. 저널을 읽지 못하거나 이번 부팅의 커널 로그가 비어 있을 때, `Overall Health` 줄이 없을 때도 실패로 끝납니다. 최근 10분의 로그만 보니, 점검 간격이 더 길면 `--since` 값을 늘립니다.

같은 작업 폴더에서 `gpu-01`을 점검합니다. 출력은 스크립트의 `echo` 문구 그대로입니다.

```console
$ sudo bash gpu-check.sh 1; echo $?
ERR! 있음
1
```

내 PC에서 `kubectl get nodes -l example.com/gpu-check`로 이 라벨을 이미 쓰는 노드가 없는지 먼저 보고, 있으면 다른 이름을 고릅니다. 통과한 노드에는 `kubectl label node gpu-02 example.com/gpu-check=passed`로 라벨을 붙입니다. 실패한 `gpu-01`에서는 라벨을 뗍니다.

```console
$ kubectl label node gpu-01 example.com/gpu-check-
node/gpu-01 unlabeled
```

GPU를 쓰는 Deployment의 파드 템플릿에 조건을 넣습니다.

```yaml
spec:
  template:
    spec:
      nodeSelector:
        example.com/gpu-check: passed
```

> [!WARNING]
> 파드 템플릿을 바꾸면 파드가 새로 만들어집니다. 라벨이 붙은 노드에 GPU가 모자라면 새 파드는 `Pending`에 머뭅니다. 라벨을 먼저 붙이고, Deployment 하나에 먼저 적용합니다.

라벨을 떼도 이미 도는 파드는 옮겨 가지 않습니다. 노드를 비워 파드를 옮기고, 카탈로그의 조치대로 GPU를 리셋합니다. 리셋으로 고쳐졌다면 다시 실행한 결과가 이렇게 바뀝니다.

```console
$ sudo bash gpu-check.sh 1; echo $?
통과
0
```

통과하면 라벨을 다시 붙이고, Xid 줄과 dcgm-exporter 지표가 끊긴 것도 알림으로 보냅니다.

되돌릴 때는 파드 템플릿에서 `nodeSelector`를 먼저 빼고, 내 PC에서 `kubectl label node --all example.com/gpu-check-`로 라벨을 지웁니다. GPU 서버에서는 `dcgmi health -g 1 --clear`, `dcgmi group --delete 1`, `cd / && rm -r -- "$work"`로 감시 설정과 그룹, 작업 폴더를 지웁니다.
