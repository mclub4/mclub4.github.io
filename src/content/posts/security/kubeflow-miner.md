---
title: "GPU 서버가 남의 채굴기로 바뀌기까지"
description: "외부에 노출된 Kubeflow 대시보드에서 공격자가 공식 TensorFlow 이미지로 채굴기를 돌렸습니다."
category: security
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "Kubeflow에서 파이프라인을 만들어 실행할 권한이 있는 공격자는 공식 TensorFlow 이미지로도 채굴기를 돌릴 수 있습니다."
  - "노트북에서 나중에 실행한 코드는 파드의 시작 명령에 남지 않으므로 GPU를 쓰는 프로세스와 외부 연결을 함께 봅니다."
  - "대시보드에서 작업을 실행할 권한과 노트북의 서비스 계정이 새 파드를 만들 권한을 따로 점검합니다."
tags: [Kubeflow, GPU, 채굴기, TensorFlow, 서비스 계정]
needs: [pod-deployment-service]
next: [miner-proxy, tmp-first]
sources:
  - { t: "Microsoft, 2020년 6월 10일. Kubeflow 대시보드 노출과 노트북 권한", u: "https://www.microsoft.com/en-us/security/blog/2020/06/10/misconfigured-kubeflow-workloads-are-a-security-risk/" }
  - { t: "Microsoft, 2021년 6월 8일. TensorFlow 파드에서 발견한 채굴기", u: "https://techcommunity.microsoft.com/blog/microsoftdefendercloudblog/new-large-scale-campaign-targets-kubeflow/2425750" }
  - { t: "쿠버네티스 문서. 컨테이너의 GPU 요청", u: "https://kubernetes.io/docs/tasks/manage-gpus/scheduling-gpus/" }
  - { t: "Red Hat 공개 이슈 1894063의 파드 생성 감사 로그", u: "https://bugzilla.redhat.com/show_bug.cgi?id=1894063#c2" }
  - { t: "NVIDIA 문서. GPU를 쓰는 프로세스를 보여 주는 nvidia-smi 출력", u: "https://docs.nvidia.com/deploy/dynamic-page-retirement/latest/blacklisting-and-ecc-error-recovery.html" }
---

어젯밤에 인공지능 학습이 끝났습니다. 아침에 보니 학습에 쓰던 그래픽 처리 장치(GPU)의 사용률이 여전히 100%입니다. 팀원들에게 물어봐도 새로 학습을 시작한 사람은 없습니다. 밤새 무슨 계산을 한 걸까요?

서버에서 돌아가는 파드의 설정을 열어 보니 익숙한 이름이 나옵니다. 학습에 늘 쓰던 TensorFlow 이미지입니다. 이제 이미지 이름 위에 어떤 **실행 명령**이 적혀 있는지 확인합니다.

## 이미지와 실행 명령은 따로 정합니다

