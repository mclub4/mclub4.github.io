---
title: "외부 저장소에서 비밀번호를 바꿨는데 왜 앱은 옛 값을 쓸까"
description: "외부 저장소의 변경 기록과 ExternalSecret의 refreshTime, 앱이 파일을 읽은 기록을 대조해 새 비밀번호가 어디까지 왔는지 찾습니다."
category: kubernetes
level: 3
date: 2026-12-25
checked: 2026-12-24
tldr:
  - "외부 값만 바꾼 경우 ESO가 값을 다시 읽으려면 정책이 `Periodic`이고 조회 간격이 0보다 커야 합니다. ESO는 그 간격이 지난 뒤 정기 조회가 허용된 시간에 값을 다시 읽습니다."
  - "ESO v3.0.0의 `refreshTime`은 마지막으로 성공한 동기화의 시작 시각입니다. 이 시각은 외부 값을 바꾸기 전일 수 있습니다."
  - "Secret 볼륨을 폴더째 연결했다면 `Ready=True`와 `SecretSynced`가 보여도 파일이 바뀐 뒤 앱이 다시 열었는지 확인합니다."
tags: [External Secrets Operator, ExternalSecret, refreshPolicy, refreshTime, Secret]
needs: [eso-flow, configmap-reload]
next: [vault-dynamic-secrets, alert-design]
sources:
  - { t: "ESO v3.0.0, ExternalSecret 갱신 정책과 상태", u: "https://external-secrets.io/v3.0.0/api/externalsecret/" }
  - { t: "ESO v3.0.0 FAQ, 동기화 시각과 상태 변경 시각", u: "https://external-secrets.io/v3.0.0/introduction/faq/" }
  - { t: "ESO v3.0.0 소스, 조회 조건과 동기화 결과 기록", u: "https://github.com/external-secrets/external-secrets/blob/v3.0.0/pkg/controllers/externalsecret/externalsecret_controller.go" }
  - { t: "ESO v3.0.0 시험 코드, 상태 변경과 정책별 재조회 조건", u: "https://github.com/external-secrets/external-secrets/blob/v3.0.0/pkg/controllers/externalsecret/externalsecret_controller_test.go#L3299-L3742" }
  - { t: "쿠버네티스 v1.38, Secret 볼륨의 갱신 시점과 subPath 예외", u: "https://kubernetes.io/docs/concepts/configuration/secret/#using-secrets-as-files-from-a-pod" }
---

주문 앱이 쓰는 데이터베이스 비밀번호를 바꿨습니다. 비밀번호를 보관하는 외부 저장소에도 새 값을 넣었습니다. 쿠버네티스에는 동기화가 끝났다고 나오는데, 주문 앱은 옛 비밀번호로 접속을 시도합니다.

## 어느 시각이 마지막 동기화 시각일까

[External Secrets Operator(ESO)](/posts/eso-flow/)는 외부 값을 가져와 쿠버네티스의 Secret에 넣습니다. 어디서 무엇을 가져올지 적어 둔 설정이 `ExternalSecret`입니다. 동기화 결과도 여기에 남습니다.

내 PC의 `kubectl`에 ExternalSecret을 조회할 수 있는 계정을 연결합니다. `shop`은 주문 앱이 있는 네임스페이스이고 `db-sync`는 ExternalSecret 이름입니다. 두 이름은 조회할 대상에 맞게 바꿉니다.

