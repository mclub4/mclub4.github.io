---
title: "서버 시계가 뒤로 가면 5초 타임아웃은 언제 끝날까"
description: "5초 타임아웃이 8초로 늘어나는 이유를 리눅스의 두 시계로 확인하고, chrony 로그에서 시계가 바뀐 흔적을 찾습니다."
category: linux
level: 3
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "벽시계로 5초 뒤를 마감으로 정하고 기다리다 시계를 한 번에 3초 뒤로 돌리면 마감까지 총 8초가 걸립니다."
  - "리눅스의 단조 시계인 CLOCK_MONOTONIC은 시계를 돌려도 영향을 받지 않고 절전 시간은 세지 않습니다. 같은 상황에서 서버가 절전에 들어가지 않았다면 5초 뒤에 끝납니다."
  - "로그에 남길 시각은 벽시계로 읽고, 요청에 걸린 시간과 남은 시간은 단조 시계로 잽니다."
tags: [타임아웃, 단조 시계, CLOCK_MONOTONIC, NTP, chrony, chronyc]
needs: [totp-airplane]
next: [lease-election]
sources:
  - { t: "리눅스 매뉴얼, clock_nanosleep(2)의 절대 시각과 상대 시간", u: "https://man7.org/linux/man-pages/man2/clock_nanosleep.2.html" }
  - { t: "리눅스 매뉴얼, clock_gettime(2)과 시계별 동작", u: "https://man7.org/linux/man-pages/man2/clock_gettime.2.html" }
  - { t: "파이썬 time 모듈, monotonic과 get_clock_info", u: "https://docs.python.org/3/library/time.html#time.monotonic" }
  - { t: "chrony 4.9 설정 매뉴얼, makestep", u: "https://chrony-project.org/doc/4.9/chrony.conf.html#makestep" }
  - { t: "chrony 4.9 명령 매뉴얼, tracking 출력과 각 항목의 뜻", u: "https://chrony-project.org/doc/4.9/chronyc.html#tracking" }
---

웹 서버가 다른 서버에 요청을 보내고 답을 5초까지만 기다리기로 했습니다. 1초쯤 지나서 화면에 남은 시간을 띄워 봅니다. 4초가 남았을 텐데 화면에는 **7초**라고 나옵니다.

## 1초를 기다렸는데 왜 7초가 남을까

답을 기다리는 사이에 웹 서버의 시계가 3초 뒤로 갔다고 해 봅니다. 지금 몇 시인지 알려 주는 벽시계와 뒤로 가지 않는 단조 시계로 같은 1초를 재 봅니다.

파이썬에서 `time.time()`은 벽시계를, `time.monotonic()`은 단조 시계를 읽습니다. 실제 서버 시계는 그대로 두고 두 번째로 읽은 벽시계 값에서만 3초를 뺍니다.

파이썬 3.13이 설치된 리눅스 서버에서 실행합니다. 아래는 파이썬 `time` 문서의 동작에 따라 정확히 1초가 흘렀다고 가정한 출력입니다.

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

둘째 줄에서는 단조 시계로 잰 1초를 5초에서 빼니 4초가 남습니다. 실제로는 `time.sleep(1)`에서 돌아오기까지 1초보다 더 걸릴 수 있습니다. 그만큼 두 줄의 남은 시간도 짧아집니다.

```spans
title: 답이 오지 않으면 언제 기다리기를 그만둘까
desc: 요청을 보낸 지 1초 만에 벽시계를 한 번에 3초 뒤로 돌렸습니다.
axis: { from: 0, to: 8, step: 1, unit: 초 }
rows:
  - t: 벽시계로 정한 마감
    bars:
      - { from: 0, to: 1, t: 1초, tone: gray }
      - { from: 1, to: 8, t: 7초 더 대기, tone: red }
  - t: 단조 시계로 잰 5초
    bars:
      - { from: 0, to: 1, t: 1초, tone: gray }
      - { from: 1, to: 5, t: 4초 더 대기, tone: green }
foot: 가로축은 요청을 보낸 뒤 흐른 시간입니다. 서버는 절전 상태에 들어가지 않았습니다.
```

리눅스에서 `clock_nanosleep()`을 호출하면 해당 스레드가 잠시 멈춥니다. 첫 번째 인자로 벽시계(`CLOCK_REALTIME`)를 골라도 두 번째 인자 `flags`에 따라 결과가 달라집니다.

