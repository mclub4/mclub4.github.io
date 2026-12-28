---
title: "런북대로 했는데 왜 새벽 장애가 안 끝났을까"
description: "한 줄짜리 런북을 따라 할 수 있는 다섯 칸으로 나누고, 알림에 링크를 달고, 반복되는 조치를 자동화할지 셈해 봅니다."
category: sre
level: 1
date: 2026-12-28
checked: 2026-12-28
tldr:
  - "런북에는 언제 쓰는지, 먼저 확인할 것, 명령과 기대 출력, 끝났다고 보는 기준, 안 될 때 되돌리기와 연락처를 적습니다."
  - "Prometheus 알림 규칙의 annotations에 런북 주소를 넣으면 당직자가 알림에서 바로 런북을 엽니다."
  - "같은 조치가 당직 기록에 자주 나오면 횟수와 한 번에 드는 사람 시간으로 자동화의 본전을 셈하고, 드라이런과 끄는 스위치가 있는 반자동부터 시작합니다."
tags: [런북, toil, 온콜, 알림, Prometheus, 자동화]
needs: [first-15-minutes, ansible-idempotent]
next: [game-day, incident-roles]
sources:
  - { t: "Google SRE 책 5장, Eliminating Toil", u: "https://sre.google/sre-book/eliminating-toil/" }
  - { t: "Google SRE 워크북 6장, Eliminating Toil", u: "https://sre.google/workbook/eliminating-toil/" }
  - { t: "Google SRE 책 1장, 당직 playbook과 MTTR", u: "https://sre.google/sre-book/introduction/" }
  - { t: "Prometheus 3.17 문서, 알림 규칙과 annotations", u: "https://prometheus.io/docs/prometheus/3.17/configuration/alerting_rules/" }
  - { t: "nginx 1.30.9 소스, nginx -t가 찍는 문구", u: "https://github.com/nginx/nginx/blob/release-1.30.9/src/core/nginx.c#L303-L307" }
---

새벽 3시에 `WebDown` 알림이 울립니다. 런북을 열어 보니 “웹 서버 프로그램 Nginx를 재시작한다” 한 줄뿐입니다. 어느 서버에서 어떤 명령을 쳐야 하는지, 재시작한 뒤 무엇을 보면 끝난 건지 적혀 있지 않습니다. 재시작했는데 웹 서버가 뜨지 않자 그다음은 아무도 모릅니다.

이 글을 따라 하면 처음 보는 사람도 따라 할 수 있는 런북을 쓰고, 알림에서 바로 열리게 하고, 자동화할 만한 일인지 셈할 수 있습니다.

## 한 줄짜리 런북에는 판단이 빠져 있습니다

런북(runbook)은 특정 알림이나 작업을 처리하는 순서를 적은 문서입니다. Google SRE 책은 같은 문서를 playbook이라고 부릅니다. 미리 적어 둔 playbook으로 대응하면 그때그때 떠올려 대응할 때보다 복구 시간이 약 세 배 나아졌다고 적었습니다.

“재시작한다”만 적힌 런북은 명령 하나만 알려 주고, 언제 멈추고 무엇을 볼지는 알려 주지 않습니다. 설정 파일에 오류가 있으면 재시작한 Nginx는 다시 뜨지 못합니다. 그 경우를 미리 갈라 두지 않으면 당직자는 서비스를 더 오래 멈추게 됩니다.

```compare
title: 같은 WebDown 알림에 쓴 두 런북
panels:
  - t: 한 줄 런북
    tone: red
    list:
      - Nginx를 재시작한다
    note: 어느 서버인지, 언제 끝난 건지 모릅니다.
  - t: 따라 할 수 있는 런북
    tone: green
    steps:
      - 언제 쓰나 | 알림 이름과 대상 서버
      - 먼저 확인 | 이 런북이 맞는 상황인지
      - 명령과 기대 출력 | 서버마다, 한 줄씩
      - 끝났다는 기준 | 응답 코드와 알림 해제
      - 안 될 때 | 되돌리기와 다음 연락처
```

## 런북을 다섯 칸으로 나눕니다

