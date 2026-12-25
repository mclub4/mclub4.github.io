---
title: "첫 글자는 금방 뜨는데 왜 답변은 한참 걸릴까"
description: "토큰당 지연이 똑같이 100ms인 두 답변 중 하나만 9.9초 동안 멈춰 보이는 이유를 계산해 봅니다."
category: ai
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "첫 토큰을 받기까지 걸린 시간(TTFT)과 전체 응답 시간이 같아도 나머지 답이 끝에 몰려오면 화면은 멈춰 보입니다."
  - "첫 토큰을 받고 9.9초 뒤에 99토큰을 한꺼번에 받으면 NVIDIA GenAI-Perf의 계산법으로는 토큰당 지연이 100ms입니다."
  - "답변이 얼마나 오래 끊겼는지 보려면 클라이언트에서 토큰 수로 나누기 전의 도착 간격을 확인합니다."
tags: [LLM, 스트리밍, TTFT, ITL, 토큰 처리량, GenAI-Perf]
needs: [p99]
next: [llm-serving, tensor-parallel]
sources:
  - { t: "NVIDIA GenAI-Perf, Metrics", u: "https://docs.nvidia.com/deeplearning/triton-inference-server/user-guide/docs/perf_analyzer/genai-perf/README.html#metrics" }
  - { t: "NVIDIA NIM, 첫 토큰 대기 시간과 생성 시간", u: "https://docs.nvidia.com/nim/benchmarking/llm/metrics" }
  - { t: "Bash 매뉴얼, 산술식과 echo", u: "https://manpages.debian.org/trixie/bash/bash.1.en.html" }
  - { t: "vLLM v0.35.0, 서버에서 재는 토큰 사이 지연", u: "https://docs.vllm.ai/en/v0.35.0/usage/metrics/" }
  - { t: "nginx 공식 문서, 프록시의 응답 버퍼링", u: "https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_buffering" }
---

두 사람이 챗봇에 같은 질문을 보냅니다. 한 사람은 답이 나오는 대로 읽어 내려갑니다. 다른 사람은 첫 글자만 한참 보고 있다가 나머지 답을 한꺼번에 받습니다. 두 사람 다 답을 끝까지 받는 데는 10초가 걸립니다.

## 5초가 지났을 때 얼마나 읽을 수 있을까

답을 다 쓰기 전에 조금씩 나눠 보내는 방식을 스트리밍이라고 합니다. HTTP 요청은 한 번만 보내도 답은 여러 번에 걸쳐 받습니다. 이렇게 한 번에 받는 답의 일부를 여기서는 한 묶음이라고 부르겠습니다.

모델이 글을 다루는 단위는 토큰입니다. 한 토큰이 꼭 한 글자는 아닙니다. 여기서는 두 답변 모두 100토큰이고 첫 토큰을 받자마자 화면에 첫 글자가 뜬다고 해 봅니다.

답을 받는 프로그램을 클라이언트라고 합니다. 두 사람의 클라이언트를 A와 B로 부르겠습니다. A에는 0.1초(100ms)마다 한 토큰씩 도착합니다. B에도 100ms 뒤에 첫 토큰이 오지만 나머지 99개는 10초가 될 때 한꺼번에 옵니다.

```bars
title: 요청을 보내고 5초 뒤와 10초 뒤에 받은 토큰 수
desc: 막대는 각 시점까지 클라이언트에 도착한 토큰을 모두 센 값입니다.
rows:
  - { t: 5초 뒤 A, v: 50, label: 50개, tone: blue }
  - { t: 5초 뒤 B, v: 1, label: 1개, tone: orange }
  - { t: 10초 뒤 A, v: 100, label: 100개, tone: blue }
  - { t: 10초 뒤 B, v: 100, label: 100개, tone: orange }
```

5초는 5,000ms입니다. A에는 그동안 `5,000 ÷ 100 = 50`개가 도착해 답의 절반이 보입니다. B에는 여전히 첫 글자만 보입니다.

## 첫 토큰을 받은 뒤에 차이가 납니다

요청을 보내고 첫 토큰을 받기까지 걸린 시간을 TTFT(Time to First Token)라고 합니다. 두 번째 묶음은 A에는 요청을 보낸 지 200ms 만에, B에는 10,000ms 만에 옵니다.

