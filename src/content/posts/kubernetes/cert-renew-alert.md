---
title: "만료 알림 메일이 끊기면 cert-manager 갱신 실패는 누가 알려 줄까"
description: "cert-manager의 갱신이 막혀도 Ready가 True로 남는 이유를 Certificate 상태에서 확인하고, 갱신 시점이 지난 인증서에 Prometheus 알림을 겁니다."
category: kubernetes
level: 2
date: 2026-12-28
checked: 2026-12-28
tldr:
  - "cert-manager는 기본으로 인증서 유효기간의 2/3 지점에 갱신을 시작합니다. 갱신이 막혀도 기존 인증서가 만료되기 전까지 Certificate의 Ready는 True입니다."
  - "certmanager_certificate_renewal_timestamp_seconds가 지금보다 하루 넘게 과거에 머물면 갱신이 막힌 것으로 보고 알림을 겁니다. 값이 0인 인증서는 아직 발급 전이라 뺍니다."
  - "막힌 단계는 Challenge의 reason에 남습니다. 고친 뒤 Renewal Time과 Not After가 새 날짜로 바뀌었는지 확인합니다."
tags: [cert-manager, 인증서 갱신, Let's Encrypt, Prometheus, ACME, HTTP-01]
needs: [cert-lifetime, certificate-chain, blackbox-probe]
next: [kubeadm-certs, alert-routing]
sources:
  - { t: "Let's Encrypt, Ending Support for Expiration Notification Emails", u: "https://letsencrypt.org/2025/01/22/ending-expiration-emails" }
  - { t: "cert-manager 문서, Certificate의 갱신 시점(renewBefore)", u: "https://cert-manager.io/docs/usage/certificate/#reissuance-triggered-by-expiry-renewal" }
  - { t: "cert-manager v1.22.0 소스, Ready를 False로 바꾸는 조건", u: "https://github.com/cert-manager/cert-manager/blob/v1.22.0/internal/controller/certificates/policies/policies.go#L87-L103" }
  - { t: "cert-manager v1.22.0 소스, Certificate 지표", u: "https://github.com/cert-manager/cert-manager/blob/v1.22.0/internal/collectors/certificate_collector.go#L30-L34" }
  - { t: "cert-manager 문서, ACME 문제 해결", u: "https://cert-manager.io/docs/troubleshooting/acme/" }
---

Let's Encrypt는 2025년 6월 4일에 [만료 알림 메일](https://letsencrypt.org/2025/01/22/ending-expiration-emails)을 끝냈습니다. `www.example.com`의 인증서는 쿠버네티스의 cert-manager가 자동으로 갱신합니다. 그런데 오늘 확인해 보니 인증서가 열흘 뒤 만료되고, 갱신은 20일째 멈춰 있습니다. 그동안 경고 메일도, 대시보드의 빨간 표시도 없었습니다. 이 글을 읽으면 갱신이 막힌 인증서를 찾고, 만료 전에 알림을 받을 수 있습니다.

## READY는 True인데 갱신은 멈춰 있습니다

cert-manager에서 인증서 하나는 `Certificate` 자원 하나입니다. 내 PC에서 `shop` 네임스페이스의 `www-tls`를 조회합니다. 출력은 [cert-manager 문제 해결 문서](https://cert-manager.io/docs/troubleshooting/)의 형식을 따른 예시입니다.

```console
$ kubectl get certificate www-tls -n shop
NAME      READY   SECRET    AGE
www-tls   True    www-tls   80d
```

`READY`는 True입니다. 같은 PC에서 상태를 자세히 봅니다. 날짜는 2026년 10월 9일에 발급한 90일짜리 인증서로 계산한 예시입니다.

```console
$ kubectl describe certificate www-tls -n shop
...
Status:
  Conditions:
    ...
    Message:               Certificate is up to date and has not expired
    ...
    Status:                True
    Type:                  Ready
    ...
    Message:               Renewing certificate as renewal was scheduled at ...
    ...
    Status:                True
    Type:                  Issuing
  Not After:               2027-01-07T10:00:00Z
  Not Before:              2026-10-09T10:00:00Z
  Renewal Time:            2026-12-08T10:00:00Z
...
```

`Renewal Time`은 갱신을 시작할 시각입니다. 기본값은 [유효기간의 2/3 지점](https://cert-manager.io/docs/usage/certificate/#reissuance-triggered-by-expiry-renewal)이라 90일 중 60일째인 12월 8일입니다. 그날부터 `Issuing`이 True로 남아 있으니 20일째 새 인증서를 받지 못한 것입니다.

그래도 `Ready`가 True인 이유는 판단 기준에 있습니다. cert-manager v1.22.0은 Secret이 없거나 설정과 다를 때, 그리고 [인증서가 이미 만료됐을 때](https://github.com/cert-manager/cert-manager/blob/v1.22.0/internal/controller/certificates/policies/policies.go#L87-L103) `Ready`를 False로 바꿉니다. 만료가 가까운 것만으로는 바꾸지 않습니다. 기존 인증서는 아직 유효하니 웹사이트도 정상으로 열립니다.

## 갱신은 네 자원을 차례로 거칩니다

ACME는 Let's Encrypt 같은 인증 기관(CA)에 도메인 주인임을 증명하고 인증서를 받는 프로토콜입니다. cert-manager는 갱신할 때 자원 네 개를 차례로 만듭니다.

```flow
title: 갱신 요청이 지나가는 자원
desc: "ACME Issuer를 쓰는 경우입니다. 어느 단계에서 막혀도 Secret의 옛 인증서는 만료 전까지 쓰입니다."
steps:
  - t: Certificate
    d: Renewal Time이 지나면 갱신 시작
    next: 생성
  - t: CertificateRequest
    d: 새 키로 서명을 요청
    next: 생성
  - t: Order
    d: CA에 낸 발급 주문
    next: 생성
  - t: Challenge
    d: 도메인 소유 확인. 여기서 자주 막힘
    tone: red
```

Challenge는 CA가 도메인을 확인하는 단계입니다. HTTP-01 방식에서 CA는 `http://www.example.com/.well-known/acme-challenge/` 아래 주소로 정해진 값을 요청합니다. cert-manager는 CA에 확인을 맡기기 전에 같은 주소를 직접 요청해 봅니다. 이것을 self check라고 합니다.

## 막힌 이유는 Challenge에 남습니다

내 PC에서 `shop`의 Challenge마다 도메인, 상태, 이유를 출력합니다. 이유 문구는 [cert-manager v1.22.0 소스](https://github.com/cert-manager/cert-manager/blob/v1.22.0/pkg/controller/acmechallenges/readiness.go#L56)의 형식을 따른 예시입니다.

```console
$ kubectl get challenges -n shop -o jsonpath=\
'{range .items[*]}{.spec.dnsName} {.status.state}{"\n"}{.status.reason}{"\n"}{end}'
www.example.com pending
Waiting for HTTP-01 challenge propagation: wrong status code '404', expected '200'
```

self check가 404를 받았습니다. 요청이 웹 서버에는 닿았지만 cert-manager가 띄운 응답용 파드에는 가지 않았다는 뜻입니다. 같은 PC에서 `shop`의 Ingress와 클래스를 봅니다. 출력은 kubectl의 `custom-columns` 형식을 따른 예시입니다.

```console
$ kubectl get ingress -n shop \
    -o custom-columns=NAME:.metadata.name,CLASS:.spec.ingressClassName
NAME                        CLASS
www                         public
cm-acme-http-solver-7xk2p   nginx
```

`cm-acme-http-solver-`로 시작하는 것이 cert-manager가 만든 임시 Ingress입니다. 웹사이트는 `public` 클래스로 들어오는데 임시 Ingress는 `nginx` 클래스입니다. 그래서 `/.well-known/acme-challenge/`로 온 요청도 웹 앱이 받아 404를 냈습니다. DNS-01 방식이면 같은 자리에 DNS 서비스의 오류가 나옵니다.

Issuer를 고치기 전에 내 PC에서 지금 설정을 빈 작업 폴더에 남깁니다. 여기서 Issuer는 클러스터 전체에서 쓰는 ClusterIssuer `letsencrypt`입니다.

```bash
work=$(mktemp -d) && cd "$work" &&
  kubectl get clusterissuer letsencrypt -o jsonpath='{.spec}' > spec.json &&
  echo "$work"
```

같은 셸에서 `kubectl edit clusterissuer letsencrypt`로 임시 Ingress의 클래스를 정하는 줄을 고칩니다.

```yaml
spec:
  acme:
    ...
    solvers:
      - http01:
          ingress:
            ingressClassName: public
```

되돌릴 때는 같은 셸에서 저장한 `spec`을 통째로 다시 넣습니다.

```bash
kubectl patch clusterissuer letsencrypt --type json \
  -p "[{\"op\":\"replace\",\"path\":\"/spec\",\"value\":$(cat spec.json)}]"
```

이미 만든 Challenge에는 만들 때의 풀이 설정이 복사되어 있습니다. cert-manager v1.22.0은 Issuer가 바뀌면 그 Issuer를 쓰는 Order를 다시 확인합니다. Order가 아직 `pending`이면 지금 설정으로 [Challenge를 새로 만들고 옛 Challenge를 지웁니다](https://github.com/cert-manager/cert-manager/blob/v1.22.0/pkg/controller/acmeorders/sync.go#L150-L179). 몇 분 뒤 같은 PC에서 `kubectl get challenges -n shop`의 `NAME`이 바뀌었는지 봅니다. Challenge가 `errored`로 끝났다면 [문제 해결 문서](https://cert-manager.io/docs/troubleshooting/acme/)대로 `kubectl delete challenge <이름> -n shop`으로 지웁니다. 그때 Order가 아직 `pending`이면 cert-manager가 Challenge를 새로 만듭니다.

발급이 이미 실패했다면 `Issuing`이 False로 바뀌어 있습니다. cert-manager는 실패한 발급을 [1시간부터 두 배씩, 최대 32시간 간격](https://github.com/cert-manager/cert-manager/blob/v1.22.0/internal/apis/config/controller/v1alpha1/defaults.go#L104-L105)으로 다시 시도합니다. 기다리지 않으려면 [cmctl](https://github.com/cert-manager/cmctl/releases/tag/v2.7.0)을 설치한 내 PC에서 바로 다시 시작합니다. 출력은 cmctl v2.7.0 소스의 문구입니다.

```console
$ cmctl renew www-tls -n shop
Manually triggered issuance of Certificate shop/www-tls
```

몇 분 뒤 같은 PC에서 다시 확인합니다. 12월 28일 11시(UTC)에 발급됐다고 가정한 예시입니다.

```console
$ kubectl describe certificate www-tls -n shop
...
Status:
  Conditions:
    ...
    Message:               Certificate is up to date and has not expired
    ...
    Status:                True
    Type:                  Ready
  Not After:               2027-03-28T11:00:00Z
  Not Before:              2026-12-28T11:00:00Z
  Renewal Time:            2027-02-26T11:00:00Z
...
```

`Not After`가 90일 뒤로, `Renewal Time`이 그 60일째로 바뀌었습니다. 발급이 끝나 `Issuing` 조건도 [사라졌습니다](https://github.com/cert-manager/cert-manager/blob/v1.22.0/pkg/controller/certificates/issuing/issuing_controller.go#L504). 문제가 없으면 같은 셸에서 `cd / && rm -r -- "$work"`로 작업 폴더를 지웁니다.

## 알림은 갱신 시점이 지난 인증서에 겁니다

cert-manager 컨트롤러는 Prometheus 지표를 냅니다. [지표 소스](https://github.com/cert-manager/cert-manager/blob/v1.22.0/internal/collectors/certificate_collector.go#L30-L34)에서 쓸 것은 두 가지입니다. `certmanager_certificate_renewal_timestamp_seconds`는 `Renewal Time`을, `certmanager_certificate_ready_status`는 `Ready` 조건을 `condition` 라벨별로 냅니다. 시각은 1970년 1월 1일부터 센 초(Unix time)입니다.

```spans
title: 90일짜리 인증서에서 알림이 울리는 때
desc: "갱신이 60일째부터 막히고, 아래 규칙의 기다리는 시간이 하루인 경우입니다."
axis: { from: 0, to: 90, step: 15, unit: 일 }
rows:
  - t: 인증서
    bars: [{ from: 0, to: 90, t: 유효기간, tone: green }]
  - t: Ready
    bars: [{ from: 0, to: 90, t: 만료 전까지 True, tone: blue }]
  - t: 갱신 시도
    bars: [{ from: 60, to: 90, t: 막힘, tone: orange }]
  - t: 알림
    bars: [{ from: 61, to: 90, t: 갱신 지연, tone: red }]
```

Prometheus가 cert-manager 컨트롤러의 지표를 이미 수집한다고 가정합니다. Prometheus 서버의 설정 폴더에 아래 규칙을 `cert-rules.yml`로 저장합니다. 같은 이름의 파일이 있으면 다른 이름을 씁니다.

```yaml
groups:
  - name: cert-manager
    rules:
      - alert: CertRenewalOverdue
        expr: |
          certmanager_certificate_renewal_timestamp_seconds > 0
          and certmanager_certificate_renewal_timestamp_seconds < time() - 86400
      - alert: CertNotReady
        expr: certmanager_certificate_ready_status{condition="False"} == 1
        for: 1h
```

`CertRenewalOverdue`는 갱신 시각이 지금보다 하루(86,400초) 넘게 과거인 인증서를 고릅니다. 갱신이 성공하면 `Renewal Time`이 다음 날짜로 바뀌어 알림이 그칩니다. 아직 발급 전이라 `Renewal Time`이 없으면 [지표가 0](https://github.com/cert-manager/cert-manager/blob/v1.22.0/internal/collectors/certificate_collector.go#L177-L182)이라서 `> 0`으로 뺍니다.

만료 30일 전 같은 고정 기준은 쓰지 않습니다. Let's Encrypt는 2027년 2월 10일부터 기본 유효기간을 [64일로 줄입니다](https://letsencrypt.org/2026/10/07/64-day-certs.html). 그러면 2/3 지점의 갱신은 만료 약 21일 전(64 - 64 × 2/3 ≈ 21.3)에 시작합니다. `Renewal Time`을 기준으로 삼으면 유효기간이 바뀌어도 규칙을 고치지 않습니다.

`CertNotReady`는 Secret이 사라졌거나 이미 만료된 경우를 잡습니다. 발급 중에도 잠깐 False일 수 있어 1시간을 기다립니다. Prometheus 서버에서 `promtool check rules`로 파일을 먼저 검사합니다. `rule_files`에 넣고 설정을 다시 읽게 하는 순서와 되돌리는 법은 [blackbox_exporter 글](/posts/blackbox-probe/)과 같습니다.

> [!WARNING]
> 두 규칙은 Secret에 든 인증서만 봅니다. Ingress나 Gateway가 새 Secret을 읽지 않으면 사용자는 여전히 옛 인증서를 받습니다. 바깥에서 실제로 받는 인증서의 만료는 [blackbox_exporter](/posts/blackbox-probe/)의 `probe_ssl_earliest_cert_expiry`로 함께 봅니다. cert-manager가 멈춰 지표가 사라지면 두 규칙은 울리지 않지만 바깥 검사는 그대로 동작합니다.
