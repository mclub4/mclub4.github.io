---
title: "ALB에서 서버를 뺐는데 왜 다운로드가 끊길까"
description: "서버를 교체할 때 먼저 시작한 다운로드만 끊긴다면, ALB가 기다리는 시간과 서버가 연결을 닫은 시각을 비교합니다."
category: network
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "AWS ALB는 등록 해제를 시작한 서버에 새 요청을 보내지 않지만, 이미 시작한 다운로드는 그 서버가 끝까지 맡습니다."
  - "전송 도중 서버가 연결을 닫거나 ALB의 등록 해제 지연 시간이 끝나면 다운로드가 끊길 수 있습니다."
  - "진행 중인 요청과 활성 연결이 모두 없으면 등록 해제는 즉시 끝나지만, 화면에는 지연 시간이 끝날 때까지 `draining`이 남습니다."
tags: [AWS, ALB, 대상 그룹, 등록 해제 지연, draining, curl]
needs: [l4-l7, graceful-shutdown-502]
next: [h2-goaway, websocket-close]
sources:
  - { t: "AWS ALB 대상 그룹의 등록 해제 지연과 상태 표시", u: "https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-target-group-attributes.html" }
  - { t: "AWS ALB 대상 그룹 속성의 기본값과 설정 범위", u: "https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-target-groups.html" }
  - { t: "AWS ALB가 502를 보내는 경우", u: "https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-troubleshooting.html#http-502-issues" }
  - { t: "RFC 9112 8절, HTTP/1.1에서 불완전한 응답을 판단하는 기준", u: "https://www.rfc-editor.org/rfc/rfc9112.html#section-8" }
  - { t: "curl 매뉴얼, 전송 결과 출력과 종료 코드", u: "https://curl.se/docs/manpage.html#-w" }
---

큰 파일을 내려받는 도중에 운영자가 파일 서버 한 대를 교체합니다. 내 다운로드는 중간에 끊깁니다. 그런데 나보다 늦게 시작한 옆자리 동료는 같은 파일을 끝까지 받습니다.

## 먼저 시작한 다운로드는 어느 서버가 맡을까

AWS의 Application Load Balancer(ALB)는 [HTTP 요청마다 서버를 고릅니다](/posts/l4-l7/). AWS에서는 요청을 받을 서버를 대상이라고 부릅니다. 여기서는 파일 서버 A와 B가 같은 대상 그룹에 들어 있습니다.

내 요청은 A가 받았습니다. 파일을 보내는 도중에 운영자가 A를 대상 그룹에서 뺍니다. 이 작업을 등록 해제라고 합니다. ALB가 A의 등록 해제를 시작하면 A에는 새 요청을 보내지 않습니다. 이때 동료가 같은 파일을 요청하면 정상인 B가 받습니다.

```seq
title: A의 등록을 해제하는 동안 B가 새 요청을 받습니다
actors: [내 PC, 동료 PC, ALB, 서버 A, 서버 B]
msgs:
  - { from: 내 PC, to: ALB, t: 파일 요청 }
  - { from: ALB, to: 서버 A, t: 요청 전달 }
  - { from: 서버 A, to: ALB, t: 파일 앞부분, tone: blue }
  - { from: ALB, to: 내 PC, t: 200 OK와 파일 앞부분, tone: blue }
  - { note: A 등록 해제 시작, at: ALB, tone: orange }
  - { from: 동료 PC, to: ALB, t: 같은 파일 요청 }
  - { from: ALB, to: 서버 B, t: 새 요청 전달, tone: green }
  - { from: 서버 A, to: ALB, t: 이어서 전송, tone: blue }
  - { from: 서버 A, to: ALB, t: 연결 종료, tone: red }
  - { note: 다운로드 중단, at: 내 PC, tone: red }
  - { from: 서버 B, to: ALB, t: 파일 전송 완료, tone: green }
  - { from: ALB, to: 동료 PC, t: 다운로드 완료, tone: green }
foot: ALB가 아직 A의 응답을 기다리는 동안 A가 파일을 다 보내지 못하고 꺼진 경우입니다.
```

여기서는 각자 요청 한 번으로 파일 전체를 내려받습니다. **파일 뒷부분도 A가 보내던 응답의 일부입니다.** 새 요청이 없으니 ALB가 서버를 다시 고를 일도 없습니다. B에 똑같은 파일이 있어도 ALB가 나머지만 B에서 가져와 이어 붙여 주지는 않습니다.

