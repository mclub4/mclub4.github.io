---
title: "노드 한 대가 꺼졌는데 왜 알림이 101개 왔을까"
description: "Alertmanager의 group_by와 inhibit_rules로 노드 장애 때 파드 알림 100개를 통지 하나로 줄이고, amtool로 바꾼 설정을 확인합니다."
category: observability
level: 2
date: 2026-12-28
checked: 2026-12-28
tldr:
  - "group_by에 '...'를 쓰면 라벨이 하나라도 다른 알림은 모두 따로 통지됩니다. alertname과 node로 묶으면 같은 노드의 파드 알림 100개가 통지 하나에 담깁니다."
  - "inhibit_rules는 노드 알림이 발동해 있는 동안 node 라벨 값이 같은 파드 알림을 막습니다. 파드 알림에 node 라벨이 없으면 막히지 않습니다."
  - "silence는 끝나는 시각이 있는 일시 억제이고, 당번이 받지 않을 때 다음 사람을 부르는 일은 호출 도구가 합니다."
tags: [Alertmanager, group_by, inhibit_rules, amtool, 알림 라우팅, silence]
needs: [alert-design, rule-tests]
next: [incident-roles, burn-rate-alert]
sources:
  - { t: "Alertmanager v0.35.1, 설정 문서(route, inhibit_rule)", u: "https://github.com/prometheus/alertmanager/blob/v0.35.1/docs/configuration.md" }
  - { t: "Alertmanager v0.35.1, 묶음과 억제, silence 개념", u: "https://github.com/prometheus/alertmanager/blob/v0.35.1/docs/alertmanager.md" }
  - { t: "Alertmanager v0.35.1, amtool README", u: "https://github.com/prometheus/alertmanager/blob/v0.35.1/README.md#amtool" }
  - { t: "Alertmanager v0.35.1, API 명세의 알림 묶음 조회", u: "https://github.com/prometheus/alertmanager/blob/v0.35.1/api/v2/openapi.yaml" }
  - { t: "PagerDuty, 에스컬레이션 정책", u: "https://docs.pagerduty.com/incident-management/schedules/escalation-policies" }
---

새벽에 쿠버네티스 노드 `worker-03`이 꺼졌습니다. 그 위에서 돌던 파드 100개마다 ‘파드 준비 안 됨’ 알림이 울립니다. 당직자의 휴대폰에는 통지가 101개 쌓이고, 정작 노드가 꺼졌다는 통지 한 건은 그 사이에 묻힙니다.

이 글을 따라 하면 Alertmanager가 알림을 몇 개의 통지로 묶는지 내 PC에서 확인할 수 있습니다. 노드 알림이 떠 있을 때 파드 알림이 막히는지도 확인합니다. 어떤 알림으로 당직자를 깨울지는 [새벽 3시에 울려도 되는 알림의 조건](/posts/alert-design/)에서 다뤘습니다.

## 라벨이 하나라도 다르면 따로 보냅니다

Prometheus는 규칙이 발동하면 알림을 Alertmanager로 보냅니다. Alertmanager는 받은 알림을 묶어 수신처(receiver)에 통지합니다. 어떤 알림끼리 묶을지는 `route`의 `group_by`에 적은 라벨이 정합니다.

