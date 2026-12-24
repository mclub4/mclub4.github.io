---
title: "GPU 서버가 남의 채굴기로 바뀌기까지"
description: "로그인 없이 열어 둔 Kubeflow 대시보드에서 누군가 공식 TensorFlow 이미지로 채굴기를 돌렸습니다."
category: security
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "Kubeflow에서 노트북을 만들거나 파이프라인을 만들어 실행할 수 있으면 서버에서 자기 코드를 돌릴 수 있습니다."
  - "공식 TensorFlow 이미지로도 채굴기를 돌릴 수 있습니다. 파드의 실행 명령과 외부 연결을 함께 봅니다."
  - "대시보드에 로그인한 사람 중에서도 작업을 맡은 사람에게만 실행 권한을 줍니다."
tags: [Kubeflow, GPU, 채굴기, TensorFlow, 서비스 계정]
needs: [pod-deployment-service]
next: [miner-proxy, tmp-first]
sources:
  - { t: "Microsoft, 2020년 6월 10일. Kubeflow 대시보드 노출과 노트북 권한", u: "https://www.microsoft.com/en-us/security/blog/2020/06/10/misconfigured-kubeflow-workloads-are-a-security-risk/" }
  - { t: "Microsoft, 2021년 6월 8일. TensorFlow 파드에서 발견한 채굴기", u: "https://techcommunity.microsoft.com/blog/microsoftdefendercloudblog/new-large-scale-campaign-targets-kubeflow/2425750" }
  - { t: "쿠버네티스 문서. 컨테이너의 명령과 인자", u: "https://kubernetes.io/docs/tasks/inject-data-application/define-command-argument-container/" }
  - { t: "쿠버네티스 문서. 보안 점검 목록", u: "https://kubernetes.io/docs/concepts/security/security-checklist/" }
  - { t: "쿠버네티스 문서. 네임스페이스별 자원 한도", u: "https://kubernetes.io/docs/concepts/policy/resource-quotas/" }
---

어젯밤에 인공지능 학습이 끝났습니다. 아침에 보니 서버의 GPU 사용률이 여전히 100%입니다. 팀원들에게 물어봐도 새로 학습을 시작한 사람은 없습니다. 밤새 무슨 계산을 한 걸까요?

서버에서 돌아가는 파드의 설정을 열어 보니 익숙한 이름이 나옵니다. 학습에 늘 쓰던 TensorFlow 이미지입니다. 그런데 이미지 이름만으로는 알 수 없는 게 있습니다. **그 이미지로 무슨 명령을 실행했을까요?**

## 이미지와 실행 명령은 따로 정합니다

쿠버네티스에서 한 번 실행하고 끝낼 작업을 Job으로 만들어 봅니다. `--dry-run=client`를 붙이면 서버에 작업을 맡기지 않고 설정만 볼 수 있습니다.

```console
$ kubectl create job demo --image=tensorflow/tensorflow:latest-gpu \
  --dry-run=client -o yaml -- python3 -V
...
      containers:
      - command:
        - python3
        - -V
        image: tensorflow/tensorflow:latest-gpu
        name: demo
...
```

`image`에는 GPU용 TensorFlow가 적혀 있습니다. 그 위의 `command` 두 줄을 이어 읽으면 `python3 -V`입니다. 파이썬 버전만 찍고 끝나는 명령입니다. 파드에 `command`를 적으면 이미지에 정해 둔 기본 명령 대신 그 명령이 실행되기 때문입니다.

Microsoft가 2021년 6월에 공개한 채굴 공격도 이 점을 이용했습니다. 공격자가 쓴 이미지는 TensorFlow가 공식 계정으로 배포한 그대로였습니다. 채굴기를 실행하는 명령은 파드 설정에 있었습니다. 이미지 이름만 검사했다면 평소 학습 작업과 구별하기 어려웠겠죠.

## 누가 파드를 만들어 줬을까

Kubeflow는 쿠버네티스에서 기계 학습 작업을 관리하는 도구입니다. 웹 화면인 대시보드에서 파이프라인을 만들고 실행할 수 있습니다. 파이프라인은 데이터 손질, 학습, 평가처럼 차례로 할 일을 묶어 놓은 겁니다.

각 단계에서 어떤 컨테이너를 띄울지는 작업을 만드는 사람이 정합니다. 2021년에는 공격자가 이 기능으로 CPU와 GPU에 각각 다른 채굴 작업을 맡겼습니다.