쿠버네티스에서 한 번 실행하고 끝낼 작업을 Job으로 만듭니다. `--dry-run=client`를 붙이면 Job도 파드도 생기지 않습니다. `kubectl`을 설치한 내 PC에서 설정만 미리 봅니다. 아래 출력 예시는 `kubectl`의 [Job 생성 코드](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/kubectl/pkg/cmd/create/create_job.go#L226-L252)를 바탕으로 만들었습니다.

```console
$ kubectl create job demo --dry-run=client -o yaml \
  --image=tensorflow/tensorflow:latest-gpu -- python3 -V
...
      containers:
      - command:
        - python3
        - -V
        image: tensorflow/tensorflow:latest-gpu
        name: demo
...
```

`command` 아래 두 줄을 이어 읽으면 `python3 -V`입니다. 파드에 `command`를 적으면 이미지의 기본 명령 대신 [이 명령을 실행합니다](https://kubernetes.io/docs/tasks/inject-data-application/define-command-argument-container/).

`image`의 `latest-gpu`는 GPU를 지원하는 이미지라는 뜻입니다. **이 Job 설정에는 GPU를 요청하는 항목이 없습니다.**

Microsoft가 2021년 6월에 공개한 채굴 공격에서도 익숙한 이미지가 나왔습니다. TensorFlow 공식 계정이 배포한 그대로였고, 암호화폐 채굴기를 실행하는 명령은 파드 설정에 있었습니다.

## 누가 파드를 만들어 줬을까

Kubeflow는 쿠버네티스에서 기계 학습 작업을 관리하는 도구입니다. 웹 화면인 대시보드에서 파이프라인을 만들고 실행할 수 있습니다. 파이프라인은 데이터 손질, 학습, 평가처럼 차례로 할 일을 묶어 놓은 겁니다.

각 단계에서 어떤 컨테이너를 띄울지는 작업을 만드는 사람이 정합니다.

```flow
title: 2021년 대시보드에서 시작한 채굴 작업
dir: down
steps:
  - t: 노출된 대시보드
    d: 공격자가 새 파이프라인을 등록합니다
    next: 실행
  - t: 파이프라인
    d: 단계별 설정에 따라 파드가 생깁니다
    next: GPU용 파드
  - t: TensorFlow
    d: 공식 이미지로 컨테이너가 뜹니다
    tone: blue
    next: 시작 명령
  - t: Ethminer
    d: GPU로 암호화폐를 채굴합니다
    tone: red
foot: 같은 클러스터에 CPU로 채굴하는 파드도 따로 떴습니다.
```

2020년 6월 보고서에도 대시보드가 외부에 노출된 사례가 나옵니다. 당시 기본 설정에서는 대시보드가 클러스터 안에서만 열려, 밖에서는 `kubectl port-forward`로 연결했습니다.

일부 사용자는 대시보드 앞에 있는 서비스의 종류를 `LoadBalancer`로 바꿨습니다. 이들 환경에서는 인터넷에서 바로 접속할 수 있는 공인 주소가 생겼습니다. 로그인도 필요 없어서 주소를 알아낸 사람은 누구나 새 작업을 만들 수 있었습니다.

## 노트북 하나에서 다른 파드까지

대시보드에는 코드를 조금씩 나눠 실행해 볼 수 있는 주피터 노트북도 있습니다. 브라우저에 코드를 입력하면 실제로 계산하는 곳은 클러스터 안의 노트북 파드입니다.

파드 안의 프로그램이 쿠버네티스에 요청을 보낼 때 쓰는 계정을 서비스 계정이라고 합니다. 토큰은 그 계정임을 증명하는 값입니다. 2020년 보고서에 나온 노트북의 서비스 계정에는 같은 네임스페이스에 컨테이너를 더 띄울 권한이 있었습니다.

```seq
title: 노트북의 서비스 계정에 파드 생성 권한이 있을 때
actors: [공격자, 노트북 파드, 쿠버네티스 API]
msgs:
  - { from: 공격자, to: 노트북 파드, t: 코드 실행 }
  - { from: 노트북 파드, to: 쿠버네티스 API, t: 새 파드 생성 요청, d: 서비스 계정 토큰을 보냅니다, tone: blue }
  - { note: 이 계정에 생성 권한이 있나 확인, at: 쿠버네티스 API }
  - { from: 쿠버네티스 API, to: 노트북 파드, t: 생성 승인, dash: true, tone: red }
```

그림처럼 노트북이 직접 파드를 만들면 요청자는 노트북의 서비스 계정입니다. 감사 로그에 파드 생성 요청을 남기도록 설정했다면 `user.username`을 봅니다. 사람 이름으로만 검색하면 이 요청을 놓칩니다.

아래는 Red Hat 공개 이슈에 실린 파드 생성 감사 로그 한 건에서 필드 몇 개만 뽑고, 그림에 맞춰 계정과 자원 이름을 바꾼 예시입니다.

```json
{
  "level": "RequestResponse",
  "verb": "create",
  "user": {"username": "system:serviceaccount:team-a:notebook"},
  "objectRef": {"resource": "pods", "namespace": "team-a"},
  "responseObject": {"metadata": {"name": "train-5rwd7"}},
  "requestReceivedTimestamp": "2021-01-12T10:23:03.068654Z"
}
```

예시에서는 `team-a`의 서비스 계정 `notebook`이 파드 생성을 요청했습니다. 응답 본문까지 기록하는 설정이라 `responseObject`에 파드 이름 `train-5rwd7`이 남았습니다. 마지막 줄은 API 서버가 요청을 받은 UTC 시각입니다.

## GPU가 바빠진 시각부터 맞춰 봅니다

GPU 사용률이 치솟은 서버와 시각을 찾습니다. 내 PC의 `kubectl`이 조사할 클러스터를 가리키고, 전체 네임스페이스의 파드를 조회할 권한이 있어야 합니다.

내 PC에서 파드 목록을 봅니다. 아래는 `kubectl` 공식 문서의 [열 지정 형식](https://kubernetes.io/docs/reference/kubectl/#custom-columns)을 따른 예시입니다.

```console
$ kubectl get pods -A \
  -o custom-columns=NS:.metadata.namespace,NAME:.metadata.name,NODE:.spec.nodeName
NS       NAME          NODE
...
team-a   train-5rwd7   web-01
...
```

`NODE`가 해당 서버인 줄의 `NS`와 `NAME`으로 내 PC에서 파드 설정을 엽니다. 아래는 [NVIDIA 장치 플러그인의 GPU 요청 예시](https://github.com/NVIDIA/k8s-device-plugin)를 `kubectl` 출력 형식으로 줄인 겁니다.

```console
$ kubectl get pod -n team-a train-5rwd7 -o yaml
...
    resources:
      limits:
        nvidia.com/gpu: "1"
...
```

NVIDIA 장치 플러그인에서 `nvidia.com/gpu: "1"`은 GPU 한 개를 요청했다는 뜻입니다. 지금 쓰는지는 알려 주지 않습니다.

같은 설정에서 컨테이너마다 시작 명령(`command`)과 인자(`args`)를 봅니다. **이미 떠 있던 노트북에서 나중에 실행한 코드는 여기에 남지 않습니다.**

GPU가 여전히 바쁘다면 해당 리눅스 노드에서 GPU를 쓰는 프로세스를 찾습니다. NVIDIA 드라이버와 함께 설치한 `nvidia-smi`를 씁니다. NVIDIA 공식 문서에 나온 출력입니다.

```console
$ nvidia-smi
...
+---------------------------------------------------------------------+
| Processes:                                               GPU Memory |
|  GPU       PID   Type   Process name                     Usage      |
|=====================================================================|
|    0      8962      C   python                             15465MiB |
|    1      8963      C   python                             15467MiB |
+---------------------------------------------------------------------+
```

GPU 0을 쓰는 파이썬의 프로세스 번호(`PID`)는 `8962`입니다. 아래 명령들의 `8962`는 실제 PID로 바꿉니다.

같은 노드에서 `sudo ps -ww -p 8962 -o lstart,args`로 시작 시각과 실행 인자를 봅니다. 이미 실행 중인 파이썬에서 노트북 코드를 돌리면 PID와 시작 시각은 그대로입니다.

같은 노드에서 `sudo cat /proc/8962/cgroup`으로 프로세스가 속한 자원 관리 그룹을 봅니다. systemd cgroup 드라이버와 containerd를 쓰는 노드라면 경로 끝이 `cri-containerd-<컨테이너 ID>.scope` 꼴입니다. 이 ID를 파드 설정의 `status.containerStatuses` 아래 `containerID`와 대조합니다.

이제 외부 연결을 봅니다. 파드는 노드와 다른 네트워크 네임스페이스를 쓰므로 노드에서 `ss`를 실행하면 파드의 연결이 안 나옵니다. 같은 노드에서 `sudo nsenter -t 8962 -n ss -tnp`로 그 프로세스의 네트워크 네임스페이스에서 TCP 연결을 봅니다. `Peer Address:Port` 열에 학습 데이터 저장소가 아닌 바깥 주소가 있는지 봅니다. 여러 채굴기가 계산을 나눠 맡는 곳을 채굴 풀이라고 합니다. 학습용 파드가 채굴 풀과 계속 통신한다면 GPU 사용률보다 뚜렷한 단서입니다.

## 파드를 지우기 전에 증거부터 남깁니다

파드를 지우면 프로세스와 메모리의 증거도 사라집니다. 먼저 내 PC에서 파드 설정과 컨테이너 로그를 작업 폴더에 보관합니다. 노트북 파일도 따로 복사해 둡니다.

```bash
work=$(mktemp -d) &&
kubectl get pod -n team-a train-5rwd7 -o yaml > "$work/pod.yaml" &&
kubectl logs -n team-a train-5rwd7 --all-containers > "$work/logs.txt"
```

그다음 NetworkPolicy로 그 파드의 외부 연결부터 막습니다(CNI가 지원해야 합니다). 이어서 대시보드가 어떻게 노출됐는지 찾습니다. 내 PC에서 `kubectl get svc -A --field-selector spec.type=LoadBalancer`로 공인 주소가 붙을 수 있는 서비스를 찾습니다. `kubectl get ingress -A`로 Ingress도 봅니다.

## 대시보드를 열기 전에

대시보드의 불필요한 공인 주소를 없애고 로그인을 거치게 합니다. 로그아웃한 뒤 다시 접속하면 작업 화면이 열리지 않아야 합니다. 조회 전용 계정으로는 작업을 실행할 수 없는지도 확인합니다.

네트워크 플러그인이 `NetworkPolicy`를 지원한다면 학습용 파드의 외부 연결도 필요한 곳만 허용합니다. 시험 환경에서 DNS 조회와 학습 데이터 읽기가 되는지 봅니다. 허용 목록에 없는 시험 서버로는 새 연결이 막혀야 합니다.

노트북 파드의 `spec.serviceAccountName`에서 계정 이름을 찾습니다. 그 계정을 대신할 권한(`impersonate`)이 있다면 내 PC에서 파드 생성 권한을 확인합니다. 아래는 쿠버네티스 [공식 문서의 권한 조회 형식](https://kubernetes.io/docs/reference/access-authn-authz/authorization/#checking-api-access)을 따른 예시입니다.

```console
$ kubectl auth can-i create pods -n team-a --as=system:serviceaccount:team-a:notebook
yes
```

노트북에서 파드를 만들 일이 없다면 이 계정에 부여한 역할에서 파드 생성 권한을 뺍니다. 다른 계정과 역할을 공유한다면 노트북에 필요한 권한만 따로 묶어 줍니다. 내 PC에서 같은 명령으로 다시 확인합니다. 공식 문서처럼 권한이 없으면 `no`가 나옵니다.

```console
$ kubectl auth can-i create pods -n team-a --as=system:serviceaccount:team-a:notebook
no
```