`group_by: ['...']`는 모든 라벨로 묶으라는 뜻입니다. [설정 문서](https://github.com/prometheus/alertmanager/blob/v0.35.1/docs/configuration.md#route)는 이 값이 묶기를 사실상 끈다고 설명합니다. 파드 알림은 `pod` 라벨이 저마다 다르니 100개가 각자 통지됩니다.

## 내 PC에서 같은 장면을 만들어 봅니다

여기서는 2026년 11월에 나온 Alertmanager v0.35.1 컨테이너를 씁니다. Docker와 curl, jq가 있는 내 리눅스 PC의 Bash에서 작업 폴더를 만듭니다. 컨테이너는 `nobody` 계정으로 돌기 때문에 폴더를 읽을 수 있게 엽니다.

```bash
work=$(mktemp -d /tmp/am-lab.XXXXXXXX) && cd "$work" && chmod 755 "$work"
```

이 폴더에 아래 내용을 `old.yml`로 저장합니다. 수신처는 컨테이너 안의 없는 주소라서 통지는 실패 로그만 남기고 휴대폰으로는 가지 않습니다.

```yaml
route:
  receiver: team-tickets
  group_by: ['...']
  group_wait: 30s
  group_interval: 5m
  repeat_interval: 4h
  routes:
    - receiver: oncall-pager
      matchers:
        - severity="page"

receivers:
  - name: team-tickets
    webhook_configs:
      - url: http://127.0.0.1:5001/tickets
  - name: oncall-pager
    webhook_configs:
      - url: http://127.0.0.1:5001/pager
```

같은 폴더에서 이 설정으로 Alertmanager를 띄웁니다. 같은 이름의 컨테이너가 이미 있으면 거기서 멈춥니다. `--cluster.listen-address=`는 [README](https://github.com/prometheus/alertmanager/blob/v0.35.1/README.md#turn-off-high-availability)에 나온 대로 여러 대를 묶는 기능을 끕니다.

```bash
cp old.yml alertmanager.yml &&
! docker container inspect am-lab >/dev/null 2>&1 &&
docker run -d --name am-lab -p 127.0.0.1:9093:9093 -v "$work:/cfg:ro" \
  prom/alertmanager:v0.35.1 --config.file=/cfg/alertmanager.yml \
  --cluster.listen-address=
```

파드 100개 대신 두 개만 넣습니다. 컨테이너 안의 `amtool alert add`로 노드 알림 하나와 파드 알림 두 개를 보냅니다. 끝 시각 없이 넣은 알림은 `resolve_timeout`(기본 5분) 뒤에 해결된 것으로 바뀌니 아래 확인은 그 안에 합니다.

```bash
am() { docker exec am-lab amtool --alertmanager.url=http://127.0.0.1:9093 "$@"; }
am alert add alertname=NodeNotReady node=worker-03 severity=page
for p in web-1 web-2; do
  am alert add alertname=PodNotReady node=worker-03 pod="$p" severity=page
done
```

같은 PC에서 API의 `/api/v2/alerts/groups`로 묶음 목록을 봅니다. 아래 출력은 [API 명세](https://github.com/prometheus/alertmanager/blob/v0.35.1/api/v2/openapi.yaml)의 `alertGroup` 필드로 만든 예시입니다. 칸은 알림 이름, 파드, 수신처, 묶음 안 알림의 상태입니다.

```console
$ curl -s http://127.0.0.1:9093/api/v2/alerts/groups |
  jq -r '.[] | [.labels.alertname, (.labels.pod // "-"), .receiver.name,
    ([.alerts[].status.state] | join(","))] | join("  ")'
NodeNotReady  -  oncall-pager  active
PodNotReady  web-1  oncall-pager  active
PodNotReady  web-2  oncall-pager  active
```

묶음이 세 개라서 통지도 세 번 나갑니다. 파드가 100개면 101번입니다.

## 묶음마다 세 가지 시간을 지킵니다

새 묶음이 생기면 Alertmanager는 `group_wait`만큼 기다렸다가 첫 통지를 보냅니다. 그 사이에 같은 묶음으로 들어온 알림은 첫 통지에 함께 담깁니다.

그 뒤에는 `group_interval`마다 묶음을 다시 봅니다. 새로 발동하거나 해결된 알림이 있으면 통지합니다. 바뀐 것이 없으면 마지막 통지에서 `repeat_interval`이 지났는지 봅니다. 그래서 [설정 문서](https://github.com/prometheus/alertmanager/blob/v0.35.1/docs/configuration.md#route)는 `repeat_interval`을 `group_interval`의 배수로 잡으라고 합니다. 배수가 아니면 다음 배수로 올림한 시각에 다시 보냅니다.

```timeline
title: 한 묶음의 통지 시각
desc: "group_wait 30s, group_interval 5m, repeat_interval 4h일 때입니다."
events:
  - { at: 0초, t: 첫 알림 도착, d: 새 묶음을 만듭니다, tone: orange }
  - { at: 30초, t: 첫 통지, d: 30초 동안 모인 알림을 함께 보냄, tone: blue }
  - { at: 2분, t: 같은 묶음에 새 알림, d: 바로 보내지 않습니다 }
  - { at: 5분 30초, t: 두 번째 통지, d: 30초 + 5분, tone: blue }
  - { at: 10분 30초, t: 보내지 않음, d: 바뀐 것이 없고 4시간이 안 됨 }
  - { at: 4시간 5분 30초 무렵, t: 같은 내용 다시 통지, d: 4시간이 지난 뒤 처음 보는 시각, tone: red }
```

마지막 통지 시각은 보내기를 마친 때로 [기록됩니다](https://github.com/prometheus/alertmanager/blob/v0.35.1/nflog/nflog.go#L464-L466). 그래서 4시간째 확인에서는 4시간이 조금 모자라 5분 뒤 확인 때 다시 보낼 수도 있습니다.

## 노드 알림이 떠 있으면 파드 알림을 막습니다

묶기만 바꿔 `group_by: [alertname, node]`로 하면 파드 알림 100개가 통지 하나로 모입니다. 그래도 노드 알림과 파드 알림 두 통지가 나갑니다. 원인은 노드 하나이니 파드 통지는 막아도 됩니다.

`inhibit_rules`는 `source_matchers`에 맞는 알림이 발동해 있는 동안 `target_matchers`에 맞는 알림의 통지를 막습니다. `equal`에 적은 라벨은 양쪽 값이 같아야 합니다. 같은 폴더에서 `old.yml`을 고쳐 `new.yml`을 만듭니다.

```bash
sed "s/group_by: \['...'\]/group_by: [alertname, node]/" old.yml > new.yml &&
cat >> new.yml <<'EOF'

inhibit_rules:
  - name: node-down-mutes-pods
    source_matchers:
      - alertname="NodeNotReady"
    target_matchers:
      - alertname="PodNotReady"
    equal: [node]
EOF
```

> [!WARNING]
> 파드 알림에 `node` 라벨이 없으면 노드 알림의 `worker-03`과 값이 달라 막히지 않습니다. 반대로 양쪽 모두 `node` 라벨이 없으면 [같은 값으로 봐서](https://github.com/prometheus/alertmanager/blob/v0.35.1/docs/configuration.md#inhibit_rule) 막습니다. 그래서 `node` 라벨이 없는 노드 알림 하나가 그런 파드 알림을 모두 막습니다.

kube-state-metrics의 `kube_pod_status_ready`에는 `node` 라벨이 없습니다. [kube-state-metrics v2.21.0 문서](https://github.com/kubernetes/kube-state-metrics/blob/v2.21.0/docs/metrics/workload/pod-metrics.md)대로 `kube_pod_info`와 이어 붙여 파드 알림에 `node`를 더합니다. 노드 알림은 `node` 라벨이 있는 `kube_node_status_condition`으로 만듭니다. 아래는 Prometheus 규칙 파일의 `rules:` 아래에 넣을 파드 규칙입니다.

```yaml
- alert: PodNotReady
  expr: |
    (kube_pod_status_ready{condition="false"} == 1)
    * on(namespace, pod, uid) group_left(node) kube_pod_info
  for: 5m
  labels:
    severity: page
```

## 다시 읽히기 전에 amtool로 검사합니다

같은 폴더에서 `amtool check-config`로 문법을 검사합니다. 출력은 [amtool 소스](https://github.com/prometheus/alertmanager/blob/v0.35.1/cli/check_config.go)가 찍는 형식을 따랐습니다.

```console
$ docker run --rm -v "$work:/cfg:ro" --entrypoint /bin/amtool \
    prom/alertmanager:v0.35.1 check-config /cfg/new.yml
Checking '/cfg/new.yml'  SUCCESS
Found:
 - global config
 - route
 - 1 inhibit rules
 - 2 receivers
 - 0 templates
```

`config routes test`는 라벨 묶음이 어느 수신처로 가는지 알려 줍니다. `--verify.receivers`와 다르면 `WARNING: Expected receivers did not match resolved receivers.`를 찍고 1로 끝납니다. 억제 규칙은 이 명령으로 시험되지 않습니다.

```console
$ docker run --rm -v "$work:/cfg:ro" --entrypoint /bin/amtool \
    prom/alertmanager:v0.35.1 config routes test --config.file=/cfg/new.yml \
    --verify.receivers=oncall-pager alertname=PodNotReady node=worker-03 severity=page
oncall-pager
```

검사를 통과하면 실행 중인 설정 파일을 바꾸고 `/-/reload`로 다시 읽힙니다. 같은 PC에서 실행하고, 다시 읽기에 성공했는지 지표로 확인합니다.

```console
$ cp new.yml alertmanager.yml &&
  curl -fsS -X POST http://127.0.0.1:9093/-/reload && echo reloaded
reloaded
$ curl -s http://127.0.0.1:9093/metrics |
  grep '^alertmanager_config_last_reload_successful'
alertmanager_config_last_reload_successful 1
```

아까 넣은 알림이 5분 안이라면 같은 PC에서 묶음 목록을 다시 봅니다. 출력은 같은 API 명세로 만든 예시입니다.

```console
$ curl -s http://127.0.0.1:9093/api/v2/alerts/groups |
  jq -r '.[] | [.labels.alertname, (.labels.pod // "-"), .receiver.name,
    ([.alerts[].status.state] | join(","))] | join("  ")'
NodeNotReady  -  oncall-pager  active
PodNotReady  -  oncall-pager  suppressed,suppressed
```

파드 알림 두 개가 한 묶음에 모였고 상태가 `suppressed`입니다. 막힌 알림만 남은 묶음은 통지되지 않습니다.

```bars
title: worker-03이 꺼졌을 때 나가는 통지 수
desc: 파드 100개마다 PodNotReady가 하나씩 발동할 때입니다.
rows:
  - { t: "group_by '...'", v: 101, label: 101번, tone: red }
  - { t: alertname과 node로 묶기, v: 2, label: 2번, tone: orange }
  - { t: 묶기와 억제 규칙, v: 1, label: 1번, tone: green }
```

> [!WARNING]
> 억제는 노드 알림이 Alertmanager에 와 있어야 걸립니다. 설정 문서는 `group_wait`가 억제할 알림이 도착할 시간을 벌어 준다고 설명합니다. 파드 알림이 노드 알림보다 `group_wait` 넘게 먼저 오면 파드 통지가 먼저 나갑니다.

## 점검 때 잠깐 끄는 것은 silence입니다

억제 규칙은 설정 파일에 남아 매번 적용됩니다. silence는 라벨 조건과 끝나는 시각을 정해 그동안만 통지를 막습니다. 예를 들어 `amtool silence add node="worker-03" --duration=2h --comment="점검"`처럼 넣습니다. `--duration`을 빼면 1시간이고, 끝난 silence는 저절로 풀립니다.

## 다음 사람을 부르는 일은 호출 도구가 합니다

Alertmanager는 같은 통지를 `repeat_interval`마다 다시 보낼 뿐, 누가 받았는지는 모릅니다. PagerDuty 같은 호출 도구의 에스컬레이션 정책이 이 일을 합니다. [PagerDuty 문서](https://docs.pagerduty.com/incident-management/schedules/escalation-policies)는 첫 단계의 당번에게 바로 알리고, 정해 둔 시간 안에 아무도 확인하지 않으면 다음 단계로 넘긴다고 설명합니다.

```seq
title: 확인하지 않으면 다음 단계로 넘어갑니다
actors: [Alertmanager, 호출 도구, 1단계 당번, 2단계 당번]
msgs:
  - { from: Alertmanager, to: 호출 도구, t: 통지 1건 }
  - { from: 호출 도구, to: 1단계 당번, t: 호출 }
  - { gap: 정해 둔 시간 안에 확인 없음 }
  - { from: 호출 도구, to: 2단계 당번, t: 호출, tone: orange }
  - { from: 2단계 당번, to: 호출 도구, t: 확인, dash: true, tone: green }
```

## 바꾸기 전 파일로 되돌립니다

새 설정에 문제가 있으면 같은 폴더에서 `cp old.yml alertmanager.yml`로 되돌리고 같은 `curl -fsS -X POST` 명령으로 다시 읽힙니다. 운영에서도 바꾸기 전 파일을 작업 폴더에 남겨 두고 같은 순서로 합니다. 실습이 끝나면 `docker rm -f -v am-lab && cd / && rm -r -- "$work"`로 컨테이너와 작업 폴더를 지웁니다. `-v`는 이미지가 `/alertmanager`에 만든 이름 없는 볼륨도 함께 지웁니다.