요청을 보낸 시각(`sent`)을 0으로 놓습니다. 첫 묶음과 다음 묶음이 도착한 시각은 각각 `first`와 `second`에 밀리초 단위로 넣습니다. 내 PC의 Bash에서 두 구간의 길이를 구합니다. 아래는 [Bash 매뉴얼](https://manpages.debian.org/trixie/bash/bash.1.en.html)의 산술식과 `echo` 출력 형식을 따른 계산 예시입니다.

```console
$ sent=0 first=100 second=200
$ echo A $((first - sent)) $((second - first))
A 100 100
$ second=10000
$ echo B $((first - sent)) $((second - first))
B 100 9900
```

앞 숫자는 TTFT로 둘 다 100ms입니다. 뒤 숫자는 첫 묶음을 받고 다음 묶음까지 기다린 시간입니다. B의 화면에는 **9,900ms, 곧 9.9초** 동안 새 글자가 뜨지 않습니다.

NVIDIA GenAI-Perf 문서에서는 요청을 보내고 첫 응답을 받기까지를 TTFT로 정의합니다. 이 예시에서는 첫 응답에 바로 답이 들어 있습니다. 서버가 요청을 받았다는 알림부터 보낸다면 첫 응답이 와도 읽을 글자가 없습니다. 이때는 화면에 첫 글자가 뜬 시각도 따로 남깁니다.

## 9.9초를 기다렸는데 토큰당 100ms가 나옵니다

토큰 사이 지연을 ITL(Inter Token Latency)이라고 합니다. [GenAI-Perf의 계산법](https://docs.nvidia.com/deeplearning/triton-inference-server/user-guide/docs/perf_analyzer/genai-perf/README.html#metrics)을 따르면 한 요청에서 연달아 받은 두 묶음의 도착 간격을 구합니다. 이 간격을 **뒤에 온 묶음에 담긴 새 토큰 수**로 나눕니다.

GenAI-Perf 문서는 이 도구 대신 [AIPerf](https://github.com/ai-dynamo/aiperf/blob/v0.15.0/docs/metrics-reference.md#inter-token-latency-itl)를 쓰라고 안내합니다. AIPerf는 `(요청 전체 시간 − TTFT) ÷ (출력 토큰 수 − 1)`로 평균을 구하는데, 계산법은 달라도 이 예에서는 결과가 같습니다.

같은 PC의 Bash에서 첫 두 묶음으로 ITL을 구합니다. 아래는 Bash 매뉴얼의 `echo` 출력 형식을 따른 계산 예시입니다.

```console
$ echo A $(((200 - 100) / 1))
A 100
$ echo B $(((10000 - 100) / 99))
B 100
```

A는 한 토큰씩 100번 받으니 묶음 사이에 간격이 99개 생깁니다. 각각 100ms입니다. B는 두 번 받았으니 간격이 하나뿐입니다. 이 간격 9,900ms를 99로 나누면 똑같이 100ms가 나옵니다. 실제로 100ms마다 한 토큰씩 받은 쪽은 A뿐입니다.

이번에는 B가 첫 토큰까지 포함해 100개를 10초 뒤에 한꺼번에 받았다고 해 봅니다. 이때 TTFT는 10초입니다. 묶음이 하나라서 이 방식으로 구할 ITL은 없습니다.

## 초당 몇 토큰을 받았을까

두 사람 모두 100ms 만에 첫 글자를 본 처음 예시로 돌아갑니다. 마지막 토큰을 받는 순간 요청도 끝났다면 전체 응답 시간은 10초입니다. 클라이언트에서 잰 생성 시간은 첫 토큰부터 마지막 토큰까지입니다. 전체 응답 시간에서 TTFT를 뺀 `10 - 0.1 = 9.9`초입니다.

출력 토큰 처리량은 받은 답변 토큰 수를 전체 측정 시간(초)으로 나눈 값입니다. A 한 건만 10초 동안 재면 `100 ÷ 10 = 10`토큰/초입니다.

A와 B가 동시에 요청을 보내 같은 10초 동안 각각 100개를 받았다고 해 봅니다. 두 건을 합친 처리량은 `(100 + 100) ÷ 10 = 20`토큰/초로 두 배입니다. 그래도 B의 화면은 첫 글자에서 9.9초 동안 멈춰 있습니다.

## 서버에서도 9.9초 동안 멈췄을까

클라이언트의 기록만으로는 서버가 두 번째 토큰을 언제 만들었는지 모릅니다. [vLLM 서버의 토큰 간격 지표](/posts/llm-serving/)도 여러 요청의 값을 모아 두므로 B 한 건의 간격을 골라낼 수 없습니다.

서버에서는 답변을 내보낼 때마다, 클라이언트에서는 받을 때마다 시각을 남깁니다. 클라이언트 쪽은 리눅스 PC의 Bash 5 이상에서 `curl`로 확인할 수 있습니다. `-N`은 받은 내용을 모아 두지 않고 바로 내보내라는 옵션입니다. `$EPOCHREALTIME`은 Bash가 마이크로초 단위로 알려 주는 현재 시각(초)입니다. `request.json`에는 `"stream": true`를 넣은 요청 본문을 둡니다.

```bash
curl -sN https://api.example.com/v1/chat/completions \
  -H 'Content-Type: application/json' -d @request.json |
  while IFS= read -r line; do printf '%s %s\n' "$EPOCHREALTIME" "$line"; done
```

줄마다 앞에 받은 시각이 붙으므로, 이웃한 두 줄의 시각을 빼면 도착 간격이 나옵니다. 그런 다음 양쪽에서 [같은 요청의 기록](/posts/logs-metrics-traces/)을 찾습니다. 서버가 보낸 간격과 클라이언트가 받은 간격을 각각 구해 견줍니다.

서버도 첫 토큰을 보낸 뒤 9.9초 동안 다음 내용을 보내지 않았다면 서버에서 토큰을 만든 시각을 확인합니다. 토큰을 만들고도 모아 뒀다가 보냈을 수 있습니다.

서버가 100ms마다 답을 보냈다면 중간에서 응답을 전달하는 프록시를 확인합니다. 예를 들어 nginx는 [응답 버퍼링](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_buffering) 기능으로 서버에서 받은 내용을 잠시 저장할 수 있습니다. 이 기능은 기본으로 켜져 있습니다. 프록시가 응답을 받은 간격과 내보낸 간격을 비교합니다. 버퍼링이 원인이면 스트리밍 경로의 `location`에 `proxy_buffering off;`를 두거나, 서버가 응답 헤더 `X-Accel-Buffering: no`를 보내게 합니다.

클라이언트까지 100ms마다 도착했는데 화면만 멈췄다면 답을 표시한 시각을 봅니다. 앱이 마지막 묶음을 받은 뒤에야 화면을 갱신했다면 사용자는 그때까지 기다려야 합니다.
