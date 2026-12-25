---
title: "요청 수는 같은데 왜 한 서버만 바쁠까"
description: "파일 변환과 조회를 두 서버에 번갈아 보낼 때와 진행 중인 요청이 적은 쪽에 보낼 때, 누가 얼마나 기다리는지 비교합니다."
category: network
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "두 서버가 같은 수의 요청을 받아도 오래 걸리는 파일 변환을 한쪽이 다 맡으면 그쪽에만 일이 쌓일 수 있습니다."
  - "한 서버가 먼저 일을 마치면 진행 중인 요청 수를 비교해 비어 있는 서버로 다음 요청을 보낼 수 있습니다."
  - "두 서버에 한 건씩 남았을 때는 건수만으로 어느 쪽이 먼저 끝날지 알 수 없습니다."
tags: [로드밸런서, 라운드 로빈, 동시 요청 수, Envoy, least_request, least_conn]
needs: [l4-l7, littles-law]
next: [slow-start, overload-shed]
sources:
  - { t: "Google SRE Book, 라운드 로빈과 진행 중인 요청 수에 따른 배정", u: "https://sre.google/sre-book/load-balancing-datacenter/" }
  - { t: "Envoy 1.40.2, 서버별 요청 통계", u: "https://www.envoyproxy.io/docs/envoy/v1.40.2/operations/admin#operations-admin-interface-clusters" }
  - { t: "Envoy 1.40.2, 서버 가중치에 따른 선택 방식", u: "https://www.envoyproxy.io/docs/envoy/v1.40.2/intro/arch_overview/upstream/load_balancing/load_balancers" }
  - { t: "Envoy 1.40.2, Least Request의 후보 수와 선택 범위", u: "https://www.envoyproxy.io/docs/envoy/v1.40.2/api-v3/extensions/load_balancing_policies/least_request/v3/least_request.proto" }
  - { t: "NGINX, HTTP 서버 그룹의 least_conn", u: "https://nginx.org/en/docs/http/ngx_http_upstream_module.html#least_conn" }
---

파일 목록을 보여 주고 문서를 PDF로 바꿔 주는 서버가 두 대 있습니다. 두 서버에 요청을 두 건씩 보냈습니다. 한쪽은 벌써 두 건 다 끝냈는데 다른 쪽은 두 번째 파일을 열어 보지도 못했습니다.

## 두 건 중 몇 건이 남았을까

[HTTP 요청마다 서버를 고르는 로드밸런서](/posts/l4-l7/)로 Envoy 1.40.2를 씁니다. Envoy는 요청을 보낼 서버를 묶어 관리합니다. 이 묶음을 클러스터라고 합니다. 여기서는 `files` 클러스터에 서버 A와 B가 있습니다.