내 PC에서 상태를 조회합니다. [ESO 공식 FAQ](https://external-secrets.io/v3.0.0/introduction/faq/#how-do-i-debug-an-external-secret-that-doesnt-sync)의 출력에서 시각과 판정이 보이는 부분을 옮겼습니다.

```console
$ kubectl -n shop describe externalsecret db-sync
...
Status:
  Conditions:
    Last Transition Time:   2022-05-21T21:02:47Z
    Message:                Secret was synced
    Reason:                 SecretSynced
    Status:                 True
    Type:                   Ready
  Refresh Time:             2022-05-21T21:06:47Z
...
```

맨 아래 **`Refresh Time`이 마지막 동기화 시각**입니다. 끝의 `Z`는 협정 세계시(UTC)를 뜻합니다. `Ready`가 `True`로 바뀐 시각은 21시 2분 47초입니다. 마지막 동기화는 그보다 4분 뒤인 21시 6분 47초에 시작했습니다.

ESO가 연달아 동기화에 성공하면 `Ready`는 계속 `True`입니다. 상태가 바뀐 시각인 `lastTransitionTime`은 그대로인데 `status.refreshTime`만 바뀔 수 있습니다.

ESO v3.0.0은 [작업을 시작할 때](https://github.com/external-secrets/external-secrets/blob/v3.0.0/pkg/controllers/externalsecret/externalsecret_controller.go#L179-L183) 시각을 기억해 둡니다. 동기화에 성공하면 [그 시작 시각을 `refreshTime`에 씁니다](https://github.com/external-secrets/external-secrets/blob/v3.0.0/pkg/controllers/externalsecret/externalsecret_controller.go#L822-L828). 외부 조회에 실패하면 `Ready`를 `False`로 바꾸고 이전 `refreshTime`은 남겨 둡니다.

`Ready=True`와 `SecretSynced`는 ESO가 Secret 동기화에 성공했다는 기록입니다. 새로 쓸 내용이 기존 Secret과 같아 [쓰기를 건너뛴 경우](https://github.com/external-secrets/external-secrets/blob/v3.0.0/pkg/controllers/externalsecret/externalsecret_controller.go#L1074-L1077)도 동기화에 성공한 것으로 봅니다. `refreshTime`이 달라져도 비밀번호는 그대로일 수 있습니다.

## 외부에서 바꾼 뒤 ESO가 다시 읽었을까

먼저 외부 저장소에서 **새 비밀번호가 현재 버전이 된 시각**을 찾습니다. AWS Secrets Manager는 현재 버전에 `AWSCURRENT`라는 표시를 붙입니다. [저장과 동시에](https://docs.aws.amazon.com/secretsmanager/latest/apireference/API_PutSecretValue.html) 이 표시가 붙었다면 해당 버전의 [생성 시각](https://docs.aws.amazon.com/secretsmanager/latest/apireference/API_SecretVersionsListEntry.html)을 봅니다. 새 버전을 미리 만들어 두고 [표시를 나중에 옮겼다면](https://docs.aws.amazon.com/secretsmanager/latest/apireference/API_UpdateSecretVersionStage.html) [CloudTrail 기록](https://docs.aws.amazon.com/secretsmanager/latest/userguide/monitoring-cloudtrail.html)에서 그 시각을 확인합니다.

앞의 출력을 본 직후에 비밀번호를 바꿨다고 해 봅니다. 내 PC에서 같은 명령으로 다시 조회해도 `Refresh Time`이 21시 6분 47초입니다. 그러면 화면에 보이는 `True`는 옛 비밀번호를 쓰던 때의 기록입니다.

ESO는 [외부 저장소에 물어봐야](https://external-secrets.io/v3.0.0/guides/ownership-deletion-policy/) 값이 바뀐 줄 압니다. 같은 출력의 `Spec`에서 `Refresh Policy`와 `Refresh Interval`을 찾습니다. [ESO v0.16.0부터](https://github.com/external-secrets/external-secrets/releases/tag/v0.16.0) `spec.refreshPolicy`로 다시 읽을 조건을 정합니다. 이 항목을 생략하면 `Periodic`입니다.

첫 동기화가 끝난 뒤 대상 Secret은 그대로 두고 [두 경우를 비교합니다](https://github.com/external-secrets/external-secrets/blob/v3.0.0/pkg/controllers/externalsecret/externalsecret_controller.go#L1353-L1406). 오른쪽 열에서는 `db-sync`에 부가 정보를 적는 주석(annotation)도 바꿉니다.

| 갱신 정책과 간격 | 외부 값만 바꾸면 | ExternalSecret의 주석도 바꾸면 |
| --- | --- | --- |
| `Periodic`(기본), 0보다 큼 | 간격이 지난 뒤 허용된 시간에 조회합니다 | 간격이 남아도 조회합니다 |
| `Periodic`, 0 | 조회하지 않습니다 | 조회하지 않습니다 |
| `OnChange`, 간격 무관 | 조회하지 않습니다 | 조회합니다 |
| `CreatedOnce`, 간격 무관 | 조회하지 않습니다 | 조회하지 않습니다 |

조회 간격인 `spec.refreshInterval`의 [기본값은 한 시간](https://github.com/external-secrets/external-secrets/blob/v3.0.0/config/crds/bases/external-secrets.io_externalsecrets.yaml#L467-L475)입니다. `Periodic`은 마지막 `refreshTime`부터 간격을 셉니다. 기본값이라면 21시 6분 47초에 한 시간을 더합니다. 22시 6분 47초가 지나야 다음 정기 조회 차례가 옵니다. [`spec.syncWindows`](https://external-secrets.io/v3.0.0/api/externalsecret/#syncwindows)로 정기 조회를 막아 둔 시간에는 이 차례도 건너뜁니다.

`OnChange`에서는 ESO가 `db-sync`의 변경 여부를 확인합니다. [ESO 시험 코드](https://github.com/external-secrets/external-secrets/blob/v3.0.0/pkg/controllers/externalsecret/externalsecret_controller_test.go#L3483-L3539)에서는 주석이나 `spec`이 바뀌면 다시 읽어야 한다고 판정합니다. 반면 [`refreshTime`만 바꾸는 시험](https://github.com/external-secrets/external-secrets/blob/v3.0.0/pkg/controllers/externalsecret/externalsecret_controller_test.go#L3300-L3313)에서는 새 작업을 예약하지 않습니다. 이렇게 하면 성공 시각을 기록할 때마다 외부 값을 다시 읽는 일을 막을 수 있습니다.

`CreatedOnce`의 ‘한 번’은 ExternalSecret 하나를 기준으로 셉니다. 같은 이름으로 새로 만들면 처음부터 동기화합니다. 기존 ExternalSecret을 그대로 둬도 예외가 있습니다. ESO가 `creationPolicy: Owner`로 관리하던 Secret이 [사라지거나 데이터가 바뀌면](https://github.com/external-secrets/external-secrets/blob/v3.0.0/pkg/controllers/externalsecret/externalsecret_controller.go#L1408-L1431) `CreatedOnce`여도 [다시 동기화합니다](https://github.com/external-secrets/external-secrets/blob/v3.0.0/pkg/controllers/externalsecret/externalsecret_controller.go#L384-L395).

## 비밀번호와 버전 이름을 한 파일에 담습니다

외부 값을 바꾼 뒤에 동기화가 성공했다면 이제 앱 쪽을 볼 차례입니다. 주문 앱에서 비밀번호를 파일로 읽는 부분만 떼어 봅니다.

> [!NOTE]
> ESO v3.0.0 소스와 [쿠버네티스 v1.38](https://kubernetes.io/releases/1.38/)의 Secret 전달 규칙을 대조한 예시입니다. [ESO 3.0의 공식 시험 환경](https://external-secrets.io/v3.0.0/introduction/stability-support/#supported-versions)은 쿠버네티스 v1.37입니다.

[AWS Secrets Manager](https://docs.aws.amazon.com/secretsmanager/latest/userguide/create_secret.html)에 시험용으로 `shop/db-password`를 새로 만듭니다. JSON의 `password`에는 시험용 비밀번호를 넣습니다. `revision`에는 공개해도 되는 버전 이름 `spring`을 넣습니다. 비밀번호를 바꿀 때마다 새 이름을 붙이면 앱이 어느 비밀번호를 읽었는지 이름만 보고 알 수 있습니다.

시험용 클러스터의 `shop`에 [앞 글의 연결 설정](/posts/eso-flow/)인 `shop-store`가 있어야 합니다. ESO에는 같은 리전의 `shop/db-password`를 읽을 권한을 줍니다. 내 PC의 새 Bash에서 `kubectl config current-context`로 접속 대상을 확인합니다. 시험용 클러스터가 맞고 `db-sync`, `db-login`, `orders`라는 이름을 쓰지 않을 때만 진행합니다.

내 PC의 같은 Bash에서 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d) || exit 1
cd "$work" || exit 1
```

이 폴더에 다음 설정을 `sync.yaml`로 저장합니다. ESO가 [현재 버전](https://external-secrets.io/v3.0.0/provider/aws-secrets-manager/)의 JSON 전체를 `db-login`의 `login` 항목에 넣습니다.

```yaml
apiVersion: external-secrets.io/v1
kind: ExternalSecret
metadata: {name: db-sync, namespace: shop}
spec:
  secretStoreRef: {name: shop-store, kind: SecretStore}
  refreshPolicy: Periodic
  refreshInterval: 1m
  target: {name: db-login, creationPolicy: Owner}
  data:
    - secretKey: login
      remoteRef: {key: shop/db-password, version: AWSCURRENT}
```

같은 폴더에 파드 설정을 `orders.yaml`로 저장합니다. [Secret을 폴더째 연결하면](https://kubernetes.io/docs/tasks/inject-data-application/distribute-credentials-secure/) `login` 항목이 `/db/login` 파일로 보입니다. [파이썬 앱](https://hub.docker.com/_/python/tags?name=slim)은 파일을 열어 버전 이름만 [바로 출력합니다](https://docs.python.org/3/using/cmdline.html#cmdoption-u). 다음에 열 때까지 [60초](https://docs.python.org/3/library/time.html#time.sleep)를 기다립니다.

```yaml
apiVersion: v1
kind: Pod
metadata: {name: orders, namespace: shop}
spec:
  containers:
    - name: app
      image: python:3.15.3-slim
      volumeMounts:
        - {name: login, mountPath: /db, readOnly: true}
      command: ["python", "-u", "-c"]
      args:
        - |
          import json, time
          while True:
              with open("/db/login") as f:
                  login = json.load(f)
              print(login["revision"])
              time.sleep(60)
  volumes:
    - name: login
      secret: {secretName: db-login}
```

내 PC의 같은 폴더에서 두 자원을 만들 권한이 있는 계정으로 실행합니다. [kubectl의 생성 메시지](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/kubectl/pkg/cmd/create/create.go#L85)와 [이름 출력 형식](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/cli-runtime/pkg/printers/name.go#L111-L131)을 따른 예시입니다.

```console
$ kubectl create -f sync.yaml || exit 1
externalsecret.external-secrets.io/db-sync created
$ kubectl create -f orders.yaml || exit 1
pod/orders created
```

파드가 뜨면 내 PC에서 `kubectl -n shop logs orders --tail=1`로 `spring`이 찍혔는지 확인합니다. 그다음 [시험용 저장소에서](https://docs.aws.amazon.com/secretsmanager/latest/userguide/manage_update-secret-value.html) 비밀번호와 `revision`을 함께 바꿉니다. 새 이름은 `summer`입니다.

ESO의 조회 간격도 1분이고 앱이 기다리는 시간도 1분입니다. 두 작업이 동시에 시작한다는 보장은 없습니다. 게다가 Secret이 바뀌고 나서 파드의 파일이 바뀌기까지도 시간이 걸립니다.

```timeline
title: 앱이 파일을 조금 일찍 다시 연 경우
desc: Periodic으로 동기화하고 Secret 볼륨을 폴더째 연결한 예입니다.
events:
  - { at: 저장소, t: summer를 현재 버전으로 지정 }
  - { at: ESO, t: 동기화 시작, d: 성공하면 이 시각을 refreshTime에 기록 }
  - { at: Secret, t: summer 저장, tone: blue }
  - { at: 앱, t: 파일에서 아직 spring을 읽음, tone: orange }
  - { at: 파드, t: 파일에 summer 반영, tone: blue }
  - { at: 앱, t: 다음에 파일을 열어 summer를 읽음, tone: green }
```

## 같은 파드에서 파일과 앱의 기록을 대조합니다

> [!WARNING]
> 아래 첫 조회는 버전 이름만 출력해도 비밀번호가 든 Secret을 내 PC로 가져옵니다. 시험용 값으로만 확인합니다. 비밀번호나 JSON 전체를 로그에 남기지 않습니다.

Secret과 로그를 조회하고 파드 안에서 명령을 실행할 권한이 필요합니다. 먼저 내 PC의 파이썬 3으로 Secret의 [Base64 인코딩](https://docs.python.org/3/library/base64.html)을 풉니다. 그다음 `kubectl exec`로 파드 안에서 파일을 새로 엽니다. 마지막으로 앱의 최근 기록 한 줄을 가져옵니다.

내 PC의 같은 Bash에서 세 곳의 버전 이름을 비교합니다. 그림에서 파일이 바뀐 직후를 [kubectl의 출력 형식](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_get/)과 [파이썬의 JSON 읽기](https://docs.python.org/3/library/json.html)에 맞춰 쓴 예시입니다.

```console
$ decode='import base64,json,sys; data = base64.b64decode(sys.stdin.read())'
$ decode+='; print(json.loads(data)["revision"])'
$ kubectl -n shop get secret db-login -o jsonpath='{.data.login}' | python3 -c "$decode"
summer
$ read_file='import json; print(json.load(open("/db/login"))["revision"])'
$ kubectl -n shop exec orders -- python -c "$read_file"
summer
$ kubectl -n shop logs orders --tail=1
spring
```

첫 결과가 `spring`이라면 ESO가 읽도록 지정한 외부 버전과 조회 시각을 다시 봅니다. 첫 결과만 `summer`라면 잠시 뒤 파드의 파일을 다시 확인합니다. 다만 [환경 변수](https://kubernetes.io/docs/tasks/inject-data-application/distribute-credentials-secure/)나 [`subPath`로 연결한 파일](/posts/configmap-reload/)은 실행 중인 컨테이너에서 기다려도 자동으로 바뀌지 않습니다.

여기서는 파일까지 `summer`입니다. **앱이 마지막으로 읽은 값만 `spring`입니다.** 내 PC에서 `kubectl -n shop logs orders --timestamps`로 [각 줄에 시각을 붙입니다](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_logs/). `spring`이 찍힌 시각이 `refreshTime`보다 늦어도 그때 파일까지 바뀌었다고 단정할 수 없습니다.

시작할 때만 파일을 읽는 앱은 계속 `spring`을 씁니다. 위 앱은 다음 차례에 파일을 다시 엽니다. 그 뒤 내 PC에서 같은 명령으로 확인합니다. 위 코드가 [표준 출력에 남긴 값](https://docs.python.org/3/library/functions.html#print)을 `kubectl logs`로 읽은 예시입니다.

```console
$ kubectl -n shop logs orders --tail=1
summer
```

이제 시험용 앱도 새 비밀번호가 든 파일을 읽었습니다. 실제 주문 앱에서는 그 비밀번호로 데이터베이스에 새로 접속했는지까지 확인합니다.
