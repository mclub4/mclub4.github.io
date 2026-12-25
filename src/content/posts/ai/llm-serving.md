---
title: "LLM 서버의 GPU 메모리는 무엇이 차지할까"
description: "24GB GPU에 가중치 16GB를 올리고도 긴 문서 몇 개를 한꺼번에 요약하기 어려운 이유를 계산해 봅니다."
category: ai
level: 3
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "GPU 메모리는 여러 요청이 함께 쓰는 모델 가중치, 계산 중간값, 앞선 토큰의 계산 결과를 담는 KV cache가 차지합니다."
  - "Llama 3.1 8B에서 키와 값을 FP16으로 저장하면 8천 토큰에 약 1.05GB가 듭니다."
  - "요청끼리 캐시를 공유하지 않으면 각 요청의 입력과 답변 토큰 수를 더해 서버가 확보한 캐시 용량과 견줍니다."
tags: [LLM, GPU 메모리, KV cache, vLLM, PagedAttention, TTFT]
needs: [gpu-sharing]
next: [stream-latency, liquid-cooling, p99, prefix-caching]
sources:
  - { t: "Meta torchtune v0.6.1 소스 코드, Llama 3.1 8B 설정", u: "https://github.com/meta-pytorch/torchtune/blob/v0.6.1/torchtune/models/llama3_1/_model_builders.py#L21-L39" }
  - { t: "vLLM 논문, Efficient Memory Management for Large Language Model Serving with PagedAttention", u: "https://arxiv.org/pdf/2309.06180" }
  - { t: "vLLM v0.35.0 소스 코드, 최대 길이 요청 한 건의 KV cache 확인", u: "https://github.com/vllm-project/vllm/blob/v0.35.0/vllm/v1/core/kv_cache_planning.py#L99-L138" }
  - { t: "vLLM v0.35.0 문서, 서버에서 수집하는 지표", u: "https://docs.vllm.ai/en/v0.35.0/usage/metrics/" }
  - { t: "vLLM v0.35.0 문서, 긴 입력을 나눠 처리할 때의 지연", u: "https://docs.vllm.ai/en/v0.35.0/configuration/optimization/" }
---

네 사람이 동시에 챗봇에 짧은 질문을 보냅니다. 네 사람 모두 곧바로 답을 받습니다. 이번에는 각자 긴 보고서를 붙여 넣고 한 줄로 요약해 달라고 합니다. 두 사람의 화면에만 답이 뜨기 시작합니다.

모델은 그대로고 답도 한 줄이면 됩니다. 그런데 보고서가 길어지면 답을 쓰기도 전에 GPU 메모리가 모자랄 수 있습니다.

## 모델을 한 번만 올리면 얼마나 남을까

이 챗봇은 24GB GPU 한 장에서 대규모 언어 모델(LLM)을 돌립니다. 모델이 학습하면서 정한 숫자가 매개변수입니다. 이 숫자들을 가중치라고 부릅니다.

가중치 크기는 **매개변수 수 × 숫자 하나의 바이트 수**입니다. FP16은 숫자 하나를 16비트, 곧 2바이트에 담는 형식입니다. 매개변수 수를 80억 개로 잡고 4비트씩만 쓸 때와 견줘 봅니다.

