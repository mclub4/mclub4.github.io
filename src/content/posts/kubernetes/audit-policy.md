---
title: "누가 운영 Deployment를 지웠는지 쿠버네티스는 기억할까"
description: "이벤트에는 남지 않는 삭제 요청자를 API 서버 감사 로그로 찾고, Secret 본문은 남기지 않는 감사 정책을 한 대씩 적용합니다."
category: kubernetes
level: 2
date: 2026-12-28
checked: 2026-12-28
tldr:
  - "쿠버네티스 이벤트에는 요청한 사람이 적히지 않고, 기본 1시간이 지나면 지워집니다. 누가 무엇을 지웠는지는 kube-apiserver의 감사 로그에 남습니다."
  - "감사 정책은 규칙을 위에서부터 보고 처음 맞는 규칙 하나의 수준만 씁니다. Secret과 ConfigMap을 Metadata로 낮추는 규칙은 본문을 남기는 규칙보다 위에 둡니다."
  - "--audit-policy-file을 주지 않으면 감사 로그를 남기지 않습니다. 컨트롤 플레인 노드마다 정책을 켜고, 각 노드의 로그를 모두 찾아봅니다."
tags: [쿠버네티스, 감사 로그, audit policy, kube-apiserver, jq, 정적 파드]
needs: [rbac-scope, sa-token]
next: [anonymous-auth, admission-webhook]
sources:
  - { t: "쿠버네티스 공식 문서, Auditing(단계, 수준, 로그 백엔드)", u: "https://kubernetes.io/docs/tasks/debug/debug-cluster/audit/" }
  - { t: "쿠버네티스 공식 문서, audit.k8s.io/v1 Event와 Policy 참조", u: "https://kubernetes.io/docs/reference/config-api/apiserver-audit.v1/" }
  - { t: "쿠버네티스 공식 문서, kube-apiserver 명령행 옵션", u: "https://kubernetes.io/docs/reference/command-line-tools-reference/kube-apiserver/" }
  - { t: "쿠버네티스 v1.38.0 소스, 감사 정책 규칙을 고르는 코드", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/apiserver/pkg/audit/policy/checker.go#L64-L80" }
  - { t: "쿠버네티스 v1.38.0 소스, 감사 로그 파일의 기본값", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/apiserver/pkg/server/options/audit.go#L144-L170" }
---

아침에 출근해 보니 운영 네임스페이스 `shop`에서 `web` Deployment가 사라졌습니다. 어젯밤 작업한 사람이 여럿이라 누가 지웠는지 알아야 합니다. 그런데 이벤트 목록은 비어 있고, API 서버의 감사 로그는 켜 두지 않았습니다.

## 이벤트에는 지운 사람이 없습니다

내 PC에서 `shop`의 이벤트를 조회합니다. 아래는 kubectl의 출력 형식을 따른 예시입니다.

```console
$ kubectl get events -n shop
No resources found in shop namespace.
```

이벤트는 파드가 멈췄다는 식으로 자원에 일어난 일을 적습니다. kube-apiserver는 이벤트를 [`--event-ttl`](https://kubernetes.io/docs/reference/command-line-tools-reference/kube-apiserver/) 동안만 보관하고, 기본값은 1시간입니다. 남아 있었더라도 이벤트에는 삭제를 요청한 계정이 없습니다.

요청한 계정은 감사 로그(audit log)에 남습니다. 감사 로그는 API 서버가 받은 요청을 누가, 언제, 어디서, 무엇에 보냈는지 적은 기록입니다. 다만 `--audit-policy-file`을 주지 않으면 [아무것도 남기지 않습니다](https://kubernetes.io/docs/tasks/debug/debug-cluster/audit/#audit-policy). 지나간 삭제는 찾을 수 없으니 다음을 대비해 지금 켭니다.

## 요청 하나가 단계마다 기록을 남깁니다

API 서버는 요청을 처리하는 단계(stage)마다 감사 이벤트를 만듭니다. 요청을 받자마자 `RequestReceived`, 응답을 다 보낸 뒤 `ResponseComplete`입니다. watch처럼 오래 이어지는 요청은 응답 헤더를 보낼 때 `ResponseStarted`, 처리 중 panic이 나면 `Panic`도 남깁니다.

```seq
title: kubectl delete 한 번이 남기는 감사 이벤트
desc: "정책에서 RequestReceived를 빼지 않은 경우입니다."
actors: [kubectl, API 서버, 감사 로그]
msgs:
  - { from: kubectl, to: API 서버, t: DELETE web, d: apps/v1 deployments }
  - { from: API 서버, to: 감사 로그, t: RequestReceived, d: 아직 결과가 없습니다 }
  - { note: "인증 → 인가 → 삭제", at: API 서버 }
  - { from: API 서버, to: kubectl, t: 200, dash: true }
  - { from: API 서버, to: 감사 로그, t: ResponseComplete, d: 응답 코드가 들어갑니다, tone: green }
```

같은 요청의 이벤트는 `auditID`가 같습니다. 누가 지웠는지는 응답 코드까지 담긴 `ResponseComplete`로 충분합니다. 얼마나 자세히 남길지는 수준(level)으로 정합니다.

| 수준 | 남기는 내용 |
| --- | --- |
| `None` | 남기지 않음 |
| `Metadata` | 요청한 사용자, 시각, 자원, 동작(verb) 등. 요청과 응답의 본문은 뺌 |
| `Request` | `Metadata`에 요청 본문을 더함 |
| `RequestResponse` | `Request`에 응답 본문을 더함 |

본문은 자원 요청에만 더합니다. `/healthz` 같은 경로의 요청에는 본문을 남기지 않습니다.

## 규칙은 위에서 처음 맞는 하나만 씁니다

감사 정책(audit policy)은 이 수준을 고르는 규칙 목록입니다. API 서버는 규칙을 위에서부터 차례로 맞춰 보다가 [처음 맞은 규칙의 수준](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/apiserver/pkg/audit/policy/checker.go#L64-L80)을 씁니다. 맞는 규칙이 하나도 없으면 `None`입니다.

Secret은 비밀번호 같은 값을 담는 자원입니다. Secret을 만드는 요청의 본문과 Secret을 읽은 응답의 본문에는 그 값이 들어갑니다. 그래서 Secret에 `Request`나 `RequestResponse`가 걸리지 않도록 규칙의 순서를 정해야 합니다.

```compare
title: 같은 두 규칙, 다른 순서
desc: "kubectl create secret 요청이 들어온 경우입니다."
panels:
  - t: 넓은 규칙이 위
    tone: red
    steps:
      - "1번 규칙 맞음 | 기본 그룹 전체를 Request로"
      - "2번 규칙은 보지 않음 | secrets를 Metadata로"
      - "비밀 값이 로그에 남음 | 요청 본문의 data"
  - t: 좁은 규칙이 위
    tone: green
    steps:
      - "1번 규칙 맞음 | secrets를 Metadata로"
      - "2번 규칙은 보지 않음 | 기본 그룹 전체를 Request로"
      - "누가 만들었는지만 남음 | 본문은 빠짐"
```

kubeadm으로 만든 클러스터의 첫 컨트롤 플레인 노드 `cp-01`에서 정책을 `/etc/kubernetes/audit-policy.yaml`로 저장합니다. 같은 이름의 파일이 있으면 `test`가 실패해 덮어쓰지 않고 멈춥니다.

```bash
sudo test ! -e /etc/kubernetes/audit-policy.yaml &&
sudo tee /etc/kubernetes/audit-policy.yaml > /dev/null <<'YAML'
apiVersion: audit.k8s.io/v1
kind: Policy
omitStages:
  - RequestReceived
rules:
  - level: Metadata
    resources:
      - group: ""
        resources: ["secrets", "configmaps"]
  - level: None
    verbs: ["get", "list", "watch"]
  - level: Request
    resources:
      - group: "apps"
  - level: Metadata
YAML
```

첫 규칙은 Secret과 ConfigMap을 `Metadata`로 잡습니다. 읽기를 거르는 둘째 규칙보다 위에 있어 Secret을 누가 읽었는지도 남습니다. 컨트롤러가 끊임없이 보내는 나머지 읽기(`get`, `list`, `watch`)는 남기지 않습니다.

셋째 규칙은 Deployment가 속한 `apps` 그룹의 변경 요청에 본문을 남깁니다. 파드 템플릿의 `env`에 비밀 값을 직접 적었다면 그 값도 남습니다. 마지막 규칙은 나머지를 모두 `Metadata`로 남기고, `omitStages`는 모든 요청에서 `RequestReceived`를 뺍니다.

## 컨트롤 플레인 노드 한 대에 먼저 켭니다

kubeadm 클러스터의 kube-apiserver는 [정적 파드](/posts/kubeadm-certs/)라서 `/etc/kubernetes/manifests`의 파일이 바뀌면 kubelet이 다시 띄웁니다. `cp-01`에서 지금 매니페스트를 root만 읽는 새 작업 폴더에 두 벌 복사합니다. `.orig`는 되돌릴 때 쓰고, 다른 하나를 고칩니다. 두 벌 모두 `manifests` 폴더에 두면 안 됩니다. kubelet은 그 폴더에서 [점으로 시작하지 않는 파일](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/config/file.go#L159-L161)을 모두 읽습니다. 출력은 폴더 경로의 예시입니다.

```console
$ work=$(sudo mktemp -d /root/audit-work.XXXXXXXX) &&
    m=/etc/kubernetes/manifests/kube-apiserver.yaml &&
    sudo cp -p "$m" "$work/kube-apiserver.yaml.orig" &&
    sudo cp -p "$m" "$work/kube-apiserver.yaml" &&
    echo "$work"
/root/audit-work.Qm3xT8vA
```

같은 셸에서 `sudo vi "$work/kube-apiserver.yaml"`로 사본을 열고 세 군데에 줄을 넣습니다. `manifests` 폴더의 파일을 바로 고치면 편집기가 남기는 `kube-apiserver.yaml~` 같은 백업 파일도 kubelet이 읽을 수 있습니다. 경로와 볼륨은 [공식 문서의 예](https://kubernetes.io/docs/tasks/debug/debug-cluster/audit/#log-backend)를 따랐습니다.

```yaml
spec:
  containers:
  - command:
    - kube-apiserver
    ...
    - --audit-policy-file=/etc/kubernetes/audit-policy.yaml
    - --audit-log-path=/var/log/kubernetes/audit/audit.log
    - --audit-log-maxage=30
    - --audit-log-maxbackup=10
    - --audit-log-maxsize=100
    ...
    volumeMounts:
    ...
    - mountPath: /etc/kubernetes/audit-policy.yaml
      name: audit
      readOnly: true
    - mountPath: /var/log/kubernetes/audit/
      name: audit-log
  ...
  volumes:
  ...
  - name: audit
    hostPath:
      path: /etc/kubernetes/audit-policy.yaml
      type: File
  - name: audit-log
    hostPath:
      path: /var/log/kubernetes/audit/
      type: DirectoryOrCreate
```

다 고쳤으면 같은 셸에서 사본을 `manifests` 폴더에 넣습니다.

```console
$ sudo cp "$work/kube-apiserver.yaml" /etc/kubernetes/manifests/kube-apiserver.yaml
```

`--audit-log-maxsize=100`은 파일이 100MiB가 되면 새 파일로 넘기고, 지난 파일은 30일 안의 것을 10개까지 둡니다. 그래서 이 노드의 감사 로그는 100MiB × (10 + 1) = 1,100MiB를 넘지 않습니다. v1.36부터는 세 값을 생략해도 [100MiB, 366일, 100개](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/apiserver/pkg/server/options/audit.go#L156-L159)가 기본입니다. v1.35까지는 크기만 로그 회전 라이브러리의 기본값인 100MiB로 넘기고, 지난 파일은 지우지 않았습니다.

잠시 뒤 `cp-01`에서 이 노드의 API 서버 상태를 봅니다. 익명 요청으로 `/readyz`를 읽을 수 있는 [기본 설정](/posts/anonymous-auth/)일 때 준비가 끝나면 `ok`가 나옵니다.

```console
$ curl -sk https://127.0.0.1:6443/readyz
ok
```

같은 노드에서 마지막 감사 이벤트의 세 칸을 봅니다. kubelet의 [Lease 갱신](https://kubernetes.io/docs/concepts/architecture/leases/)은 `update` 요청이라 곧바로 쌓입니다. 출력은 Event 참조의 칸 이름을 따른 예시이고, 마지막 줄은 다른 요청일 수도 있습니다.

```console
$ sudo tail -n 1 /var/log/kubernetes/audit/audit.log | jq -c '{level, stage, verb}'
{"level":"Metadata","stage":"ResponseComplete","verb":"update"}
```

`ok`가 나오지 않거나 로그 파일이 생기지 않으면 `cp-01`의 같은 셸에서 `.orig`로 매니페스트를 되돌리고 정책 파일을 지웁니다. kubelet이 옛 설정으로 파드를 다시 띄웁니다.

```bash
sudo cp -p "$work/kube-apiserver.yaml.orig" \
    /etc/kubernetes/manifests/kube-apiserver.yaml &&
  sudo rm /etc/kubernetes/audit-policy.yaml
```

`cp-01`이 정상이면 다른 컨트롤 플레인 노드에도 정책 파일 저장부터 같은 순서로 한 대씩 적용하고, 며칠 뒤 작업 폴더를 지웁니다. `kubeadm upgrade`는 [나중에 바꾼 설정을 덮어쓸 수 있으니](https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-reconfigure/) `kubeadm-config` ConfigMap의 `apiServer.extraArgs`와 `extraVolumes`에도 같은 값을 적습니다.

## 지운 사람을 jq로 찾습니다

요청 하나는 API 서버 한 대가 처리하므로 컨트롤 플레인 노드마다 찾습니다. jq가 설치된 `cp-01`에서 지난 파일까지 읽습니다. 출력은 Event 참조의 칸에 맞춘 예시입니다.

```console
$ sudo sh -c 'cat /var/log/kubernetes/audit/audit*.log' |
  jq 'select(.verb == "delete" and .objectRef.resource == "deployments"
        and .objectRef.namespace == "shop" and .objectRef.name == "web")
      | {time: .stageTimestamp, user: .user.username,
         ip: .sourceIPs[-1], code: .responseStatus.code, agent: .userAgent}'
{
  "time": "2026-12-28T00:41:07.512839Z",
  "user": "jane",
  "ip": "192.0.2.25",
  "code": 200,
  "agent": "kubectl/v1.38.0 (linux/amd64) kubernetes/bc998a1"
}
```

`user`는 인증을 마친 계정이고 `code` 200은 삭제가 성공했다는 뜻입니다. 프로그램이 서비스 계정으로 지웠다면 `system:serviceaccount:<네임스페이스>:<이름>` 꼴의 [서비스 계정](/posts/sa-token/)이 찍힙니다.

`sourceIPs`에는 `X-Forwarded-For` 헤더의 주소 뒤에 실제 연결 주소가 붙습니다. [API 참조](https://kubernetes.io/docs/reference/config-api/apiserver-audit.v1/#audit-k8s-io-v1-Event)대로 마지막 주소 말고는 클라이언트가 지어낼 수 있어 `[-1]`만 골랐습니다. 앞에 부하 분산기가 있으면 이 주소가 부하 분산기일 수 있습니다. `userAgent`도 클라이언트가 적은 값이라 참고만 합니다.

RBAC이 거절한 요청도 정책에 맞으면 `code` 403과 함께 남습니다. 위 정책에서는 Secret과 ConfigMap이 아닌 자원의 읽기는 거절돼도 `None`이라 남지 않습니다. `annotations`의 `authorization.k8s.io/decision`은 `forbid`입니다. [권한 오류](/posts/rbac-scope/)를 받은 계정이 무엇을 요청했는지도 이렇게 찾습니다.

> [!WARNING]
> 로그 백엔드는 기본으로 `blocking` 방식이라 API 서버가 이벤트를 쓴 뒤에 응답합니다. `RequestResponse`를 모든 자원에 걸면 `list` 응답 전체가 로그에 들어가 디스크 쓰기와 응답 시간이 늘어납니다. API 서버의 메모리도 더 씁니다.
