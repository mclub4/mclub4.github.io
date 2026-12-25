---
title: "모든 서버가 비정상인데 로드밸런서는 왜 계속 보낼까"
description: "상태 검사에 DB 조회를 넣으면 DB 하나의 장애가 모든 서버의 비정상이 됩니다. 이때 ALB와 Envoy가 요청을 어디로 보내는지 확인합니다."
category: sre
level: 2
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "ALB와 NLB는 대상 전부가 상태 검사에 실패하면 상태와 관계없이 전부에게 요청을 보냅니다(fail open). Route 53도 레코드가 다 비정상이면 다 정상으로 봅니다."
  - "ALB 기본 설정에서는 정상 대상이 한 대라도 있으면 그 대상만 요청을 받습니다. 정상 비율 기준을 정해 두면 그보다 적을 때 비정상 대상까지 나눠 받습니다."
  - "로드밸런서의 검사에는 서버 자신만 확인하는 주소를 쓰고, DB 같은 공유 의존성은 따로 모니터링합니다."
tags: [상태 검사, fail open, ALB, Envoy, outlier detection, panic threshold]
needs: [probes, blackbox-probe, l4-l7]
next: [retry-storm, capacity-loss]
sources:
  - { t: "Amazon Builders' Library, Implementing health checks", u: "https://builder.aws.com/content/3Ev53O39izHCtWLzp4XU6t8PC1O/implementing-health-checks" }
  - { t: "AWS, ALB 대상 그룹의 상태 검사 설정과 fail open", u: "https://docs.aws.amazon.com/elasticloadbalancing/latest/application/target-group-health-checks.html" }
  - { t: "AWS, ALB 대상 그룹 속성과 정상 대상 기준", u: "https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-target-groups.html#target-group-health" }
  - { t: "Envoy 1.40.2, outlier detection 설정과 기본값", u: "https://www.envoyproxy.io/docs/envoy/v1.40.2/api-v3/config/cluster/v3/outlier_detection.proto" }
  - { t: "Envoy 1.40.2, panic threshold", u: "https://www.envoyproxy.io/docs/envoy/v1.40.2/intro/arch_overview/upstream/load_balancing/panic_threshold" }
---

주문 API 서버 네 대가 AWS의 Application Load Balancer(ALB) 뒤에 있습니다. 상태 검사 주소 `/health`는 DB에 짧은 조회를 한 번 보내고, 성공하면 200을 돌려줍니다. DB가 1분 넘게 멈추자 네 대가 한꺼번에 비정상으로 바뀌었습니다. 그런데 그동안에도 요청은 네 대에 고르게 들어갔고, DB를 쓰지 않는 상품 목록 요청은 성공했습니다.

## 대상 네 대가 모두 unhealthy입니다

[로드밸런서](/posts/l4-l7/)가 요청을 보낼 서버를 모아 둔 목록이 대상 그룹이고, 여기에는 서버 IP를 등록했습니다.

