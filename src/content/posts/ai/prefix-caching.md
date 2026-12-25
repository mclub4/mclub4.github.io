---
title: "같은 시스템 프롬프트를 매번 다시 계산할까"
description: "vLLM의 접두사 캐시가 꺼져 있으면 요청마다 같은 앞부분을 다시 계산합니다. 켜져 있는지 확인하고 적중률과 첫 토큰 시간을 함께 봅니다."
category: ai
level: 2
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "접두사 캐시(prefix caching)를 켜면 vLLM은 앞부분이 같은 요청끼리 이미 계산한 KV cache 블록을 다시 씁니다. 꺼져 있으면 같은 시스템 프롬프트도 요청마다 처음부터 계산합니다."
  - "vLLM v0.35.0은 플래그가 없을 때 모델 구조로 기본값을 정합니다. 시작 로그의 enable_prefix_caching 값과 /metrics의 적중 카운터로 실제 상태를 확인합니다."
  - "블록은 그 앞의 토큰이 하나도 빠짐없이 같아야 적중합니다. 요청마다 같은 내용을 앞에 두고 사용자마다 다른 내용을 뒤에 둡니다."
tags: [vLLM, prefix caching, KV cache, TTFT, prefill, LLM 서빙]
needs: [llm-serving, stream-latency]
next: [tensor-parallel, gpu-sharing]
sources:
  - { t: "토스, LLM 서빙, 띄우는 것과 잘 띄우는 것 사이", u: "https://toss.tech/article/52539" }
  - { t: "vLLM v0.35.0 문서, Automatic Prefix Caching 설계", u: "https://github.com/vllm-project/vllm/blob/v0.35.0/docs/design/prefix_caching.md" }
  - { t: "vLLM v0.35.0 소스, 모델별 접두사 캐시 기본값", u: "https://github.com/vllm-project/vllm/blob/v0.35.0/vllm/engine/arg_utils.py#L3141-L3159" }
  - { t: "vLLM v0.35.0 소스, 접두사 캐시 지표와 KV cache 사용률", u: "https://github.com/vllm-project/vllm/blob/v0.35.0/vllm/v1/metrics/loggers.py#L633-L694" }
  - { t: "vLLM v0.35.0 소스, 요청별 캐시 조회 기록", u: "https://github.com/vllm-project/vllm/blob/v0.35.0/vllm/v1/core/kv_cache_manager.py#L260-L313" }
---

vLLM 같은 서빙 프레임워크로 모델 여러 개를 띄웠는데 한 모델만 가끔 시간 초과가 납니다. 알림이 난 시각은 요청이 몰린 시각과 맞지 않습니다. 대시보드를 보니 그 모델만 접두사 캐시 적중률 그래프가 비어 있습니다.