```flow
title: 대시보드에서 시작한 채굴 작업
dir: down
steps:
  - t: 공개 대시보드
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

그런데 외부 사람이 어떻게 대시보드를 썼을까요? Microsoft가 앞서 2020년 6월에 낸 보고서에 한 가지 경로가 나옵니다.

당시 대시보드는 클러스터 안에서만 열렸습니다. 밖에서 보려면 `kubectl port-forward`를 실행했습니다. 내 컴퓨터의 포트를 클러스터 안의 서비스에 연결하는 명령입니다.

일부 사용자는 대시보드 앞에 있는 서비스의 종류를 `LoadBalancer`로 바꿨습니다. 이들 환경에서는 인터넷에서 바로 접속할 수 있는 공인 주소가 생겼습니다. 로그인도 필요 없어서 주소를 알아낸 사람은 누구나 새 작업을 만들 수 있었습니다.

## 노트북 하나에서 다른 파드까지

대시보드에는 코드를 조금씩 나눠 실행해 볼 수 있는 주피터 노트북도 있습니다. 브라우저에 코드를 입력하면 실제로 계산하는 곳은 클러스터 안의 노트북 파드입니다.

파드 안의 프로그램이 쿠버네티스에 요청을 보낼 때 쓰는 계정을 서비스 계정이라고 합니다. 토큰은 그 계정임을 증명하는 값입니다. 2020년 보고서에 나온 노트북에는 같은 네임스페이스에 컨테이너를 더 띄울 권한이 있었습니다. 네임스페이스는 클러스터 안에서 팀이나 작업별로 자원을 나눠 두는 구역입니다.

```seq
title: 새 파드를 요청한 계정은 누구일까
actors: [공격자, 노트북 파드, 쿠버네티스 API]
msgs:
  - { from: 공격자, to: 노트북 파드, t: 코드 실행 }
  - { from: 노트북 파드, to: 쿠버네티스 API, t: 새 파드 생성 요청, d: 서비스 계정 토큰을 보냅니다, tone: blue }
  - { note: 이 계정에 생성 권한이 있나 확인, at: 쿠버네티스 API }
  - { from: 쿠버네티스 API, to: 노트북 파드, t: 생성 승인, dash: true, tone: red }
```

쿠버네티스에서 감사 로그를 켜 두면 누가 어떤 요청을 보냈는지 남습니다. 이때 새 파드를 요청한 주체로 기록되는 건 노트북의 서비스 계정입니다. 사람 이름으로만 검색하면 이 요청을 놓칩니다.

## GPU가 바빠진 시각부터 맞춰 봅니다

GPU 사용 기록에서 사용률이 치솟은 서버와 시각을 찾습니다. `kubectl get pods -A -o wide`로 모든 네임스페이스의 파드를 펼쳐 봅니다. `NODE`가 그 서버인 줄에서 낯선 네임스페이스나 파드가 있는지 봅니다.

`AGE`는 파드가 생긴 뒤 흐른 시간입니다. 어젯밤부터 바빴다면 그 무렵 생긴 파드부터 살펴봅니다. 이미 떠 있던 노트북에서도 새 코드를 실행할 수 있으니 오래된 파드도 확인합니다.

가령 `team-a`에 있는 `demo`가 눈에 띄었다면 이렇게 설정을 엽니다.

```bash
kubectl get pod -n team-a demo -o yaml
```

컨테이너마다 시작 명령인 `command`와 그 명령에 넘긴 값인 `args`를 확인합니다. 같은 시각에 그 파드가 어디로 접속했는지도 네트워크 기록에서 찾습니다. 여러 채굴기가 계산을 나눠 맡는 곳을 채굴 풀이라고 합니다. 학습용 파드가 채굴 풀과 계속 통신한다면 GPU 사용률보다 더 뚜렷한 단서입니다.

## 대시보드를 열기 전에

가끔 쓰는 대시보드라면 공인 주소를 없애고 `port-forward`로 접속합니다. 여럿이 웹으로 써야 한다면 로그인을 거치게 합니다. 화면을 볼 사람과 작업을 실행할 사람의 권한을 나눕니다. 노트북의 서비스 계정에서도 파드를 만들 일이 없으면 그 권한을 뺍니다.

파드를 만들 때는 허용한 이미지만 쓸 수 있게 합니다. 앞에서 본 것처럼 공식 이미지 안에서도 다른 프로그램을 돌릴 수 있습니다. 그래서 파드가 밖으로 연결할 수 있는 곳도 정해 둡니다.

`NetworkPolicy`는 파드가 주고받는 통신을 제한하는 규칙입니다. 학습용 파드에서 나가는 연결은 기본적으로 막아 둡니다. 그런 다음 주소를 찾는 데 쓰는 DNS 서버와 학습 데이터 저장소처럼 필요한 곳만 허용합니다. 클러스터의 네트워크 플러그인이 이 규칙을 지원해야 합니다.

`ResourceQuota`로는 네임스페이스마다 요청할 수 있는 GPU 수를 제한합니다. 한 팀의 작업이 다른 팀 몫까지 차지하는 일을 줄일 수 있습니다. 다만 이미 할당받은 GPU로 무슨 계산을 하는지까지 가려내지는 못합니다.
