---
title: "서버 시계가 뒤로 가면 5초 타임아웃은 언제 끝날까"
description: "1초를 기다렸는데 7초가 더 남았습니다. 리눅스의 두 시계로 같은 요청을 재고, chrony에서 시계가 바뀐 흔적을 찾습니다."
category: linux
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "벽시계로 마감 시각을 정한 뒤 시계가 3초 뒤로 가면 5초 타임아웃이 8초 만에 끝납니다."
  - "로그에 남길 시각은 벽시계로 읽고, 요청에 걸린 시간과 남은 시간은 뒤로 가지 않는 단조 시계로 잽니다."
tags: [타임아웃, 단조 시계, CLOCK_MONOTONIC, NTP, chrony, chronyc]
needs: [totp-airplane]
next: [lease-election]
sources:
  - { t: "리눅스 매뉴얼, clock_gettime(2)과 시계별 동작", u: "https://man7.org/linux/man-pages/man2/clock_gettime.2.html" }
  - { t: "파이썬 time 모듈, monotonic과 get_clock_info", u: "https://docs.python.org/3/library/time.html#time.monotonic" }
  - { t: "Go time 패키지 소스, 두 시계로 시간을 계산하는 규칙", u: "https://go.dev/src/time/time.go#L10" }
  - { t: "chrony 4.9 설정 매뉴얼, makestep", u: "https://chrony-project.org/doc/4.9/chrony.conf.html#makestep" }
  - { t: "chrony 4.9 명령 매뉴얼, tracking 출력과 각 항목의 뜻", u: "https://chrony-project.org/doc/4.9/chronyc.html#tracking" }
---

서버에 요청을 보내고 답을 5초까지만 기다리기로 했습니다. 1초쯤 지나서 화면에 남은 시간을 띄워 봅니다. 4초가 남았을 텐데 화면에는 **7초**라고 나옵니다.

## 1초를 기다렸는데 왜 7초가 남을까

답을 기다리는 사이에 시각을 맞추는 프로그램이 서버 시계를 3초 뒤로 돌렸다고 해 봅니다. 지금 몇 시인지 알려 주는 벽시계와 뒤로 가지 않는 단조 시계로 같은 1초를 재 봅니다.

파이썬에서 `time.time()`은 벽시계를, `time.monotonic()`은 단조 시계를 읽습니다. 실제 서버 시계는 그대로 두고 두 번째로 읽은 벽시계 값에서만 3초를 뺍니다.

```console
$ python3 -I -B - <<'PY'
import time

wall = time.time()
start = time.monotonic()
time.sleep(1)
now = time.time() - 3
end = time.monotonic()

print('벽시계     경과 %.3f초  남은 시간 %.3f초' % (now - wall, wall + 5 - now))
print('단조 시계  경과 %.3f초  남은 시간 %.3f초' % (end - start, start + 5 - end))
PY
벽시계     경과 -2.000초  남은 시간 7.000초
단조 시계  경과 1.000초  남은 시간 4.000초
```

첫 줄의 경과 시간이 음수입니다. 낮 12시 정각에 요청을 보냈다면 1초 뒤에는 12시 00분 01초입니다. 여기서 3초를 빼면 11시 59분 58초입니다. 요청을 보내기 2초 전으로 돌아갔습니다.

정해 둔 시간 안에 답이 오지 않아 대기를 끝내는 걸 타임아웃이라고 합니다. 프로그램은 요청을 보낼 때 벽시계를 보고 마감을 12시 00분 05초로 정했습니다. 시계를 돌려도 이 마감 시각은 그대로입니다. 11시 59분 58초부터 마감까지는 7초가 남았습니다.

```spans
title: 답이 오지 않으면 언제 기다리기를 그만둘까
desc: 요청을 보낸 지 1초 만에 서버 시계를 3초 뒤로 돌렸습니다.
axis: { from: 0, to: 8, step: 1, unit: 초 }
rows:
  - t: 벽시계
    bars:
      - { from: 0, to: 1, t: 1초, tone: gray }
      - { from: 1, to: 8, t: 7초 더 대기, tone: red }
  - t: 단조 시계
    bars:
      - { from: 0, to: 1, t: 1초, tone: gray }
      - { from: 1, to: 5, t: 4초 더 대기, tone: green }
foot: 가로축은 요청을 보낸 뒤 실제로 흐른 시간입니다.
```

