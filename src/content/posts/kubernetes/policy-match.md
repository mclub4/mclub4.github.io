---
title: "DB로 나가는 연결을 열었는데 왜 막힐까"
description: "DB가 허용한 웹 파드가 어느 네임스페이스에 있는지 NetworkPolicy의 from 항목에서 찾아봅니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "NetworkPolicy가 적용되는 파드 간 새 TCP 연결은 출발지의 `Egress`와 목적지의 `Ingress`가 모두 허용해야 합니다."
  - "파드의 한 방향에 적용되는 정책이 없으면 그쪽은 열려 있고, 여러 개면 각 정책이 허용한 연결을 합칩니다."
  - "다른 네임스페이스의 웹 파드만 고르려면 DB 정책의 `from` 한 항목에 `namespaceSelector`와 `podSelector`를 함께 씁니다."
tags: [NetworkPolicy, Ingress, Egress, podSelector, namespaceSelector]
needs: [pod-deployment-service]
next: [cilium-identity, hubble-drops, cilium-host-firewall]
sources:
  - { t: "쿠버네티스 v1.38 문서, 네트워크 정책과 방향별 격리", u: "https://kubernetes.io/docs/concepts/services-networking/network-policies/" }
  - { t: "쿠버네티스 v1.38.0 소스, NetworkPolicy의 규칙과 상대를 고르는 조건", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/api/networking/v1/types.go#L55-L224" }
  - { t: "쿠버네티스 v1.11 변경 기록, 네임스페이스와 파드 조건을 함께 쓰는 기능", u: "https://github.com/kubernetes/kubernetes/blob/v1.11.0/CHANGELOG-1.11.md" }
  - { t: "쿠버네티스 문서, 네임스페이스 이름이 담긴 레이블", u: "https://kubernetes.io/docs/concepts/overview/working-with-objects/namespaces/#automatic-labelling" }
---

쇼핑몰에서 주문 버튼을 누르면 한참 뒤에 시간 초과 오류가 뜹니다. 웹 파드가 주문을 저장할 데이터베이스(DB)에 연결하지 못합니다. 웹 파드에서 DB로 나가는 연결은 열어 뒀습니다. DB 쪽에도 웹 파드의 접속을 허용한다고 적어 뒀습니다.

## 웹 파드가 두 곳에 있습니다

쇼핑몰은 `shop` 네임스페이스에, DB는 `data` 네임스페이스에 뒀습니다. 두 곳에 `web`이라는 파드가 하나씩 있습니다. `shop/web`은 쇼핑몰을, `data/web`은 DB 관리 화면을 띄웁니다. 두 파드에 붙은 [레이블](/posts/pod-deployment-service/)은 똑같이 `app=web`입니다.

쿠버네티스의 `NetworkPolicy`로 파드가 통신할 상대를 정할 수 있습니다. 주문 DB인 `data/db`에는 쇼핑몰의 `shop/web`과 백업 파드 `data/backup`만 접속할 수 있게 하려고 합니다.

비교할 수 있게 시험용 DB `data/test`도 하나 둡니다. 두 DB 모두 TCP 5432번 포트에서 연결을 받습니다. 파드 IP로 직접 접속할 때 어느 쪽에서 막히는지 파이썬으로 계산해 봅니다.

`shop`과 `data`는 네임스페이스별로 파드를 모은 집합입니다. `web`, `backup`, `db`는 `app` 레이블 값으로 묶은 집합입니다. 시험용 DB의 레이블은 `app=test`라서 `db` 집합에 들지 않습니다. `&`는 양쪽에 다 있는 파드만 남기고 `|`는 두 집합을 합칩니다. `-`는 왼쪽 집합에서 오른쪽 집합의 파드를 뺍니다. 사전의 `get(키, 기본값)`은 키가 없을 때 기본값을 돌려줍니다.

파이썬 3가 설치된 내 리눅스 PC의 Bash에서 빈 폴더를 만들고 모형을 저장합니다.

```bash
work=$(mktemp -d /tmp/policy-match.XXXXXXXX) && cd "$work" &&
cat > policy.py <<'PY'
shop = {"shop/web", "shop/job"}
data = {"data/web", "data/backup", "data/db", "data/test"}
web = {"shop/web", "data/web"}
backup = {"data/backup"}
db = {"data/db"}
targets = db | {"data/test"}
clients = (shop | data) - targets

def check(from_web):
    egress = {src: data & db for src in shop & web}
    ingress = {dst: (data & backup) | from_web for dst in data & db}
    print("TCP 5432")
    print("SOURCE       TARGET     OUT    IN     RESULT")
    for dst in sorted(targets):
        for src in sorted(clients):
            out = dst in egress.get(src, targets)
            inc = src in ingress.get(dst, clients)
            result = "allow" if out and inc else "deny"
            print(f"{src:12} {dst:10} {str(out):6} {str(inc):6} {result}")
PY
```

`check`에는 주문 DB가 허용한 웹 파드 집합을 넘깁니다. 지금은 `data` 안에서 `app=web`이 붙은 파드를 고르므로 `data & web`입니다. 같은 PC의 작업 폴더에서 다음 명령을 실행합니다.

```console
$ python3 -c 'from policy import *; check(data & web)'
TCP 5432
SOURCE       TARGET     OUT    IN     RESULT
data/backup  data/db    True   True   allow
data/web     data/db    True   True   allow
shop/job     data/db    True   False  deny
shop/web     data/db    True   False  deny
data/backup  data/test  True   True   allow
data/web     data/test  True   True   allow
shop/job     data/test  True   True   allow
shop/web     data/test  False  True   deny
```

`shop/web`이 출발지인 두 줄을 봅니다. 주문 DB로 가는 줄은 나가는 쪽(`OUT`)이 `True`인데 들어오는 쪽(`IN`)이 `False`입니다. 시험용 DB로 가는 맨 아래 줄은 반대입니다. **어느 한쪽만 막혀도 결과는 거부(`deny`)입니다.**

## 한 연결을 양쪽에서 봅니다

쿠버네티스 v1.38의 [네트워크 정책 문서](https://kubernetes.io/docs/concepts/services-networking/network-policies/#the-two-sorts-of-pod-isolation)에서 말하는 두 방향은 파드를 기준으로 합니다. 새 연결을 맺으려는 요청 하나가 웹 파드에서는 나가고(`Egress`) DB 파드로는 들어옵니다(`Ingress`). 허용한 연결로 DB가 답을 보낼 때는 별도 규칙이 필요 없습니다.

위 모형의 `egress` 한 줄을 쿠버네티스 설정으로 펼쳐 봅니다. `metadata.namespace`와 `spec.podSelector`로 정책을 적용할 파드를 고릅니다. `policyTypes`에는 제한할 방향을 적습니다.

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: web-to-db
  namespace: shop
spec:
  podSelector:
    matchLabels: {app: web}
  policyTypes: [Egress]
  egress:
    - to:
        - namespaceSelector:
            matchLabels: {kubernetes.io/metadata.name: data}
          podSelector:
            matchLabels: {app: db}
      ports:
        - {protocol: TCP, port: 5432}
```

첫 번째 `podSelector`는 `shop` 안에서 `app=web`이 붙은 `shop/web`을 고릅니다. 이 파드를 고른 정책 중 하나라도 `policyTypes`에 `Egress`가 있으면 나가는 쪽이 **격리**됩니다. 이제 이 파드에서 나가는 연결은 정책이 허용한 것만 통과합니다. 들어오는 방향은 따로 정합니다.

> [!WARNING]
> 이 정책을 운영 중인 `shop/web`에 적용하면 DB가 아닌 모든 목적지로 나가는 연결이 막힙니다. DB를 서비스 이름으로 찾는다면 DNS 조회도 막힙니다. 적용 전에 이 파드가 쓰는 DNS 서버와 외부 API를 확인해 규칙에 넣습니다. 문제가 생기면 `kubectl -n shop delete networkpolicy web-to-db`로 정책을 지웁니다.

`to` 아래의 `podSelector`는 접속할 상대를 고릅니다. 바로 위에 있는 `namespaceSelector`가 네임스페이스를 `data`로 좁힙니다. `kubernetes.io/metadata.name`은 쿠버네티스가 네임스페이스에 붙이는 이름 레이블입니다. 이 레이블은 [v1.22부터 정식 기능](https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates-removed/)입니다.

이제 `data` 안에서 `app=db`인 파드를 찾습니다. `data/db`가 여기에 해당합니다. 같은 규칙 안의 `ports`도 맞아야 하므로 이 정책은 그 파드의 TCP 5432번 포트로만 접속을 허용합니다.

시험용 DB에는 들어오는 쪽 정책이 하나도 없습니다. 그래서 이쪽은 격리되지 않습니다. 모형의 `ingress.get(dst, clients)`도 목적지에 적용할 정책이 없으면 출발지 후보를 전부 허용합니다. 그래도 `shop/web`의 `to`에 시험용 DB가 빠져 있어 마지막 줄이 `deny`입니다.

## DB가 고른 웹 파드는 어디에 있을까

주문 DB를 고른 `Ingress` 정책은 두 개입니다. 두 정책의 `from`에서 연결을 허용할 출발지를 찾습니다.

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: {name: db-from-backup, namespace: data}
spec:
  podSelector: {matchLabels: {app: db}}
  policyTypes: [Ingress]
  ingress:
    - from:
        - podSelector: {matchLabels: {app: backup}}
      ports:
        - {protocol: TCP, port: 5432}
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: {name: db-from-web, namespace: data}
spec:
  podSelector: {matchLabels: {app: db}}
  policyTypes: [Ingress]
  ingress:
    - from:
        - podSelector: {matchLabels: {app: web}}
      ports:
        - {protocol: TCP, port: 5432}
```

두 정책 모두 `from` 아래에 `podSelector`만 있습니다. 그러면 **정책이 있는 네임스페이스 안에서** 출발지를 찾습니다. 백업 파드는 마침 `data`에 있습니다. 웹 파드도 같은 범위에서 찾으니 `data/web`만 조건에 맞습니다. 첫 표에서 관리 화면은 허용하고 정작 쇼핑몰은 거부한 이유입니다.

같은 파드의 같은 방향에 정책이 여럿이면 각 정책이 허용한 연결을 합칩니다. 이 합집합을 코드로 쓴 부분이 `(data & backup) | from_web`입니다. 정책 순서를 바꿔도 결과는 같습니다. 여기에 쇼핑몰을 허용하는 정책을 하나 더 만들면 관리 화면의 접속도 계속 허용합니다.

## 하이픈 하나로 허용 범위가 달라집니다

기존 `db-from-web`의 `from`을 고칩니다. 쿠버네티스 v1.11부터는 한 항목에 네임스페이스와 파드 조건을 함께 쓸 수 있습니다. YAML에서 목록의 새 항목은 하이픈(`-`)으로 시작합니다.

```compare
title: data/db의 TCP 5432번에 접속할 출발지를 고르는 규칙
desc: db-from-web의 from 부분만 비교합니다. 백업 정책은 그대로 둡니다.
panels:
  - t: 한 항목
    tone: green
    code: |
      from:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: shop
          podSelector:
            matchLabels:
              app: web
    note: "두 조건을 모두 만족하는 shop/web만 고릅니다."
  - t: 두 항목
    tone: red
    code: |
      from:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: shop
        - podSelector:
            matchLabels:
              app: web
    note: "shop의 모든 파드와 data 안의 app=web 파드를 고릅니다."
```

한 항목에 묶으면 두 조건이 모두 맞아야 합니다. 두 항목으로 나누면 하나만 맞아도 됩니다. 그래서 `shop`에 있는 작업 파드 `shop/job`도 첫 번째 항목에 맞습니다. 두 번째 항목은 네임스페이스 조건이 없어서 여전히 `data/web`을 고릅니다.

하이픈을 하나만 쓴 경우로 다시 계산합니다. 같은 PC의 작업 폴더에서 `data & web`을 `shop & web`으로 바꿔 실행합니다.

```console
$ python3 -c 'from policy import *; check(shop & web)'
TCP 5432
SOURCE       TARGET     OUT    IN     RESULT
data/backup  data/db    True   True   allow
data/web     data/db    True   False  deny
shop/job     data/db    True   False  deny
shop/web     data/db    True   True   allow
data/backup  data/test  True   True   allow
data/web     data/test  True   True   allow
shop/job     data/test  True   True   allow
shop/web     data/test  False  True   deny
```

주문 DB로 가는 네 줄에서 `shop/web`과 `data/backup`만 `allow`입니다. 웹 파드 두 개의 `OUT`은 그대로인데 **`IN`만 서로 뒤바뀌었습니다.**

파이썬 모형은 실제 패킷을 보내지 않습니다. 클러스터의 네트워크 플러그인이 `NetworkPolicy`를 지원하지 않으면 정책을 만들어도 효과가 없습니다.

## 클러스터에 적용하고 새 연결로 확인합니다

실제 클러스터에서는 내 PC의 Bash에서 고치기 전 `db-from-web` 파일을 `db-from-web.before.yaml`로 복사해 둡니다. 고친 파일을 `kubectl apply -f db-from-web.yaml`로 적용한 뒤, 주문 DB의 파드 IP로 `shop/web`에서 새 연결을 엽니다. 파드 이름이 `web`과 `db`이고 웹 파드 이미지에 `nc`가 있다고 가정합니다.

```bash
db_ip=$(kubectl -n data get pod db -o jsonpath='{.status.podIP}')
kubectl -n shop exec web -- nc -z -w 3 "$db_ip" 5432
echo "exit=$?"
```

`exit=0`이면 연결이 열린 것입니다. 3초 안에 연결하지 못하면 `nc`가 0이 아닌 값으로 끝나고, kubectl도 그 값을 돌려줍니다. 이미 맺은 연결에 바뀐 정책을 적용할지는 구현마다 다르므로 꼭 새 연결로 확인합니다. 막히면 [패킷이 DB 쪽까지 갔는지](/posts/hubble-drops/) 살핍니다. 되돌릴 때는 `kubectl apply -f db-from-web.before.yaml`을 실행합니다.
