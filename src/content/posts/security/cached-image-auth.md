---
title: "다른 팀이 받아 둔 비공개 이미지를 내 파드가 쓸 수 있을까"
description: "pull secret이 없는 파드가 노드에 남은 비공개 이미지로 뜨는 조건과, kubelet이 이미지를 받은 자격 증명을 기록해 다시 확인하는 동작을 노드에서 확인합니다."
category: security
level: 2
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "imagePullPolicy가 IfNotPresent이고 이미지가 노드에 있을 때, KubeletEnsureSecretPulledImages가 꺼진 kubelet은 레지스트리 인증 없이 그 이미지를 씁니다. 같은 노드의 다른 팀 파드도 이미지 이름만 알면 실행할 수 있습니다."
  - "쿠버네티스 1.35부터 이 기능이 기본으로 켜집니다. kubelet은 이미지를 받은 secret을 기록하고, 다른 자격 증명으로 요청하면 레지스트리에 다시 인증합니다."
  - "기본 정책 NeverVerifyPreloadedImages는 받은 기록이 없는 이미지를 확인하지 않습니다. 기능이 켜지기 전부터 노드에 있던 이미지도 여기에 들어가므로 노드마다 찾아서 AlwaysVerify 등으로 막습니다."
tags: [imagePullPolicy, imagePullSecrets, kubelet, 이미지 캐시, 멀티테넌시, 쿠버네티스]
needs: [image-digest, psa-multitenant]
next: [rbac-scope, sa-token]
sources:
  - { t: "쿠버네티스 문서, 이미지 pull 자격 증명 확인", u: "https://kubernetes.io/docs/concepts/containers/images/#ensureimagepullcredentialverification" }
  - { t: "쿠버네티스 블로그, v1.33 Ensure Secret Pulled Images 알파", u: "https://kubernetes.io/blog/2025/05/12/kubernetes-v1-33-ensure-secret-pulled-images-alpha/" }
  - { t: "KEP-2535, Ensure Secret Pulled Images", u: "https://github.com/kubernetes/enhancements/tree/f14d7a29aef265cbe175e3fc7108366015163004/keps/sig-node/2535-ensure-secret-pulled-images" }
  - { t: "쿠버네티스 v1.38.0 소스, 자격 증명 기록과 비교", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/images/pullmanager/image_pull_manager.go#L184-L326" }
  - { t: "쿠버네티스 v1.38.0 소스, kubelet 설정의 확인 정책", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/kubelet/config/v1beta1/types.go#L309-L330" }
---

팀 A와 팀 B가 노드를 함께 쓰는 클러스터를 1.34부터 차례로 올려 지금은 v1.38입니다. 팀 B가 팀 A의 비공개 이미지 `reg.example.com/team-a/report:1.0`을 적은 파드를 실수로 배포했습니다. 이 레지스트리의 pull secret이 없는데도 파드가 어떤 노드에서는 뜨고, 다른 노드에서는 `ImagePullBackOff`에 걸립니다.

아래를 따라 하면 어느 노드의 어떤 이미지가 인증 없이 쓰이는지 찾고, 한 노드씩 막고 되돌릴 수 있습니다. kubelet 설정 파일은 kubeadm이 쓰는 `/var/lib/kubelet/config.yaml`이라고 가정합니다.

## 노드마다 결과가 다른 이유는 이벤트에 나옵니다

pull secret은 레지스트리 계정 정보를 담은 Secret이고, 파드의 `imagePullSecrets`에 적어 씁니다. 먼저 secret이 하나도 없는 시험용 네임스페이스에서, 노드를 직접 지정한 파드를 노드마다 하나씩 띄웁니다. 클러스터 관리자 권한으로 내 PC에서 실행합니다. 같은 이름의 네임스페이스가 있으면 `create`가 실패해 멈춥니다. 컨테이너는 `true`만 실행하며, 이미지에 `true`가 없어도 이미지를 확인한 결과는 이벤트에 남습니다.

```bash
work=$(mktemp -d) && cd "$work" &&
kubectl create namespace image-probe &&
for node in node-a node-b; do
cat > "probe-$node.yaml" <<YAML
apiVersion: v1
kind: Pod
metadata: {name: probe-$node, namespace: image-probe}
spec:
  nodeName: $node
  restartPolicy: Never
  containers:
  - name: probe
    image: reg.example.com/team-a/report:1.0
    imagePullPolicy: IfNotPresent
    command: ["true"]
YAML
kubectl apply -f "probe-$node.yaml"
done
```

같은 셸에서 이미지 관련 이벤트를 봅니다. kubelet v1.38.0 소스의 [이벤트 문구](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/images/image_manager.go#L258-L381)를 따른 예시입니다. 긴 줄은 나누고, 레지스트리가 돌려준 오류는 `...`로 줄였습니다.

```console
$ fmt='{range .items[*]}{.involvedObject.name} {.reason}{"\n"}  {.message}{"\n"}{end}'
$ kubectl get events -n image-probe -o jsonpath="$fmt"
probe-node-a Pulled
  Container image "reg.example.com/team-a/report:1.0" already present on machine
  and can be accessed by the pod
probe-node-b Pulling
  Pulling image "reg.example.com/team-a/report:1.0"
probe-node-b Failed
  Failed to pull image "reg.example.com/team-a/report:1.0": ...
...
```

node-b에는 이미지가 없어서 kubelet이 자격 증명 없이 받으려다 레지스트리에서 거절당했습니다. node-a는 레지스트리에 묻지 않고 노드의 이미지를 썼습니다. 메시지 끝의 `and can be accessed by the pod`는 뒤에서 볼 확인 기능이 켜진 kubelet만 붙입니다. 기능이 켜져 있는데도 확인 없이 통과했습니다.

## kubelet은 이미지를 받은 자격 증명을 기록합니다

[`IfNotPresent`](/posts/image-digest/)는 노드에 이미지가 없을 때만 받는 정책입니다. 예전 kubelet은 이미지가 있으면 누가 요청했는지 보지 않았습니다. 이 문제는 2015년 12월에 [이슈 #18787](https://github.com/kubernetes/kubernetes/issues/18787)로 올라왔습니다.

그동안의 대책은 [AlwaysPullImages](https://kubernetes.io/docs/reference/access-authn-authz/admission-controllers/#alwayspullimages) 어드미션 컨트롤러였습니다. 모든 새 파드의 정책을 `Always`로 바꿔 컨테이너를 띄울 때마다 레지스트리에 매니페스트를 묻게 합니다. 레이어는 다시 받지 않지만, 레지스트리가 멈추면 이미지가 노드에 있어도 새 파드를 띄우지 못합니다.

[KEP-2535](https://github.com/kubernetes/enhancements/tree/f14d7a29aef265cbe175e3fc7108366015163004/keps/sig-node/2535-ensure-secret-pulled-images)는 kubelet 기능 게이트 `KubeletEnsureSecretPulledImages`로 이 문제를 다룹니다. 1.33에서 알파, 1.35에서 베타가 되며 기본으로 켜졌고 v1.38.0에서도 베타입니다.

kubelet은 이미지를 받은 뒤 노드의 `/var/lib/kubelet/image_manager/pulled/`에 기록을 남깁니다. 어느 secret(네임스페이스, 이름, UID)으로 받았는지와 계정 정보의 해시가 들어갑니다. 익명으로 받았거나 노드 공용 자격 증명으로 받았다면 그 노드의 모든 파드가 쓸 수 있다고 적습니다.

```tree
title: 노드에 있는 이미지를 요청받으면
root:
  t: 이미지가 노드에 있음
  d: imagePullPolicy IfNotPresent
  tone: ink
  children:
    - t: 받은 기록 없음
      d: 기본 정책이면 확인 없이 씀
      tone: red
    - t: 받은 기록 있음
      children:
        - { t: 같은 secret, d: 이름이나 해시가 같으면 씀, tone: green }
        - { t: 익명이나 노드 공용, d: 모든 파드가 씀, tone: green }
        - { t: 다른 자격 증명, d: 레지스트리에 다시 인증, tone: blue }
```

다시 인증할 때는 파드의 secret과 노드 공용 자격 증명으로 레지스트리에 요청하므로 접근을 허락할지는 레지스트리가 정합니다. 노드 공용 자격 증명이 그 저장소를 읽을 수 있으면 secret이 없는 파드도 받습니다. 기록은 이미지가 가비지 컬렉션으로 지워질 때 함께 지워집니다.

## 기록이 없는 이미지는 미리 받은 이미지로 봅니다

kubelet 설정의 `imagePullCredentialsVerificationPolicy`가 기록이 없는 이미지를 어떻게 다룰지 정합니다. 기능이 켜졌을 때의 기본값은 `NeverVerifyPreloadedImages`입니다. 값은 [v1.38.0 소스](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/images/pullmanager/image_pull_policies.go#L65-L130)대로 정리했습니다.

| 정책 | 노드에 있는 이미지를 쓸 때 |
| --- | --- |
| `NeverVerify` | 확인하지 않습니다. 접근은 기능을 끈 것과 같습니다 |
| `NeverVerifyPreloadedImages` | kubelet이 받은 기록이 없는 이미지는 확인하지 않습니다 |
| `NeverVerifyAllowlistedImages` | `preloadedImagesVerificationAllowlist`에 적은 이미지만 확인하지 않습니다 |
| `AlwaysVerify` | 모든 이미지를 확인합니다 |

기록이 없는 이미지는 kubelet이 아닌 다른 도구가 노드에 넣은 이미지로 봅니다. [공식 문서](https://kubernetes.io/docs/concepts/containers/images/#ensureimagepullcredentialverification)에 따르면 기능이 처음 켜질 때 노드에 있던 이미지도 모두 여기에 들어갑니다. kubelet에 아직 기록이 없기 때문입니다. **기능이 켜진 1.35보다 먼저 node-a가 받아 둔 팀 A 이미지가 이 경우입니다.**

node-a에 SSH로 들어가 기록이 없는 이미지를 찾습니다. 기록의 `imageRef`와 `crictl images -v`의 `ID`는 같은 값입니다. 기록 파일은 한 줄짜리 JSON입니다.

```bash
work=$(mktemp -d) && cd "$work" &&
sudo sh -c 'cat /var/lib/kubelet/image_manager/pulled/*' |
  grep -o '"imageRef":"[^"]*"' | cut -d'"' -f4 > recorded.txt &&
sudo crictl images -v |
  awk '/^ID: /{id=$2} /^RepoTags: /{print id, $2}' > on-node.txt &&
grep -v -F -f recorded.txt on-node.txt
```

마지막 명령이 기록 없는 이미지의 ID와 이름을 출력합니다. 위 명령의 출력 형식을 따른 예시이고 ID는 줄였습니다.

```text
sha256:... reg.example.com/team-a/report:1.0
...
```

노드를 만들 때 넣은 `registry.k8s.io`의 공개 이미지도 함께 나올 수 있습니다. 공식 문서는 미리 받은 이미지로 다루면 안 되는 이미지를 기능을 켜기 전에 노드에서 지우라고 권합니다. 지운 이미지는 다음에 받을 때 기록이 생깁니다.

## 한 노드에서 AlwaysVerify로 바꿉니다

`AlwaysVerify`로 바꾸면 기록이 없는 이미지도 처음 한 번은 레지스트리에 인증합니다. 성공하면 기록이 생겨 다음부터는 노드에서 확인합니다. 레지스트리에 닿지 못하는 노드가 미리 넣은 이미지로 돈다면, `NeverVerifyAllowlistedImages`로 그 이미지만 태그 없는 이름으로 목록에 둡니다.

node-a의 같은 작업 폴더에서 지금 설정을 저장하고 이 항목이 이미 있는지 봅니다.

```console
$ sudo cat /var/lib/kubelet/config.yaml > config.yaml.before
$ sudo grep -n imagePullCredentialsVerificationPolicy /var/lib/kubelet/config.yaml
```

아무것도 나오지 않을 때만 다음 블록으로 맨 끝에 한 줄을 더하고 kubelet을 다시 시작합니다. 줄이 이미 있으면 그 줄의 값을 고칩니다. kubelet을 다시 시작해도 실행 중인 컨테이너는 그대로 돕니다.

```bash
printf 'imagePullCredentialsVerificationPolicy: AlwaysVerify\n' |
  sudo tee -a /var/lib/kubelet/config.yaml &&
sudo systemctl restart kubelet && systemctl is-active kubelet
```

내 PC에서 kubelet이 실제로 쓰는 값을 확인합니다. 출력은 위 설정을 넣었을 때의 값입니다.

```console
$ kubectl get --raw /api/v1/nodes/node-a/proxy/configz |
    jq -r .kubeletconfig.imagePullCredentialsVerificationPolicy
AlwaysVerify
```

내 PC의 첫 작업 폴더와 셸에서 node-a의 시험 파드를 다시 만들고 이벤트를 봅니다. 앞과 같은 소스 문구를 따른 예시이고, 맨 위 `...`는 지운 파드의 이벤트입니다.

```console
$ kubectl delete pod -n image-probe probe-node-a && kubectl apply -f probe-node-a.yaml
pod "probe-node-a" deleted from image-probe namespace
pod/probe-node-a created
$ kubectl get events -n image-probe --field-selector involvedObject.name=probe-node-a \
    -o jsonpath="$fmt"
...
probe-node-a Pulling
  Pulling image "reg.example.com/team-a/report:1.0"
probe-node-a Failed
  Failed to pull image "reg.example.com/team-a/report:1.0": ...
```

이제 node-a도 secret이 없는 파드에 이미지를 내주지 않습니다(노드 공용 자격 증명이 없을 때). 팀 A의 파드는 이 노드에서 다시 뜰 때 자기 secret으로 한 번 인증하고, 그 뒤로는 기록으로 통과합니다. 문제가 없으면 다른 노드에 같은 순서로 넓힙니다.

되돌릴 때는 node-a의 작업 폴더에서 `sudo cp config.yaml.before /var/lib/kubelet/config.yaml && sudo systemctl restart kubelet`을 실행합니다. 앞의 `configz` 명령에서 `NeverVerifyPreloadedImages`(줄이 원래 있었다면 그 값)가 나오면 원래대로 돌아간 것입니다.

> [!WARNING]
> kubeadm은 `kubeadm upgrade` 때 `kube-system`의 `kubelet-config` ConfigMap으로 [노드의 설정 파일을 덮어씁니다](https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-reconfigure/). 모든 노드에 넓힐 때는 ConfigMap에도 같은 값을 넣습니다.

실습이 끝나면 내 PC에서 `kubectl delete namespace image-probe`로 시험 파드를 지웁니다. 네임스페이스 만들기가 실패했다면 지우지 않습니다. 두 작업 폴더는 각자의 셸에서 `cd ~ && rm -r -- "$work"`로 지웁니다.