여기서 8초를 기다린 쪽은 리눅스에 ‘낮 12시 00분 05초까지 기다려 달라’고 한 셈입니다. 처음부터 ‘5초 동안 기다려 달라’고 했다면 어떨까요? 리눅스에서 이렇게 대기 시간을 지정하면 도중에 벽시계를 돌려도 3초를 더 기다리지 않습니다.

## 파이썬은 어느 시계를 읽었을까

`time.get_clock_info()`에 함수 이름을 넣으면 파이썬이 시간을 어디서 읽어 오는지 알 수 있습니다. 리눅스에서 실행한 결과입니다.

```console
$ python3 -I -B - <<'PY'
import time
for name in ('time', 'monotonic'):
    print(name, time.get_clock_info(name).implementation)
PY
time clock_gettime(CLOCK_REALTIME)
monotonic clock_gettime(CLOCK_MONOTONIC)
```

두 줄 모두 리눅스에 시각을 묻는 함수는 `clock_gettime()`입니다. 괄호 안이 다릅니다.

`CLOCK_REALTIME`이 **벽시계**입니다. 관리자가 직접 시각을 바꿀 수도 있고, 다른 서버와 시각을 맞추는 프로그램이 바꿀 수도 있습니다. 로그에 요청이 들어온 날짜와 시각을 남길 때 이 시계를 씁니다.

`CLOCK_MONOTONIC`이 **단조 시계**입니다. 리눅스에서는 부팅한 뒤 컴퓨터가 깨어 있던 시간을 셉니다. 벽시계를 어제로 돌려도 이 값은 줄지 않습니다. 요청을 보낼 때와 답을 받을 때 두 번 읽어서 그 차이로 응답 시간을 잽니다.

파이썬 3.3부터는 `time.monotonic()`으로 이 값을 읽습니다. 요청을 보낼 때 `deadline = time.monotonic() + 5`로 마감을 정합니다. 한 번 실패해서 다시 보낼 때는 `deadline - time.monotonic()`만큼만 기다립니다. 첫 시도에 4초를 썼다면 두 번째에 쓸 수 있는 시간은 1초입니다. 남은 시간이 0 이하면 다시 보내지 않습니다.

## Go의 `time.Now()`는 어느 시계를 읽을까