## 200을 받고도 파일이 덜 올 수 있습니다

내 PC는 파일 앞부분을 받을 때 이미 HTTP 상태 코드 `200 OK`를 받았습니다. A와 ALB 사이의 연결이 나중에 끊겨도 그 응답의 상태 코드가 502로 바뀌지는 않습니다.

파일을 끝까지 받았는지는 길이로 확인할 수 있습니다. 응답 헤더의 `Content-Length`는 뒤따라올 본문의 길이를 바이트 단위로 알려 줍니다. 그보다 적게 받은 채 연결이 닫히면 [HTTP/1.1 표준](https://www.rfc-editor.org/rfc/rfc9112.html#section-8)에 따라 불완전한 응답으로 봅니다.

서버를 교체하는 시험 환경에서 확인해 봅니다. 두 서버가 같은 파일을 제공하고 응답에 `Content-Length`를 넣는 환경입니다. 아래 주소는 시험용 ALB를 거쳐 로그인 없이 파일을 바로 받는 주소로 바꿉니다.

`-o /dev/null`은 받은 내용을 저장하지 않고 버립니다. `-w`로 HTTP 상태 코드와 curl의 종료 코드를 나란히 찍습니다. 종료 코드를 출력하는 `%{exitcode}`는 curl 7.75.0부터 쓸 수 있습니다.

내 리눅스 PC에서 시험 배포 직전에 HTTP/1.1로 다운로드를 시작합니다. 아래는 [curl 매뉴얼](https://curl.se/docs/manpage.html#-w)의 형식에 맞춘 예시입니다.

```console
$ curl -q -s --http1.1 -o /dev/null -w 'HTTP %{http_code}  curl %{exitcode}\n' \
    https://example.com/file.zip
HTTP 200  curl 18
```

왼쪽의 `200`만 보면 성공한 듯합니다. 오른쪽의 `18`은 curl이 파일을 일부만 받고 끝났다는 뜻입니다. 연결이 TCP RST로 강제로 끊기면 데이터를 받다가 실패했다는 `56`이 나올 수도 있습니다. 이 출력만으로는 어느 쪽이 먼저 연결을 닫았는지 알 수 없습니다.

## ALB가 기다리는 동안 서버가 먼저 꺼지면

등록 해제를 시작한 뒤 ALB가 기존 요청을 얼마나 더 기다릴지 정할 수 있습니다. 이 시간을 **등록 해제 지연 시간**이라고 합니다. 내 PC에서 Amazon EC2 콘솔을 열고 `Target Groups`에서 파일 서버의 대상 그룹을 고릅니다. `Attributes` 탭에서 `Deregistration delay`를 확인합니다.

서버를 인스턴스 ID나 IP 주소로 등록했다면 기본값은 300초입니다. 대상 그룹 속성 `deregistration_delay.timeout_seconds`의 범위는 0초부터 3,600초까지입니다.

등록 해제를 시작할 때 A가 파일을 다 보내기까지 2분이 더 걸린다고 해 봅니다. 2분은 2 × 60 = 120초입니다. 그런데 배포 도구가 1분만 기다리고 A를 끄면 60초째에 연결이 닫힙니다.

```spans
title: A의 등록 해제를 시작한 시각을 0초로 잡습니다
axis: { from: 0, to: 300, step: 60, unit: 초 }
rows:
  - t: ALB 지연 시간
    bars: [{ from: 0, to: 300, t: 기본값 300초, tone: blue }]
  - t: 남은 전송 시간
    bars: [{ from: 0, to: 120, t: 120초, tone: orange }]
  - t: A가 꺼질 때까지
    bars: [{ from: 0, to: 60, t: 60초, tone: red }]
foot: 등록 해제 전에 이미 전송한 시간은 뺐습니다.
```

ALB가 더 기다릴 수 있는 시간은 300 − 60 = 240초입니다. 그래도 A가 꺼졌으니 남은 데이터를 받을 곳이 없습니다. 이때는 ALB의 지연 시간을 늘려도 소용이 없습니다.

이번에는 A를 켜 둔 채 ALB의 지연 시간만 60초로 줄였다고 해 봅니다. A가 계속 파일을 보내고 있어도 60초째에 ALB가 기다리기로 한 시간이 끝납니다. 이 경우에는 남은 전송 시간 120초에 여유를 더해 지연 시간을 늘립니다.

AWS는 서버가 먼저 연결을 닫거나 지연 시간이 먼저 끝나는 경우를 모두 [502 오류의 원인](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-troubleshooting.html#http-502-issues)으로 꼽습니다. ALB가 아직 사용자에게 응답을 시작하지 않았다면 502를 보낼 수 있습니다. 앞에서처럼 이미 파일을 받기 시작했다면 502만 찾아서는 끊긴 다운로드를 놓칠 수 있습니다.

## 화면에 draining이 남아 있으면 아직 전송 중일까

대상 그룹의 `Targets` 탭에는 전송할 파일이 없어도 `draining`이 표시될 수 있습니다. 이 값은 ALB가 대상의 등록 해제를 시작할 때 표시하는 상태입니다.

예를 들어 내 다운로드가 이미 끝났고 A에 다른 요청도 없다고 해 봅니다. 이때 ALB와 A 사이에 활성 연결도 없다면 ALB는 등록 해제를 즉시 마칩니다. 그래도 화면에는 지연 시간이 끝날 때까지 `draining`이 남습니다. 그 뒤에야 상태가 `unused`로 바뀝니다.

## 같은 파일을 끝까지 받아 봅니다

시험 배포 기록에서 A의 등록 해제를 시작한 시각과 A가 꺼진 시각을 찾습니다. A의 요청 로그에서 그 사이에 파일 전송을 마쳤는지 확인합니다. 그림처럼 A가 먼저 꺼졌다면 [서버 종료 순서](/posts/graceful-shutdown-502/)를 바꿉니다.

다음 시험에서도 ALB의 지연 시간은 300초로 둡니다. 먼저 `Targets` 탭에서 A와 B가 모두 정상인지 확인합니다. 여기서는 두 서버가 요청을 받자마자 파일 이름과 시각을 로그에 남긴다고 가정합니다.

내 리눅스 PC에서 같은 명령으로 다운로드를 시작합니다. 아래는 [curl 매뉴얼](https://curl.se/docs/manpage.html#-w)의 형식에 맞춘 전송 성공 예시입니다.

```console
$ curl -q -s --http1.1 -o /dev/null -w 'HTTP %{http_code}  curl %{exitcode}\n' \
    https://example.com/file.zip
HTTP 200  curl 0
```

위 두 숫자는 전송이 끝나야 나옵니다. 기다리는 동안 두 서버의 로그에서 요청을 찾습니다. B가 받았다면 A를 교체해도 이번 다운로드에는 영향이 없습니다. 그때는 A가 요청을 받을 때까지 다시 시도합니다.

A가 파일을 보내는 동안 시험용 대상 그룹의 `Targets` 탭에서 A만 선택합니다. `Deregister`를 누르고 확인 창에서 한 번 더 눌러 등록 해제를 시작합니다. 이번에는 60초가 지나도 A를 켜 둡니다. [AWS의 종료 절차](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/target-group-register-targets.html)대로 등록 해제가 끝난 것을 확인한 뒤 A를 끕니다.

화면을 새로 고치는 대신 AWS CLI로 기다릴 수도 있습니다. 내 PC에서 `TG_ARN`에 대상 그룹 ARN을, `A_ID`에 A의 인스턴스 ID를 넣고 실행합니다. [AWS CLI 문서](https://docs.aws.amazon.com/cli/latest/reference/elbv2/wait/target-deregistered.html)에 따르면 이 명령은 출력 없이 15초마다 확인합니다. 40번 확인해도 끝나지 않으면 종료 코드 255로 멈춥니다.

```bash
aws elbv2 wait target-deregistered --target-group-arn "$TG_ARN" --targets Id="$A_ID"
```

배포 도구에서는 이 명령이 종료 코드 0으로 끝난 뒤에만 A를 끄게 합니다. 40번은 10분이므로 지연 시간 300초보다 깁니다.

앞에서 계산한 대로 120초가 더 필요했다면 이번에는 A가 꺼지기 전에 전송을 마칩니다. 내 PC에 찍힌 왼쪽 값은 아까와 같은 `200`입니다. 오른쪽은 `18`에서 전송 성공을 뜻하는 `0`으로 바뀌었습니다.