AWS CLI v2와 대상 그룹 읽기 권한이 있는 내 PC에서 조회합니다. 첫 줄은 대상 그룹 `orders-api`의 ARN(AWS 자원의 고유한 이름)을 변수 `tg`에 넣습니다. 아래 출력은 [AWS CLI 문서](https://docs.aws.amazon.com/cli/latest/reference/elbv2/describe-target-health.html)의 응답 형식과 ALB 문서의 이유 코드를 따라 만든 예시입니다.

```console
$ tg=$(aws elbv2 describe-target-groups --names orders-api \
    --query 'TargetGroups[0].TargetGroupArn' --output text)
$ aws elbv2 describe-target-health --target-group-arn "$tg" \
    --query 'TargetHealthDescriptions[].[Target.Id,TargetHealth.State,TargetHealth.Reason]' \
    --output text
192.0.2.11	unhealthy	Target.Timeout
192.0.2.12	unhealthy	Target.Timeout
192.0.2.13	unhealthy	Target.ResponseCodeMismatch
192.0.2.14	unhealthy	Target.Timeout
```

세 번째 열이 비정상으로 본 이유입니다. `Target.Timeout`은 제한 시간(ip 대상 기본 5초) 안에 답이 오지 않았다는 뜻입니다. `Target.ResponseCodeMismatch`는 성공 코드(기본 200)가 아닌 코드, 여기서는 DB 조회에 실패한 500이 왔다는 뜻입니다.

ALB는 기본 30초마다 대상을 검사합니다. 두 번 연달아 실패하면 unhealthy, 다섯 번 연달아 성공해야 healthy로 돌아옵니다. DB가 1분 넘게 멈추면 그 사이에 검사가 두 번 들어갑니다.

## 전부 비정상이면 전부에게 보냅니다

[ALB 문서](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/target-group-health-checks.html)는 대상 그룹에 비정상 대상만 남으면 상태와 관계없이 그 대상 모두에게 요청을 보낸다고 적습니다. 활성화된 모든 가용 영역에서 모든 대상이 동시에 검사에 실패했을 때입니다. 이 동작을 fail open이라고 합니다. NLB도 같고, Route 53은 레코드가 모두 비정상이면 [모두 정상으로 보고](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/health-checks-how-route-53-chooses-records.html) 라우팅 정책대로 고릅니다.

[Builders' Library 글](https://builder.aws.com/content/3Ev53O39izHCtWLzp4XU6t8PC1O/implementing-health-checks)이 그 이유를 설명합니다. 서버 한 대가 고장 나면 그 서버만 빼면 됩니다. 모든 서버가 동시에 실패하면 공유 의존성 장애나 넓은 네트워크 문제처럼 함께 걸린 원인이 있습니다. 이때 서버를 전부 빼면 DB 없이 처리할 수 있던 요청까지 실패합니다.

이 장면에서는 검사 안의 DB 조회 때문에 DB 하나의 장애가 모든 서버의 장애로 보였습니다.

쿠버네티스 Service는 기본 설정에서 이렇게 하지 않고, 모든 파드가 준비되지 않으면 [새 연결을 받을 파드가 남지 않습니다](/posts/probes/).

## 정상인 한 대가 모든 요청을 받습니다

DB가 돌아와도 네 대가 동시에 healthy가 되지는 않습니다. 대상마다 검사 시각이 조금씩 다르면 다섯 번째 성공을 먼저 채운 한 대가 생기고, 그 순간 비정상 대상만 남은 상태가 끝납니다. 기본 설정의 ALB는 healthy인 그 한 대에만 요청을 보냅니다.

네 대 몫을 혼자 받은 서버가 감당하지 못하면 검사에도 늦게 답해 다시 빠질 수 있습니다. Builders' Library 글도 과부하 때 서버를 빼면 남은 서버가 더 쉽게 과부하에 빠진다고 경고합니다.

ALB에서는 대상 그룹 속성 `target_group_health.unhealthy_state_routing.minimum_healthy_targets.percentage`로 이 기준을 바꿉니다. 정상 대상의 비율이 이 값보다 작으면 비정상 대상까지 모두에게 보냅니다. 기본값은 `off`이고, 같은 이름의 `count` 속성은 기본 1입니다. 그래서 기본 설정에서는 정상 대상이 0대일 때만 fail open이 됩니다.

```compare
title: 대상 네 대 중 정상 대상이 줄어들 때
desc: 영역 간 부하 분산을 켠 ALB 대상 그룹의 예입니다.
panels:
  - t: 기본값(최소 1대)
    tone: red
    steps:
      - 정상 2대 | 두 대가 절반씩 받습니다
      - 정상 1대 | 한 대가 모든 요청을 받습니다
      - 정상 0대 | 네 대 모두에 나눠 보냅니다
  - t: 비율 50%로 설정
    tone: green
    steps:
      - 정상 2대 | 50%는 기준 미만이 아니라 두 대가 받습니다
      - 정상 1대 | 25%라서 네 대 모두에 나눠 보냅니다
      - 정상 0대 | 네 대 모두에 나눠 보냅니다
foot: 영역 간 부하 분산이 꺼져 있으면 비율을 가용 영역마다 따로 계산합니다.
```

AWS 문서는 DNS failover 기준이 이 기준 이상이어야 한다고 적고, 두 비율을 함께 50으로 바꾸는 예를 듭니다. DNS failover는 정상 대상이 모자란 영역의 ALB 노드 주소를 DNS에서 빼는 동작입니다. 아래도 그 예를 따릅니다.

수정 권한이 있는 내 PC에서 지금 값을 저장한 뒤 바꿉니다. 저장한 값은 AWS 문서의 기본값을 따른 예시입니다.

```console
$ work=$(mktemp -d) && cd "$work" &&
  aws elbv2 describe-target-group-attributes --target-group-arn "$tg" \
    --query "Attributes[?starts_with(Key,'target_group_health.')]" \
    --output text > before.txt && cat before.txt
target_group_health.dns_failover.minimum_healthy_targets.count	1
target_group_health.dns_failover.minimum_healthy_targets.percentage	off
target_group_health.unhealthy_state_routing.minimum_healthy_targets.count	1
target_group_health.unhealthy_state_routing.minimum_healthy_targets.percentage	off
$ dns=target_group_health.dns_failover.minimum_healthy_targets.percentage
$ key=target_group_health.unhealthy_state_routing.minimum_healthy_targets.percentage
$ aws elbv2 modify-target-group-attributes --target-group-arn "$tg" \
    --attributes "Key=$dns,Value=50" "Key=$key,Value=50" \
    --query "Attributes[?Key=='$key'].Value" --output text
50
```

마지막 줄의 `50`이 바뀐 값입니다. 되돌릴 때는 같은 셸에서 두 `Value=50`을 `Value=off`로 바꿔 같은 명령을 실행합니다.

## 로드밸런서에는 서버 자신만 보는 검사를 줍니다

Builders' Library 글은 검사를 세 가지로 나눕니다. liveness 검사는 프로세스가 떠 있고 연결을 받는지, local 검사는 그 서버가 일을 처리할 수 있을지 서버 안에서 봅니다. dependency 검사는 DB 같은 이웃 시스템과 주고받을 수 있는지 봅니다.

글은 로드밸런서에 liveness와 local 검사만 맡기고, dependency 검사와 이상 탐지는 다른 모니터링 시스템에 맡기라고 권합니다. 그래서 앱에 `/health/local`을 새로 만듭니다. 이 주소는 DB를 조회하지 않고, 요청을 처리하는 스레드가 답할 수 있으면 200을 돌려줍니다. 기존 `/health`는 지우지 않고 [바깥에서 검사하는 모니터링](/posts/blackbox-probe/)에 넘깁니다.

옛 주소를 남겨 두면 대상 그룹 설정만 되돌려도 원래대로 돌아갑니다. 먼저 대상과 같은 VPC에 있는 관리 서버에서 서버마다 새 주소를 확인합니다. 아래는 한 대의 예이고, 네 대 모두 200이 나와야 다음으로 넘어갑니다.

```console
$ curl -s -o /dev/null -w '%{http_code}\n' http://192.0.2.11:8080/health/local
200
```

내 PC의 같은 작업 폴더에서 지금 검사 경로를 저장하고 새 경로로 바꿉니다. 출력은 CLI 문서의 응답 형식을 따른 예시입니다.

```console
$ aws elbv2 describe-target-groups --target-group-arns "$tg" \
    --query 'TargetGroups[0].HealthCheckPath' --output text | tee before-path.txt
/health
$ aws elbv2 modify-target-group --target-group-arn "$tg" \
    --health-check-path /health/local \
    --query 'TargetGroups[0].HealthCheckPath' --output text
/health/local
```

새 경로가 틀렸다면 검사 두 번, 곧 1분 안팎에 unhealthy로 바뀌니 1분 넘게 기다린 뒤 처음 명령을 다시 실행합니다. 문서의 healthy 예시 출력을 따랐습니다.

```console
$ aws elbv2 describe-target-health --target-group-arn "$tg" \
    --query 'TargetHealthDescriptions[].[Target.Id,TargetHealth.State]' --output text
192.0.2.11	healthy
192.0.2.12	healthy
192.0.2.13	healthy
192.0.2.14	healthy
```

되돌릴 때는 같은 폴더에서 저장해 둔 경로로 다시 바꿉니다. 출력은 위와 같은 형식의 예시입니다.

```console
$ aws elbv2 modify-target-group --target-group-arn "$tg" \
    --health-check-path "$(cat before-path.txt)" \
    --query 'TargetGroups[0].HealthCheckPath' --output text
/health
```

확인이 끝나면 `cd / && rm -r -- "$work"`로 작업 폴더를 지웁니다.

## Envoy는 동시에 빼 둘 서버의 비율을 정합니다

Envoy 1.40.2에서 이 문제와 관계있는 장치는 두 가지입니다. outlier detection은 실제 요청의 응답을 보고 이상한 서버를 뺍니다. 이 기능을 켜고 기본값을 쓰면 5xx가 5번 연달아 나온 서버를 처음에 30초 동안 뺍니다.

이때 `max_ejection_percent`(기본 10%)가 outlier detection으로 동시에 빠져 있을 수 있는 서버의 비율을 정합니다. [Envoy 소스](https://github.com/envoyproxy/envoy/blob/v1.40.2/source/common/upstream/outlier_detection_impl.cc#L542-L551)는 이미 빠진 서버에 이번 서버를 더한 비율이 이 값 이하일 때만 뺍니다. 그래서 서버가 9대 이하이면 기본값으로는 한 대도 빠지지 않습니다. `always_eject_one_host`를 켜면 한 대는 뺄 수 있습니다.

```bars
title: 기본값 10%일 때 동시에 빼 둘 수 있는 서버 수
rows:
  - { t: 5대, v: 0, label: 0대, tone: red }
  - { t: 9대, v: 0, label: "0대(1 ÷ 9 = 11%)", tone: red }
  - { t: 10대, v: 1, label: 1대 }
  - { t: 20대, v: 2, label: 2대 }
  - { t: 50대, v: 5, label: 5대, tone: green }
```

다른 하나는 [panic threshold](https://www.envoyproxy.io/docs/envoy/v1.40.2/intro/arch_overview/upstream/load_balancing/panic_threshold)(기본 50%)입니다. 정상(healthy 또는 degraded) 서버의 비율이 이 값보다 작아지면 Envoy는 상태를 무시하고 모든 서버에 나눠 보냅니다. `fail_traffic_on_panic`을 켜면 반대로 어느 서버에도 보내지 않습니다. 아래는 클러스터 설정에서 두 값을 기본값 그대로 적은 예입니다.

```yaml
outlier_detection:
  consecutive_5xx: 5
  interval: 10s
  base_ejection_time: 30s
  max_ejection_percent: 10
common_lb_config:
  healthy_panic_threshold:
    value: 50
```

Envoy가 도는 서버에서 관리 화면(admin)의 `/clusters`로 서버마다 상태를 봅니다. 관리 화면은 외부에 열지 않고 `127.0.0.1`에서만 받게 둡니다. 아래는 [Envoy 소스](https://github.com/envoyproxy/envoy/blob/v1.40.2/source/server/admin/clusters_handler.cc#L293-L294)의 출력 형식을 따른 예시입니다.

```console
$ curl -s http://127.0.0.1:9901/clusters | grep health_flags
orders::192.0.2.11:8080::health_flags::healthy
orders::192.0.2.12:8080::health_flags::/failed_outlier_check
```

`/failed_outlier_check`가 outlier detection으로 빠진 서버입니다. 같은 서버에서 `curl -s http://127.0.0.1:9901/stats | grep -E 'ejections_overflow|lb_healthy_panic'`도 봅니다. 앞의 값은 비율 상한 때문에 빼지 못한 횟수, 뒤의 값은 panic 상태에서 나눠 보낸 요청 수입니다.