Envoy의 관리 화면에서 `/clusters`를 열면 서버별 통계가 나옵니다. [공식 예제](https://www.envoyproxy.io/docs/envoy/v1.40.2/start/quick-start/admin)처럼 관리 주소가 `localhost:9901`이라고 가정합니다. 관리 주소로는 설정을 바꾸는 요청도 받으므로 외부에 열지 않습니다. 이미 운영 중인 Envoy에서 확인할 때는 주소와 클러스터 이름을 해당 환경에 맞춥니다.

두 서버의 누적 요청 수가 0일 때부터 네 건만 보냈다고 해 봅니다. 첫 요청을 보내고 8초 뒤에 Envoy가 실행 중인 서버에서 통계를 확인합니다. 아래는 첫 번째 그림의 요청 수를 [Envoy의 출력 형식](https://github.com/envoyproxy/envoy/blob/v1.40.2/source/server/admin/clusters_handler.cc#L274-L289)에 맞춰 표시한 예시입니다.

```console
$ curl -fsS http://localhost:9901/clusters | grep -E '^files::.*::rq_(active|total)::'
files::192.0.2.11:80::rq_active::2
files::192.0.2.11:80::rq_total::2
files::192.0.2.12:80::rq_active::0
files::192.0.2.12:80::rq_total::2
```

앞의 두 줄이 A이고 뒤의 두 줄이 B입니다. `rq_total`은 Envoy가 그 서버에 보낸 요청의 누적 건수입니다. `rq_active`는 그중 **아직 응답이 끝나지 않은 요청 수**입니다. 요청을 보내면 [두 값이 함께 1씩 늘고](https://github.com/envoyproxy/envoy/blob/v1.40.2/source/common/conn_pool/conn_pool_base.cc#L338-L344), 응답이 끝나면 `rq_active`만 1 줄어듭니다.

두 서버 모두 `rq_total`은 2입니다. 그런데 `rq_active`를 보면 A에는 두 건이 그대로 남았고 B에는 한 건도 없습니다.

운영 중인 Envoy 서버에서는 비교할 구간의 시작과 끝에 같은 명령으로 값을 읽습니다. 도중에 통계가 초기화되지 않았다면 `rq_total`이 늘어난 만큼이 그동안 보낸 건수입니다. `rq_active`는 끝 시점의 값을 그대로 봅니다. 구간이 시작되기 전에 보낸 요청도 아직 끝나지 않았다면 여기에 포함됩니다.

## 번갈아 보내면 변환은 누가 맡을까

처음으로 돌아가 요청 네 건을 도착한 순서대로 봅니다. 변환, 조회, 변환, 조회가 2초 간격으로 들어옵니다. 두 서버 모두 변환에 10초, 조회에 1초가 걸린다고 해 봅니다. 각 서버는 여러 요청을 받아 두고 먼저 온 것부터 한 건씩 처리합니다. 요청과 응답이 오가는 시간은 계산에서 뺍니다.

서버를 차례로 돌아가며 고르는 방식을 라운드 로빈이라고 합니다. A부터 시작하면 홀수 번째 요청은 A로, 짝수 번째 요청은 B로 갑니다. B가 첫 조회를 3초에 끝내도 4초에 올 요청은 A 차례입니다.

```spans
title: A와 B에 번갈아 보낼 때 두 번째 파일의 대기 시간은 6초입니다
desc: 각 서버는 한 번에 한 건씩 처리합니다. 주황색은 서버 안에서 기다리는 시간입니다.
axis: { from: 0, to: 20, step: 2, unit: 초 }
rows:
  - t: A 첫 변환
    bars: [{ from: 0, to: 10, t: 변환, tone: blue }]
  - t: B 첫 조회
    bars: [{ from: 2, to: 3, t: 조회, tone: green }]
  - t: A 두 번째 변환
    bars:
      - { from: 4, to: 10, t: 대기, tone: orange }
      - { from: 10, to: 20, t: 변환, tone: blue }
  - t: B 두 번째 조회
    bars: [{ from: 6, to: 7, t: 조회, tone: green }]
foot: 8초에 A는 첫 파일을 변환 중이고 두 번째 파일은 차례를 기다립니다. B는 두 건 다 끝냈습니다.
```

그림에서 8초 눈금을 따라 위로 올라가 봅니다. A의 파란 막대와 주황색 막대를 한 번씩 만납니다. 두 번째 파일은 이미 A에 도착했습니다. A가 아직 변환을 시작하지 않았어도 Envoy는 응답을 기다리고 있습니다. 그래서 이 요청도 `rq_active`에 포함됩니다.

두 번째 파일을 보낸 사람은 차례가 오기까지 `10 - 4 = 6`초를 기다립니다. 변환에 10초가 더 걸리니 파일을 받기까지 모두 16초가 걸립니다.

## 4초에 두 서버를 다시 비교합니다

이번에는 새 요청이 올 때마다 두 서버의 `rq_active`를 비교해 값이 더 작은 쪽에 보냅니다. 두 값이 같을 때는 A를 골랐다고 해 봅니다.

첫 변환은 A로, 첫 조회는 B로 갑니다. 4초에 두 번째 변환이 들어올 때 A는 한 건을 처리 중이고 B는 비어 있습니다. 이번에는 **B가 두 번째 변환을 바로 시작합니다.**

```spans
title: 진행 중인 요청이 적은 쪽에 보낼 때 두 번째 조회의 대기 시간은 4초입니다
desc: 두 서버를 매번 비교하고 동점일 때 A를 고른 예입니다. 각 서버는 한 번에 한 건씩 처리합니다.
axis: { from: 0, to: 20, step: 2, unit: 초 }
rows:
  - t: A 첫 변환
    bars: [{ from: 0, to: 10, t: 변환, tone: blue }]
  - t: B 첫 조회
    bars: [{ from: 2, to: 3, t: 조회, tone: green }]
  - t: B 두 번째 변환
    bars: [{ from: 4, to: 14, t: 변환, tone: blue }]
  - t: A 두 번째 조회
    bars:
      - { from: 6, to: 10, t: 대기, tone: orange }
      - { from: 10, to: 11, t: 조회, tone: green }
foot: 6초에 조회가 오기 직전에는 두 서버가 파일을 하나씩 변환 중입니다. A는 10초에, B는 14초에 변환을 마칩니다.
```

6초에 두 번째 조회가 들어옵니다. 두 서버에 한 건씩 남아 있어 이번에는 A로 보냅니다. A에서 차례가 오기까지 `10 - 6 = 4`초가 걸립니다. 같은 한 건이라도 B를 골랐다면 `14 - 6 = 8`초를 기다렸을 겁니다.

이번에도 누적 요청 수는 0에서 시작합니다. 첫 요청을 보내고 8초 뒤에 Envoy 서버에서 같은 명령을 실행합니다. 아래는 두 번째 그림의 요청 수를 앞과 같은 형식으로 표시한 예시입니다.

```console
$ curl -fsS http://localhost:9901/clusters | grep -E '^files::.*::rq_(active|total)::'
files::192.0.2.11:80::rq_active::2
files::192.0.2.11:80::rq_total::2
files::192.0.2.12:80::rq_active::1
files::192.0.2.12:80::rq_total::2
```

A의 두 건 중 한 건은 이제 조회입니다. B의 `rq_active`가 0에서 1로 늘었습니다. 앞서 B가 쉬던 시간에 두 번째 파일을 변환하고 있습니다.

## Envoy도 두 서버를 다 비교할까

Envoy에서 진행 중인 요청 수를 보고 서버를 고르는 방식이 `least_request`입니다. 서버별로 요청을 얼마나 자주 보낼지 정하는 값을 가중치라고 합니다. 여기서는 두 서버의 가중치가 같습니다.

`least_request`의 기본 설정에서는 후보를 무작위로 두 번 뽑습니다. 이 방식의 이름이 `N_CHOICES`입니다. 뽑힌 후보 중 `rq_active`가 작은 쪽을 고릅니다.

이때 [같은 서버를 두 번 뽑을 수도 있습니다](https://github.com/envoyproxy/envoy/blob/v1.40.2/source/extensions/load_balancing_policies/least_request/least_request_lb.cc#L126-L148). 4초 시점에 후보가 A와 B뿐이라면 두 번 다 A가 나올 확률은 `1/2 × 1/2 = 1/4`입니다. 그러면 B가 비어 있어도 두 번째 변환은 A가 맡습니다.

[Envoy 1.30.0부터](https://www.envoyproxy.io/docs/envoy/v1.40.2/version_history/v1.30/v1.30.0) `selection_method`에 `FULL_SCAN`을 지정할 수 있습니다. 두 번째 그림처럼 모든 후보의 `rq_active`를 비교합니다. `rq_active`가 가장 작은 서버가 여럿이면 [그중 하나를 무작위로 고릅니다](https://github.com/envoyproxy/envoy/blob/v1.40.2/source/extensions/load_balancing_policies/least_request/least_request_lb.cc#L82-L124).

정적 설정 파일을 쓰는 Envoy라면 Envoy 서버에서 바꾸기 전 파일을 빈 작업 폴더에 복사해 둡니다. 그다음 `files` 클러스터에 아래 `load_balancing_policy`를 넣습니다. 이름과 타입은 [Least Request 설정 문서](https://www.envoyproxy.io/docs/envoy/v1.40.2/api-v3/extensions/load_balancing_policies/least_request/v3/least_request.proto)의 것입니다.

```yaml
- name: files
  load_balancing_policy:
    policies:
    - typed_extension_config:
        name: envoy.load_balancing_policies.least_request
        typed_config:
          "@type": type.googleapis.com/envoy.extensions.load_balancing_policies.least_request.v3.LeastRequest
          selection_method: FULL_SCAN
```

[`--mode validate`](https://www.envoyproxy.io/docs/envoy/v1.40.2/operations/cli)는 설정만 검사하고 끝나며, 문제가 없으면 종료 코드 0입니다. 같은 서버에서 검사를 통과한 뒤에 평소 쓰는 방법으로 Envoy를 다시 시작합니다.

```bash
envoy --mode validate -c /etc/envoy/envoy.yaml
```

다시 시작한 뒤 앞과 같은 순서로 요청 네 건을 보내고 8초 뒤에 같은 `/clusters` 명령을 실행합니다. 두 번째 그림처럼 B의 `rq_active`가 1이면 비어 있던 B가 두 번째 변환을 받은 것입니다. 되돌릴 때는 복사해 둔 파일을 제자리에 놓고 같은 검사와 재시작을 합니다. 확인이 끝나면 복사본을 둔 작업 폴더를 지웁니다.

## NGINX의 least_conn은 무엇을 셀까

NGINX 1.30.9의 HTTP `least_conn`은 뒤쪽 서버와 통신할 때 쓰고 있는 연결을 셉니다. 이를 활성 연결이라고 합니다. [가중치가 같으면](https://github.com/nginx/nginx/blob/release-1.30.9/src/http/modules/ngx_http_upstream_least_conn_module.c#L175-L246) 활성 연결이 가장 적은 서버로 요청을 보냅니다. 이 조건에 맞는 서버가 여럿이면 라운드 로빈으로 한 대를 고릅니다.

NGINX가 뒤쪽 서버와 HTTP/1.1로 통신한다고 해 봅니다. 요청 한 건이 응답이 끝날 때까지 연결 하나를 씁니다. 4초에 NGINX는 A와 맺은 연결 하나로 첫 변환 결과를 기다립니다. B와 맺은 연결은 다음 조회에 쓰려고 열어 뒀어도 지금은 쉬고 있습니다. 활성 연결은 A가 1개, B가 0개라서 `least_conn`도 B를 고릅니다.

## 조회한 사람은 얼마나 기다렸을까

두 번째 파일을 보낸 사람은 라운드 로빈에서 16초, 두 서버를 매번 비교했을 때 10초를 기다렸습니다. 반면 두 번째 조회는 1초에서 `4 + 1 = 5`초로 늘었습니다.

시험 환경에서 두 방식을 비교할 때는 요청 종류와 순서, 도착 간격을 똑같이 맞춥니다. 서버별 건수와 함께 **조회와 변환의 응답 시간을 따로** 봅니다. 네 건을 모두 마친 시각은 20초에서 14초로 앞당겨졌습니다. 이 숫자만 보면 목록을 열어 본 사람이 4초 더 기다렸다는 사실을 놓칩니다.