2017년 1월 1일, [Cloudflare의 DNS 서버에서 일부 도메인의 주소를 찾지 못했습니다](https://blog.cloudflare.com/how-and-why-the-leap-second-affected-cloudflare-dns/). 협정 세계시에 1초를 더하는 윤초를 처리하면서 시계가 뒤로 갔습니다. 다른 서버에 주소를 물어보고 답을 받기까지 걸린 시간이 음수로 나왔습니다. 이 값이 다음에 물어볼 서버를 고르는 계산에 들어가면서 오류가 났습니다.

당시 코드는 Go의 `time.Now()`로 시작과 끝을 쟀습니다. [Go 1.9부터](https://go.dev/doc/go1.9#time) `time.Now()`는 벽시계와 단조 시계 값을 함께 담습니다. `start := time.Now()`로 시작 시각을 기억해 두면 `time.Since(start)`는 단조 시계로 경과 시간을 계산합니다.

Go는 시작 시각을 JSON으로 저장할 때 단조 시계 값을 뺍니다. 그 값은 프로그램을 실행할 때마다 기준점이 달라지기 때문입니다. 저장해 둔 시작 시각을 읽어 와서 `end.Sub(start)`로 차이를 구하면 어떻게 될까요? 시작과 끝 중 한쪽에라도 단조 시계 값이 없으면 Go는 벽시계끼리 뺍니다.

## 시각을 맞출 때마다 뒤로 갈까

가상 머신은 [물리 서버 점검으로 실행이 잠시 멈추면](https://learn.microsoft.com/en-us/azure/virtual-machines/linux/time-sync) 그만큼 시계가 늦을 수 있습니다. 이럴 때 네트워크로 다른 컴퓨터와 시각을 맞추는 규약이 NTP입니다. 리눅스에서 NTP로 시계를 맞추는 프로그램 중 하나가 chrony의 `chronyd`입니다.

`chronyd`는 보통 늦은 시계는 조금 빨리 가게 하고 빠른 시계는 조금 천천히 가게 합니다. 이렇게 속도를 조절해 차이를 줄이는 방식을 **slew**라고 합니다. 리눅스의 단조 시계도 이때 속도가 달라집니다. 그래도 뒤로 가지는 않습니다.

차이가 크면 속도만 조절해서는 맞추는 데 한참 걸립니다. 그래서 처음 예처럼 12시 00분 01초에서 곧장 11시 59분 58초로 옮기기도 합니다. 이렇게 시각을 한 번에 바꾸는 방식이 **step**입니다.

chrony 설정 파일에 `makestep 1.0 3`이 있다고 해 봅니다. 앞의 `1.0`은 시계가 1초 넘게 어긋나면 step을 쓰라는 뜻입니다. 뒤의 `3`은 `chronyd`가 시작한 뒤 처음 세 번의 시계 갱신에만 이 규칙을 적용하라는 뜻입니다. 첫 갱신 때 시계가 3초 빠르면 뒤로 돌립니다. 네 번째라면 같은 3초라도 속도를 늦춰서 맞춥니다.

## 방금 시계가 뒤로 갔는지 어떻게 알까

`chronyc tracking`으로 지금 얼마나 어긋나 있는지 봅니다. chrony 4.9 매뉴얼의 출력에서 세 줄을 골랐습니다.

```console
$ chronyc tracking
...
System time     : 0.000006523 seconds slow of NTP time
Last offset     : -0.000006747 seconds
...
Leap status     : Normal
```

`System time`은 서버의 벽시계와 `chronyd`가 추정한 현재 시각의 차이입니다. `slow`이니 서버 시계가 약 6.5마이크로초 늦습니다. 1마이크로초는 100만 분의 1초입니다.

`Last offset`은 마지막으로 시계를 갱신할 때 새로 알게 된 오차입니다. 여기서 음수는 그때까지 `chronyd`가 추정한 시각이 기준보다 늦었다는 뜻입니다. 시계를 뒤로 돌렸다는 표시는 아닙니다.

`Leap status`가 `Not synchronised`라면 시각을 아직 맞추지 못한 상태입니다. 예시처럼 `Normal`이어도 아까 시계를 돌렸는지는 알 수 없습니다. 이미 3초를 고쳤다면 지금은 차이가 거의 없을 테니까요.

그때의 `chronyd` 로그에서 [`System clock was stepped by`](https://github.com/mlichvar/chrony/blob/4.9/reference.c#L993)를 찾습니다. 이 문구 뒤에는 실제로 시계를 몇 초 옮겼는지 나옵니다. 여기서 숫자가 음수면 시계를 뒤로 돌린 겁니다.

## 여러 서버가 같은 시각을 알아야 할까

인증서에는 [언제부터 언제까지 유효한지](https://www.rfc-editor.org/rfc/rfc5280.html#section-4.1.2.5) 날짜와 시각이 적혀 있습니다. 확인하는 쪽의 벽시계가 늦으면 방금 발급한 인증서를 아직 쓸 수 없다고 판단할 수 있습니다. [TOTP 로그인](/posts/totp-airplane/)도 휴대폰과 서버의 시각이 너무 벌어지면 실패합니다.

여러 서버 중 한 대가 일정 시간만 리더를 맡기로 했다면 어떨까요? 이렇게 기한을 정해 권한을 주는 방식을 리스(lease)라고 합니다. 리더는 계속 일하려면 기한이 끝나기 전에 리스를 갱신해야 합니다.

[쿠버네티스에서 리더를 뽑을 때](https://pkg.go.dev/k8s.io/client-go/tools/leaderelection) 다른 서버들은 리더가 적은 갱신 시각을 그대로 믿지 않습니다. 각자 갱신 기록이 바뀐 걸 본 순간부터 자기 시계로 시간을 잽니다. 그래서 두 서버가 가리키는 시각은 몇 초씩 달라도 됩니다. 다만 한쪽 시계가 훨씬 빨리 가면 리더가 갱신하기도 전에 기한이 지났다고 판단할 수 있습니다.