어느 회사의 [운영기](https://toss.tech/article/52539)에 나온 장면입니다. 그 모델은 접두사 캐시가 기본으로 꺼져 있었습니다. 켜고 다시 배포하자 길게는 20초 가까이 걸리던 첫 토큰 시간(TTFT)이 약 1/10로 줄었고 적중률은 90%를 넘었습니다. 이 글을 읽으면 내 vLLM 서버에서 캐시가 켜져 있는지, 실제로 적중하는지 확인할 수 있습니다.

## 첫 토큰 전에 프롬프트 전체를 계산합니다

모델은 답을 쓰기 전에 입력 토큰 전체를 한 번에 계산해 [KV cache](/posts/llm-serving/)를 채웁니다. 이 단계가 prefill이고, 그다음 한 토큰씩 답을 만드는 단계가 decode입니다. [vLLM 문서](https://docs.vllm.ai/en/v0.35.0/configuration/optimization/)는 prefill을 계산량이 많은 작업으로, decode를 메모리 읽기가 많은 작업으로 구분합니다. 첫 토큰은 prefill이 끝나야 나오므로 입력이 길수록 [TTFT](/posts/stream-latency/)도 깁니다.

예를 들어 사내 규정을 담은 시스템 프롬프트가 8,000토큰이고, 질문까지 합친 프롬프트가 8,200토큰이라고 해 봅니다. 캐시가 없으면 요청마다 8,200토큰을 prefill합니다. 앞의 8,000토큰을 다시 쓸 수 있으면 두 번째 요청부터는 200토큰만 계산합니다.

```bars
title: 두 번째 요청이 prefill할 토큰 수
desc: 앞의 8,000토큰이 같은 요청 두 개를 차례로 보낸 경우입니다.
rows:
  - { t: 캐시 꺼짐, v: 8200, label: "8,200개", tone: red }
  - { t: 캐시 켜짐, v: 200, label: 200개, tone: green }
foot: 블록 크기 16에서 8,000토큰은 꽉 찬 블록 500개로 나뉩니다.
```

계산할 토큰이 41분의 1로 줄어도 TTFT가 그만큼 줄지는 않습니다. 대기열에서 기다린 시간과 다른 요청과 나눠 쓴 GPU 시간이 TTFT에 함께 들어갑니다.

## 블록 해시에는 앞부분 전체가 들어갑니다

vLLM은 KV cache를 일정한 토큰 수의 블록으로 나눠 씁니다. 예시 서버는 `--block-size 16`으로 띄워 한 블록에 16토큰이 들어간다고 놓습니다. [설계 문서](https://github.com/vllm-project/vllm/blob/v0.35.0/docs/design/prefix_caching.md)에 따르면 꽉 찬 블록마다 해시를 계산합니다. 해시에는 바로 앞 블록의 해시, 이 블록의 토큰, LoRA나 이미지처럼 결과를 바꾸는 값이 들어갑니다.

앞 블록의 해시가 들어가므로 한 블록이 적중하려면 그 앞의 모든 토큰이 같아야 합니다. 시스템 프롬프트 맨 앞에 사용자 이름이나 현재 시각을 넣으면 첫 블록부터 해시가 달라집니다. 그 뒤의 블록 499개도 모두 새로 계산합니다.

```compare
title: 사용자 이름을 어디에 넣을까
panels:
  - t: 이름을 맨 앞에
    tone: red
    steps:
      - 블록 1 | 이름이 달라 해시가 다름
      - 블록 2~500 | 앞 해시가 달라 모두 새로 계산
  - t: 이름을 질문 쪽에
    tone: green
    steps:
      - 블록 1~500 | 시스템 프롬프트, 모두 적중
      - 블록 501~ | 이름과 질문만 계산
```

끝난 요청의 블록은 바로 지워지지 않고 다른 요청이 쓸 수 있게 남습니다. 새 블록이 필요해지면 가장 오래 쓰지 않은 블록부터 내줍니다. 기본 설정에서 캐시는 vLLM 인스턴스의 GPU 메모리에 따로 있습니다. 복제본이 여럿이면 복제본마다 첫 요청은 적중하지 않습니다.

## 켜져 있는지 시작 로그로 봅니다

vLLM v0.35.0에서는 `--enable-prefix-caching`이나 `--disable-prefix-caching`을 주지 않으면 모델 구조로 [기본값](https://github.com/vllm-project/vllm/blob/v0.35.0/vllm/config/model.py#L2503-L2555)을 정합니다. 보통의 생성 모델은 켜지고, attention이 없는 모델과 encoder-decoder 모델은 꺼집니다. 모델별 설정이 따로 끄는 경우도 있어서, 같은 플래그로 띄워도 모델마다 다를 수 있습니다.

`chat`은 예시로 쓰는 Deployment 이름이자 `--served-model-name`으로 정한 모델 이름입니다. 엔진은 시작할 때 설정 전체를 한 줄로 남깁니다. 내 PC에서 그 줄의 값만 고릅니다. 아래는 [vLLM 소스의 로그 형식](https://github.com/vllm-project/vllm/blob/v0.35.0/vllm/config/vllm.py#L3136)을 따른 예시입니다.

```console
$ kubectl logs deploy/chat | grep -o 'enable_prefix_caching=[A-Za-z]*'
enable_prefix_caching=False
```

이 형식은 판마다 바뀔 수 있습니다. 아무 줄도 나오지 않으면 `grep -o 'prefix_caching[^,]*'`처럼 넓혀 찾습니다. 오래 돈 파드는 로그 파일이 교체되어 시작 줄이 남아 있지 않을 수도 있습니다.

다른 터미널에서 `kubectl port-forward deploy/chat 8000:8000`을 띄워 둡니다. 내 PC에서 두 카운터를 읽습니다. `queries`는 캐시에서 찾아본 프롬프트 토큰 수, `hits`는 찾은 토큰 수입니다. 아래는 소스의 지표 이름과 Prometheus 클라이언트의 출력 형식을 따른 예시입니다.

```console
$ curl -s localhost:8000/metrics | grep -E '^vllm:prefix_cache_(queries|hits)_total'
vllm:prefix_cache_queries_total{engine="0",model_name="chat"} 0.0
vllm:prefix_cache_hits_total{engine="0",model_name="chat"} 0.0
```

두 줄이 아예 없으면 판마다 지표 이름이 다를 수 있으니 `grep prefix_cache`로 그 판의 이름을 먼저 찾습니다. 줄이 없는 것을 적중 0으로 읽지 않습니다.

캐시가 꺼져 있으면 vLLM은 [조회 자체를 기록하지 않습니다](https://github.com/vllm-project/vllm/blob/v0.35.0/vllm/v1/core/kv_cache_manager.py#L304-L313). 요청이 들어와도 두 값이 0에 머물러 적중률을 계산할 수 없습니다. 처음 장면의 빈 그래프가 이것입니다.

## 켜고 같은 두 요청을 보냅니다

Deployment의 `vllm serve` 인자에 `--enable-prefix-caching`을 더해 다시 배포합니다. 되돌릴 때는 이 인자를 빼거나 `kubectl rollout undo deployment/chat`을 실행합니다.

> [!WARNING]
> 모델 구조 때문에 꺼진 경우라면 억지로 켜기 전에 그 판의 문서에서 지원 여부를 확인합니다. v0.35.0 소스는 지원하지 않는 pooling 모델에 켜면 엔진이 죽거나 틀린 결과를 낼 수 있다고 경고합니다. 시험용 Deployment에 먼저 적용합니다.

새 파드의 시작 로그에서 같은 명령으로 `enable_prefix_caching=True`를 확인합니다. 모델별 설정이 끄는 모델은 플래그를 줘도 `False`로 남습니다. 서비스의 시스템 프롬프트는 `system.txt`로 저장해 둡니다. 내 PC에서 질문만 다른 요청 두 개를 차례로 보냅니다. `max_tokens: 1`로 답은 한 토큰만 받습니다.

```bash
for q in '휴가 규정을 알려 줘' '출장비 한도를 알려 줘'; do
  jq -n --rawfile sys system.txt --arg q "$q" '{model: "chat", max_tokens: 1,
    messages: [{role: "system", content: $sys}, {role: "user", content: $q}]}' |
  curl -s localhost:8000/v1/chat/completions \
    -H 'Content-Type: application/json' -d @- -o /dev/null
done
```

두 프롬프트가 앞의 8,000토큰까지 같고 각각 8,200토큰이라고 놓으면 카운터는 이렇게 늘어납니다. 첫 요청은 적중 0, 두 번째 요청은 꽉 찬 블록 500개만큼 8,000토큰이 적중합니다.

```console
$ curl -s localhost:8000/metrics | grep -E '^vllm:prefix_cache_(queries|hits)_total'
vllm:prefix_cache_queries_total{engine="0",model_name="chat"} 16400.0
vllm:prefix_cache_hits_total{engine="0",model_name="chat"} 8000.0
```

합계로는 8,000 ÷ 16,400 ≈ 49%이지만 두 번째 요청만 보면 8,000 ÷ 8,200 ≈ 98%입니다. 운영에서는 Prometheus로 5분 동안의 적중률과 TTFT의 p99를 같이 봅니다.

```promql
sum(rate(vllm:prefix_cache_hits_total{model_name="chat"}[5m]))
  / sum(rate(vllm:prefix_cache_queries_total{model_name="chat"}[5m]))
```

```promql
histogram_quantile(0.99,
  sum by (le) (rate(vllm:time_to_first_token_seconds_bucket{model_name="chat"}[5m])))
```

적중률이 낮으면 `vllm:kv_cache_usage_perc`도 봅니다. 이 값은 실행 중인 요청이 잡은 블록만 셉니다. 1에 가깝게 머물면 빈 블록이 거의 없어서, 남겨 둔 캐시 블록도 곧 새 요청에 내줘집니다.

> [!WARNING]
> 여러 고객이 한 서버를 쓰면 응답 시간 차이로 다른 요청에 같은 앞부분이 있었는지 짐작할 수 있습니다. 설계 문서는 요청에 `cache_salt`를 넣어 같은 값을 쓴 요청끼리만 캐시를 나누는 방법을 안내합니다.