아래는 같은 장애를 다섯 칸으로 다시 쓴 런북입니다. `nginx -t`의 두 줄은 nginx 1.30.9 소스의 [첫 줄](https://github.com/nginx/nginx/blob/release-1.30.9/src/core/ngx_cycle.c#L290-L293)과 [둘째 줄](https://github.com/nginx/nginx/blob/release-1.30.9/src/core/nginx.c#L303-L307) 문구입니다. 나머지는 [systemctl](https://www.freedesktop.org/software/systemd/man/latest/systemctl.html#is-active%20PATTERN%E2%80%A6) 매뉴얼과 [curl](https://curl.se/docs/manpage.html#-w) 매뉴얼의 `http_code` 설명을 따랐습니다.

```text
# WebDown: 웹 서버가 HTTP에 답하지 않음

1. 언제 쓰나
   알림 WebDown이 울렸을 때. 대상 서버는 알림의 instance 라벨(예: web-01)

2. 먼저 확인할 것
   - 웹 서버 두 대가 모두 답하지 않으면 이 런북이 아님. 바로 5번의 연락처로
   - 최근 30분 안에 배포나 설정 변경이 있었으면 그 변경부터 되돌림

3. 명령과 기대 출력 (대상 서버에 SSH로 접속해서)
   $ sudo nginx -t
   nginx: the configuration file /etc/nginx/nginx.conf syntax is ok
   nginx: configuration file /etc/nginx/nginx.conf test is successful
   위 두 줄이 아니면 재시작하지 말고 5번으로
   $ sudo systemctl restart nginx
   $ systemctl is-active nginx
   active

4. 끝났다고 보는 기준 (같은 서버에서)
   $ curl -sS -o /dev/null -w '%{http_code}\n' --max-time 5 http://localhost/
   200
   그리고 10분 안에 WebDown 알림이 해결(resolved)로 바뀜

5. 안 될 때
   - 설정 오류: 배포 도구로 마지막 설정 변경을 이전 판으로 되돌린 뒤 3번부터 다시
   - 15분이 지나도 4번이 안 되면 웹 담당 2차 당직에게 연락 (연락처: 당직표)
```

런북에 적는 명령은 장애 전에 서버에 깔려 있어야 합니다. 미리 깔아 둘 도구는 [진단 도구 글](/posts/crisis-tools/)에 정리했습니다.

## 알림에서 런북이 바로 열리게 합니다

Prometheus는 지표를 모으고 알림 규칙을 평가하는 감시 도구입니다. 울린 알림을 당직자에게 보내는 일은 Alertmanager가 맡습니다. [Prometheus 알림 규칙 문서](https://prometheus.io/docs/prometheus/3.17/configuration/alerting_rules/)는 annotations를 알림 설명이나 런북 링크처럼 긴 정보를 담는 자리라고 설명합니다. 이름은 자유인데, 흔히 `runbook_url`을 씁니다.

`probe_success`는 blackbox_exporter가 대상에 요청을 보내 본 결과입니다. 성공하면 1, 실패하면 0입니다. 규칙을 고치는 PC의 Bash에서 빈 작업 폴더를 만들고 규칙 파일을 저장합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
cat > web.yml <<'EOF'
groups:
  - name: web
    rules:
      - alert: WebDown
        expr: probe_success{job="web"} == 0
        for: 2m
        labels:
          severity: page
        annotations:
          summary: '{{ $labels.instance }}가 2분 넘게 HTTP에 답하지 않습니다'
          runbook_url: https://wiki.example.com/runbooks/webdown
EOF
```

`for: 2m`은 조건이 2분 동안 이어져야 알린다는 뜻입니다. 같은 폴더에서 문법을 검사합니다. 출력은 [promtool v3.17.0 소스](https://github.com/prometheus/prometheus/blob/v3.17.0/cmd/promtool/main.go#L930-L962)가 찍는 형식입니다.

```console
$ promtool check rules web.yml
Checking web.yml
  SUCCESS: 1 rules found
```

Alertmanager의 알림 메시지 템플릿에서는 `{{ .CommonAnnotations.runbook_url }}`로 이 주소를 꺼내 넣습니다. 여러 서버의 알림이 한 메시지로 묶여도 `runbook_url`은 값이 같아서 남습니다. 검사가 끝난 파일은 평소 쓰는 배포 절차로 Prometheus에 올립니다.

## 처음 보는 동료가 그대로 따라 해 봅니다

런북을 쓴 사람은 빠진 줄을 머릿속으로 채워 읽습니다. 그래서 확인은 이 서비스를 처음 보는 동료에게 맡깁니다. 시험 환경에서 Nginx 설정 파일을 복사해 둔 뒤 일부러 오타를 넣고, 동료가 런북만 보고 끝까지 가는지 봅니다. 출력이 기대 출력과 다르거나 동료가 묻는 곳이 런북에서 고칠 줄입니다. 시험이 끝나면 복사해 둔 파일로 설정을 되돌립니다.

## 같은 조치가 몇 번 나왔는지 셉니다

Google SRE 책은 운영 서비스에 묶인 일 가운데 이런 성질을 가진 것을 toil이라고 부릅니다. 손으로 하고, 되풀이되고, 기계가 대신할 수 있고, 알림에 끌려 그때그때 하고, 하고 나도 서비스가 나아지지 않고, 서비스가 커지는 만큼 늘어나는 일입니다. 스크립트를 손으로 돌리는 시간도 toil에 넣습니다. Google의 SRE 조직은 toil을 SRE 한 사람 시간의 50% 아래로 두는 것을 목표로 삼습니다.

내 PC의 같은 작업 폴더에 지난 분기 당직 기록에서 조치만 뽑은 예시 파일을 만듭니다.

```bash
cat > actions.txt <<'EOF'
nginx 재시작
디스크 정리
nginx 재시작
nginx 재시작
인증서 교체
nginx 재시작
EOF
```

같은 폴더에서 조치마다 횟수를 셉니다. 여섯 줄을 세어 GNU Coreutils `uniq -c`의 출력 형식으로 적은 예시입니다.

```console
$ sort actions.txt | uniq -c | sort -rn
      4 nginx 재시작
      1 인증서 교체
      1 디스크 정리
```

[SRE 워크북](https://sre.google/workbook/eliminating-toil/)은 toil을 분이나 시간으로 재고, 하던 일을 멈추고 넘어오는 데 드는 시간도 넣으라고 합니다. 재시작 한 번에 깨어나서 접속하고 확인하기까지 30분이 든다고 해 봅니다. 분기에 4번이면 120분, 1년이면 8시간입니다. 반자동 스크립트를 만들고 런북을 고치는 데 4시간이 든다면 반년 만에 본전을 찾습니다.

## 반자동부터 시작합니다

워크북은 경우의 수가 많은 복잡한 일이라면 한 번에 완전 자동화를 만들기보다 사람이 일부를 맡는 중간 단계를 거치라고 권합니다. 자동화가 안전하지 않은 상황을 만나면 사람에게 넘기라고도 합니다. 아래 스크립트는 이 권고를 따라 이 글에서 만든 예시입니다. 끄는 스위치 파일은 워크북이 아니라 이 글이 고른 안전장치입니다. 스크립트는 기본으로 할 일을 보여 주기만 하는 드라이런이고, `--apply`를 붙여야 재시작합니다.

```flow
title: restart-web.sh가 멈추는 자리
steps:
  - t: 끄는 스위치
    d: 파일이 있으면 아무것도 안 함
    tone: orange
  - t: nginx -t
    d: 실패하면 재시작하지 않음
    tone: red
  - t: 드라이런
    d: --apply가 없으면 보여 주고 끝
    tone: blue
  - t: 재시작과 확인
    d: active와 200을 찍음
    tone: green
```

시험용 웹 서버에 SSH로 접속해 빈 작업 폴더를 만들고 스크립트를 저장합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
cat > restart-web.sh <<'EOF'
#!/bin/bash
set -u
if [ -e /etc/restart-web.disabled ]; then
  echo "꺼 둠: /etc/restart-web.disabled가 있습니다"; exit 1
fi
if ! sudo nginx -t; then
  echo "설정 오류: 재시작하지 않습니다. 런북 5번으로 갑니다"; exit 1
fi
if [ "${1:-}" != "--apply" ]; then
  echo "드라이런: sudo systemctl restart nginx를 실행할 예정입니다"; exit 0
fi
sudo systemctl restart nginx
systemctl is-active nginx
curl -sS -o /dev/null -w '%{http_code}\n' --max-time 5 http://localhost/
EOF
```

같은 폴더에서 먼저 드라이런으로 돌리고, 출력을 사람이 읽은 뒤 `--apply`로 다시 돌립니다. 출력은 nginx 소스와 systemctl, curl 매뉴얼, 스크립트의 `echo` 문을 따른 예시입니다.

```console
$ bash restart-web.sh
nginx: the configuration file /etc/nginx/nginx.conf syntax is ok
nginx: configuration file /etc/nginx/nginx.conf test is successful
드라이런: sudo systemctl restart nginx를 실행할 예정입니다
$ bash restart-web.sh --apply
nginx: the configuration file /etc/nginx/nginx.conf syntax is ok
nginx: configuration file /etc/nginx/nginx.conf test is successful
active
200
```

나중에 알림이 이 스크립트를 자동으로 부르게 하더라도 끄는 스위치는 남겨 둡니다. 자동 재시작이 장애를 키우면 같은 서버에서 `sudo touch /etc/restart-web.disabled`로 끄고, `sudo rm /etc/restart-web.disabled`로 다시 켭니다. 자동으로 부르는 작업은 여러 번 돌아도 결과가 같아야 합니다. 이 조건은 [멱등성 글](/posts/ansible-idempotent/)에서 다뤘습니다.

> [!WARNING]
> 재시작으로 끝나는 장애가 분기마다 되풀이된다면 재시작 자동화보다 원인을 고치는 일이 먼저입니다. 런북 맨 아래에 이 조치가 몇 번째인지 적어 두면 고칠 때를 놓치지 않습니다.

실습이 끝나면 두 작업 폴더에서 각각 `cd / && rm -r -- "$work"`로 폴더를 지웁니다.