| `flags` | 낮 12시 정각에 지정한 값 | 1초 뒤 벽시계를 한 번에 3초 뒤로 돌리면 |
| --- | --- | --- |
| `TIMER_ABSTIME` | 절대 시각인 낮 12시 00분 05초 | 마감까지 7초 남음 |
| `0` | 상대 시간인 5초 | 마감까지 4초 남음 |

상대 시간으로 5초를 넘기면 커널은 벽시계를 돌려도 대기 시간을 늘리지 않습니다. 마감이 지나고 나서 프로그램이 다시 실행되기까지는 시간이 더 걸릴 수 있습니다.

## 파이썬은 어느 시계를 읽었을까

`time.get_clock_info()`에 함수 이름을 넣으면 파이썬이 시간을 어디서 읽어 오는지 알 수 있습니다. 같은 리눅스 서버에서 실행합니다. 출력 예시의 마지막 두 줄에서 [CPython 3.13 소스](https://raw.githubusercontent.com/python/cpython/v3.13.18/Python/pytime.c)에 나오는 함수 이름을 확인할 수 있습니다.

```console
$ python3 -I -B - <<'PY'
import time
for name in ('time', 'monotonic'):
    print(name, time.get_clock_info(name).implementation)
PY
time clock_gettime(CLOCK_REALTIME)
monotonic clock_gettime(CLOCK_MONOTONIC)
```

두 경우 모두 `clock_gettime()`으로 리눅스에 시각을 묻습니다. 괄호 안이 다릅니다.

`CLOCK_REALTIME`이 **벽시계**입니다. 관리자가 직접 시각을 바꿀 수도 있고, 다른 서버와 시각을 맞추는 프로그램이 바꿀 수도 있습니다. 로그에 요청이 들어온 날짜와 시각을 남길 때 이 시계를 씁니다. [인증서의 유효 기간](https://www.rfc-editor.org/rfc/rfc5280.html#section-4.1.2.5)을 확인하거나 [TOTP 로그인](/posts/totp-airplane/) 코드를 검사할 때도 현재 시각이 필요합니다.

`CLOCK_MONOTONIC`이 **단조 시계**입니다. 리눅스에서는 부팅한 뒤 컴퓨터가 깨어 있던 시간을 셉니다. 벽시계를 어제로 돌려도 이 값은 줄지 않습니다. 요청을 보낼 때와 답을 받을 때 두 번 읽어서 그 차이로 응답 시간을 잽니다.

파이썬 3.3부터는 `time.monotonic()`으로 이 값을 읽습니다. 요청을 보낼 때 `deadline = time.monotonic() + 5`로 마감을 한 번만 정합니다. 한 번 실패해서 다시 보낼 때는 `deadline - time.monotonic()`만큼만 기다립니다. 첫 시도에 4초를 썼다면 두 번째에 쓸 수 있는 시간은 1초입니다. 남은 시간이 0 이하면 다시 보내지 않습니다.

절전 상태에서 보낸 시간까지 세려면 리눅스 2.6.39부터 지원하는 `CLOCK_BOOTTIME`을 씁니다. 파이썬 3.7부터는 `time.clock_gettime(time.CLOCK_BOOTTIME)`으로 읽습니다.

예를 들어 1초를 기다린 뒤 서버가 4초 동안 절전 상태였다고 해 봅니다. 깨어난 순간 `CLOCK_MONOTONIC`으로는 4초가 남습니다. `CLOCK_BOOTTIME`으로는 5초가 다 지났습니다.

## Go의 `time.Now()`는 어느 시계를 읽을까

2017년 1월 1일, [Cloudflare의 DNS 서버에서 일부 도메인의 주소를 찾지 못했습니다](https://blog.cloudflare.com/how-and-why-the-leap-second-affected-cloudflare-dns/). 협정 세계시에 1초를 더하는 윤초를 처리하면서 시계가 뒤로 갔습니다. 다른 서버에 주소를 물어보고 답을 받기까지 걸린 시간이 음수로 나왔습니다. 이 값이 다음에 물어볼 서버를 고르는 계산에 들어가면서 오류가 났습니다.

당시 코드는 Go의 `time.Now()`로 시작과 끝을 쟀습니다. [Go 1.9부터](https://go.dev/doc/go1.9#time) `time.Now()`는 벽시계와 단조 시계 값을 함께 담습니다. `start := time.Now()`로 시작 시각을 기억해 두면 `time.Since(start)`는 단조 시계로 경과 시간을 계산합니다.

Go는 시작 시각을 JSON으로 저장할 때 단조 시계 값을 뺍니다. 프로그램을 실행할 때마다 단조 시계의 기준점이 달라지기 때문입니다. 저장한 시작 시각을 다시 읽어 `end.Sub(start)`를 호출하면 [Go는 두 벽시계 값의 차이를 구합니다](https://github.com/golang/go/blob/go1.27.5/src/time/time.go#L48-L68). 단조 시계로 계산하려면 시작 시각과 종료 시각에 모두 단조 시계 값이 있어야 합니다.

## 시각을 맞출 때마다 뒤로 갈까

가상 머신은 [물리 서버 점검으로 실행이 잠시 멈추면](https://learn.microsoft.com/en-us/azure/virtual-machines/linux/time-sync) 그만큼 시계가 늦을 수 있습니다. 이럴 때 네트워크로 다른 컴퓨터와 시각을 맞추는 규약이 NTP입니다. 리눅스에서 NTP로 시계를 맞추는 프로그램 중 하나가 chrony의 `chronyd`입니다.

`chronyd`는 보통 시계가 늦으면 조금 빨리 가게 하고 빠르면 조금 천천히 가게 합니다. 이렇게 속도를 조절해 차이를 줄이는 방식을 **slew**라고 합니다. 리눅스의 단조 시계도 이때 속도가 달라집니다. 그래도 뒤로 가지는 않습니다.

차이가 크면 속도만 조절해서는 맞추는 데 한참 걸립니다. 그래서 처음 예처럼 12시 00분 01초에서 곧장 11시 59분 58초로 옮기기도 합니다. 이렇게 시각을 한 번에 바꾸는 방식이 **step**입니다.

chrony 설정 파일에 `makestep 1.0 3`이 있다고 해 봅니다. 앞의 `1.0`은 시계가 1초 넘게 어긋나면 step을 쓰라는 뜻입니다. 뒤의 `3`은 `chronyd`가 시작한 뒤 처음 세 번의 시계 갱신에만 이 규칙을 적용하라는 뜻입니다. 첫 갱신 때 시계가 3초 빠르면 뒤로 돌립니다. 네 번째라면 같은 3초라도 속도를 늦춰서 맞춥니다.

## 방금 시계가 뒤로 갔는지 어떻게 알까

`chronyc tracking`은 지금 시계가 얼마나 어긋나 있는지 보여 줍니다. `chronyd`가 실행 중인 리눅스 서버에서 확인합니다. chrony 4.9 매뉴얼의 출력에서 세 줄을 골랐습니다.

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

`Leap status`가 `Not synchronised`라면 현재 시계가 동기화되지 않은 상태입니다. 예시처럼 `Normal`이어도 아까 시계를 돌렸는지는 알 수 없습니다. 이미 3초를 바로잡았다면 지금은 차이가 거의 없을 수 있습니다.

`chronyd`가 시계를 한 번에 옮겼는지 보려면 당시 로그를 찾습니다. 배포판에 따라 서비스 이름이 `chronyd`이거나 `chrony`입니다. systemd가 로그를 보관하는 서버에서 [`journalctl`](https://man7.org/linux/man-pages/man1/journalctl.1.html)로 두 이름을 함께 조회합니다. 아래는 [Red Hat 문서](https://access.redhat.com/solutions/7111314)의 로그 한 줄에서 서버 이름만 바꾼 예시입니다.

```console
$ sudo journalctl -u chronyd -u chrony --no-pager | grep 'System clock was stepped by'
Feb 28 18:51:03 web-01 chronyd[2188]: System clock was stepped by -3855.107051 seconds
```

[`System clock was stepped by` 뒤의 숫자](https://raw.githubusercontent.com/mlichvar/chrony/4.9/reference.c)는 시계를 몇 초 옮겼는지 나타냅니다. 여기서는 음수이므로 시계를 약 3,855초 뒤로 돌렸습니다.