내 PC의 64비트 Bash에서 두 식을 계산합니다. 아래는 [bash(1) 매뉴얼](https://manpages.debian.org/trixie/bash/bash.1.en.html)의 산술식과 `echo` 출력 형식을 따른 예시입니다.

```console
$ echo $((8000000000 * 2))
16000000000
$ echo $((8000000000 * 4 / 8))
4000000000
```

10억 바이트를 1GB로 세면 첫 번째 결과는 16GB입니다. 두 번째 식은 8비트가 1바이트라서 8로 나눴습니다. 4비트씩 담으면 가중치만 4GB입니다.

네 사람은 가중치 한 벌을 함께 씁니다. FP16으로 올렸다면 24GB에서 16GB를 빼고 8GB가 남습니다. GPU는 이 중 일부에 계산 중간값을 잠깐 저장합니다. 그래도 글 몇 편을 담기에는 넉넉해 보입니다.

## 한 줄을 쓰려면 보고서를 끝까지 읽어야 합니다

모델은 글을 작은 조각으로 나눠 읽습니다. 이 조각 하나를 토큰이라고 합니다. 답을 쓸 때도 한 번에 한 토큰씩 만듭니다.

가령 보고서 첫 장에 올해 매출이 나옵니다. 요약문에 매출을 적으려면 앞에서 읽은 숫자를 다시 봐야 합니다. 그렇다고 답을 한 토큰 쓸 때마다 보고서 전체를 처음부터 다시 계산하면 오래 걸립니다.

그래서 모델은 토큰을 읽을 때 키(key)와 값(value)이라는 두 묶음의 숫자를 남깁니다. 다음 토큰을 만들 때는 키를 보고 앞의 어느 토큰을 얼마나 참고할지 정합니다. 그런 다음 그 비율에 맞춰 각 토큰의 값을 섞어 씁니다. 이렇게 키와 값을 저장해 두는 곳이 **KV cache**입니다.

입력이 8천 토큰이면 첫 답을 내놓을 때 이미 8천 토큰 분량이 쌓입니다. 다음 토큰을 만들 때는 방금 쓴 답도 참고하므로 캐시는 계속 커집니다.

## 토큰 하나에 몇 바이트가 들까

매개변수가 약 80억 개인 Llama 3.1 8B로 계산해 봅니다. 이 모델은 32개 층에서 차례로 토큰을 처리합니다. 각 층에서 키와 값 한 쌍을 맡는 단위를 KV 헤드(head)라고 합니다.

한 층에 KV 헤드가 8개입니다. 각 헤드는 토큰마다 키와 값에 숫자를 128개씩 저장합니다. 아래 식에서 헤드 크기는 128입니다.

**토큰당 바이트 수 = 2 × 층 수 × KV 헤드 수 × 헤드 크기 × 숫자 하나의 바이트 수**

내 PC의 64비트 Bash에서 키와 값을 FP16으로 저장할 때의 크기를 계산합니다. 아래는 bash(1) 매뉴얼의 출력 형식을 따른 예시입니다.

```console
$ echo $((2 * 32 * 8 * 128 * 2))
131072
$ echo $((131072 * 8000))
1048576000
```

맨 앞의 2는 키와 값 두 종류를 센 겁니다. 맨 뒤의 2는 FP16의 2바이트입니다. 토큰 하나에 131,072바이트, 8천 토큰에 약 1.05GB입니다. 가중치를 4비트로 줄여도 캐시를 FP16으로 두면 이 숫자는 그대로입니다.

```bars
title: Llama 3.1 8B에서 네 사람의 입력이 차지하는 KV cache
desc: 왼쪽은 한 사람당 입력 토큰 수입니다. 막대는 네 사람의 합계입니다.
rows:
  - { t: 2천 토큰, v: 1.048576, label: 1.05GB, tone: blue }
  - { t: 8천 토큰, v: 4.194304, label: 4.19GB, tone: blue }
  - { t: 1만 6천 토큰, v: 8.388608, label: 8.39GB, tone: orange }
foot: 네 요청이 캐시를 공유하지 않을 때 FP16으로 저장한 키와 값만 셉니다.
```

## 남은 8GB를 다 캐시에 쓸 수 있을까

[vLLM v0.35.0](https://docs.vllm.ai/en/v0.35.0/cli/serve/)은 모델을 실행하는 서버 프로그램입니다. 이 예시에서는 vLLM이 캐시 크기를 자동으로 정합니다. `--dtype half`와 `--kv-cache-dtype auto`를 지정하면 가중치와 캐시에 모두 FP16을 씁니다. 캐시 계산에 쓰는 `--gpu-memory-utilization`과 `--block-size`도 직접 정합니다. 두 플래그를 빼면 v0.35.0의 기본값이 쓰여서 아래 숫자가 달라집니다.

`--gpu-memory-utilization 0.95`이면 메모리 사용 한도는 24GB의 95%인 22.8GB입니다. 가중치와 계산 중간값 등에 16.8GB가 든다고 가정합니다. 캐시 몫은 22.8GB에서 16.8GB를 뺀 **6GB**입니다.

vLLM은 시작할 때 가장 긴 요청 한 건이 캐시에 들어가는지 확인합니다. Llama 3.1 8B의 최대 문맥 길이는 입력과 답변을 합쳐 131,072토큰입니다. 이 길이를 그대로 쓰면 키와 값만 131,072 × 131,072바이트로 약 17.18GB입니다. 2³⁰바이트를 1GiB로 세면 16GiB입니다. 캐시가 6GB라면 vLLM이 시작 단계에서 오류를 냅니다.

입력 16,000토큰에 답변 384토큰이면 한 건에 16,384토큰입니다. `--max-model-len 16384`로 최대 길이를 줄이면 한 건에 필요한 캐시는 약 2.15GB입니다. 이제 최대 길이 한 건이 6GB 안에 들어갑니다.

vLLM은 캐시를 일정한 크기의 블록으로 나눕니다. `--block-size 16`이면 한 블록에 16토큰씩 담습니다. 60억 바이트를 한 블록 크기인 2,097,152바이트로 나누면 2,861블록이 들어갑니다. 토큰 수로는 2,861 × 16 = 45,776개입니다.

GPU 서버에서 이 값들을 모두 넣어 vLLM을 시작합니다. 모델 이름은 Hugging Face의 저장소 이름이고, 이 모델은 내려받기 전에 사용 동의가 필요합니다.

```bash
vllm serve meta-llama/Llama-3.1-8B-Instruct --dtype half --kv-cache-dtype auto \
  --gpu-memory-utilization 0.95 --block-size 16 --max-model-len 16384
```

GPU 서버의 vLLM 시작 로그에서 `GPU KV cache size`를 찾습니다. 아래 예시에서는 [vLLM 소스 코드](https://github.com/vllm-project/vllm/blob/v0.35.0/vllm/v1/core/kv_cache_utils.py#L1207-L1225)에 나온 로그 형식에 맞춰 앞서 계산한 값을 넣었습니다.

```text
... GPU KV cache size: 45,776 tokens, ...
```

같은 모델과 저장 형식이라면 로그의 토큰 수에 131,072바이트를 곱해 캐시 크기를 구합니다. 여기서는 약 6GB입니다. 내부용 한 블록을 빼면 45,760토큰이 남습니다.

처음의 네 요청이 캐시를 공유하지 않는다고 해 봅니다. 두 건은 답변까지 32,768토큰이면 됩니다. 세 건은 입력만 48,000토큰이라서 자리가 모자랍니다. 입력을 2천 토큰씩으로 줄이면 답변까지 네 건에 (2,000 + 384) × 4 = 9,536토큰입니다. 이번에는 네 건이 다 들어갑니다.

## 먼저 끝난 자리에 다음 요청을 넣습니다

요청마다 최대 길이만큼 메모리를 잡아 두면 한 줄로 끝나는 답에도 빈자리가 많이 남습니다. vLLM은 답이 길어져 한 블록을 다 쓰면 빈 블록을 하나 더 받아 옵니다. 두 블록이 메모리에서 붙어 있을 필요도 없습니다.

운영체제가 메모리를 페이지로 나눠 쓰듯이 요청마다 블록의 위치를 표에 적어 둡니다. vLLM 논문에서는 이 표를 보고 흩어진 키와 값을 찾아 계산하는 방법을 PagedAttention이라고 부릅니다.

한꺼번에 계산하려고 묶은 요청들을 배치(batch)라고 합니다. 두 요청 중 하나가 먼저 끝나면 기다리던 요청을 그 자리에 넣을 수 있습니다.

```spans
title: 세 번째 요청 C는 언제 시작할까
desc: A는 두 번, B는 여섯 번, C는 네 번 계산하면 끝난다고 가정합니다.
axis: { from: 0, to: 10, step: 2, unit: 회 }
rows:
  - t: 고정 1
    bars:
      - { from: 0, to: 2, t: A, tone: blue }
      - { from: 2, to: 6, t: 빈자리, tone: gray }
      - { from: 6, to: 10, t: C, tone: green }
  - t: 고정 2
    bars: [{ from: 0, to: 6, t: B, tone: ink }]
  - t: 교체 1
    bars:
      - { from: 0, to: 2, t: A, tone: blue }
      - { from: 2, to: 6, t: C, tone: green }
  - t: 교체 2
    bars: [{ from: 0, to: 6, t: B, tone: ink }]
foot: 위 두 줄은 배치를 고정하고 아래 두 줄은 빈자리에 새 요청을 넣습니다.
```

위에서는 B가 끝나야 C를 시작합니다. 아래에서는 A가 끝나자마자 그 자리에 C를 넣습니다. 덕분에 B가 끝날 때 C도 끝납니다. 이렇게 계산을 한 번 마칠 때마다 배치를 새로 짜는 방식이 continuous batching입니다.

## 첫 답이 늦을 때와 답이 끊길 때

vLLM 서버의 `/metrics`에서 세 지표를 봅니다.

| 지표 | 서버에서 재는 시간(초) |
| --- | --- |
| `vllm:time_to_first_token_seconds` | 요청을 받고 첫 토큰을 내놓기까지 걸린 시간(TTFT) |
| `vllm:request_time_per_output_token_seconds` | 요청별로 첫 토큰 이후의 출력 간격을 평균한 값(TPOT) |
| `vllm:inter_token_latency_seconds` | 연달아 출력한 두 토큰 사이의 간격 |

표의 세 지표는 여러 관측값을 구간별로 모은 히스토그램입니다. 한 번 읽어서는 어떤 요청이 언제 멈췄는지 알 수 없습니다.

첫 답이 늦으면 `vllm:num_requests_waiting`을 같이 봅니다. 아직 차례를 기다리는 요청 수입니다. 이때 `vllm:kv_cache_usage_perc`가 1에 가까우면 캐시 블록도 거의 다 쓴 상태입니다.

답이 한 번씩 멈칫하면 요청별 평균인 TPOT로는 놓치기 쉽습니다. Prometheus로 지표를 수집했다면 같은 서버에서 측정한 토큰 간격을 5분 단위로 살펴봅니다. 각 구간의 99백분위수(p99)는 [`histogram_quantile`](https://prometheus.io/docs/prometheus/3.17/querying/functions/#histogram_quantile)로 추정합니다.

```promql
histogram_quantile(0.99, sum by (le) (rate(vllm:inter_token_latency_seconds_bucket[5m])))
```

요청 기록에서 각 요청의 도착 시각과 입력 토큰 수를 대조합니다. 이렇게 하면 p99가 오른 시간대에 긴 입력이 몰렸는지 알 수 있습니다.

GPU가 긴 문서를 한꺼번에 읽느라 쓰던 답의 다음 토큰이 늦어질 수 있습니다. 긴 입력을 나눠 읽는 기능을 chunked prefill이라고 합니다. vLLM V1은 이 기능을 지원하는 환경에서 기본으로 켜 둡니다. GPU 서버의 [시작 로그](https://github.com/vllm-project/vllm/blob/v0.35.0/vllm/config/scheduler.py#L393-L397)에서 `Chunked prefill is enabled` 문구를 찾습니다. 같은 줄에 배치당 토큰 한도(`max_num_batched_tokens`)도 나옵니다.

이미 켜져 있다면 한도가 작을수록 한 번에 읽을 수 있는 입력도 짧아집니다. 쓰던 답의 토큰 간격은 줄어도 새 요청의 첫 토큰은 늦어질 수 있습니다. 시험 서버에서 한도만 달리해 같은 요청을 같은 간격으로 보냅니다. 토큰 간격의 p99가 줄었을 때 TTFT의 p99도 목표 안에 드는지 봅니다.
