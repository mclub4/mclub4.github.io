---
title: "서버 지표는 정상인데 사용자는 왜 접속하지 못할까"
description: "서버까지 오지 못한 요청은 서버 지표에 남지 않습니다. blackbox_exporter로 사용자처럼 바깥에서 검사하고 알림을 겁니다."
category: observability
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "서버 안에서 잰 지표는 서버에 도착한 요청만 셉니다. DNS, 방화벽, 인증서, 부하 분산기에서 막힌 요청은 바깥에서 직접 요청해 봐야 보입니다."
  - "blackbox_exporter는 Prometheus가 `/probe`를 부를 때마다 대상을 한 번 검사하고 `probe_success`, `probe_http_status_code` 같은 결과를 돌려줍니다."
  - "연결에 실패하면 인증서 만료 지표가 아예 나오지 않으므로, 만료 알림과 검사 실패 알림을 함께 둡니다."
tags: [blackbox_exporter, 블랙박스 모니터링, Prometheus, probe_success, 인증서 만료]
needs: [sli-where, pull-vs-push]
next: [alert-design, burn-rate-alert]
sources:
  - { t: "blackbox_exporter v0.30.0 README, Prometheus 설정 예와 시간 제한", u: "https://github.com/prometheus/blackbox_exporter/blob/v0.30.0/README.md" }
  - { t: "blackbox_exporter v0.30.0, 모듈 설정 항목", u: "https://github.com/prometheus/blackbox_exporter/blob/v0.30.0/CONFIGURATION.md" }
  - { t: "blackbox_exporter v0.30.0, HTTP 검사 코드", u: "https://github.com/prometheus/blackbox_exporter/blob/v0.30.0/prober/http.go" }
  - { t: "Prometheus 3.17, relabel과 __param_ 라벨", u: "https://prometheus.io/docs/prometheus/3.17/configuration/configuration/#relabel_config" }
  - { t: "Google SRE Book 6장, 블랙박스와 화이트박스 모니터링", u: "https://sre.google/sre-book/monitoring-distributed-systems/" }
---

웹 서버의 CPU, 요청 수, 오류율 그래프가 모두 평소와 같습니다. 그런데 고객센터에는 사이트가 열리지 않는다는 문의가 몰립니다. 서버 로그를 열어 봐도 그 고객들의 요청은 한 줄도 없습니다.

## 서버에 오지 못한 요청은 서버 지표에 없습니다

서버 안에서 내보내는 지표로 상태를 보는 방식을 화이트박스 모니터링이라고 합니다. [Google SRE Book](https://sre.google/sre-book/monitoring-distributed-systems/)은 바깥에서 사용자처럼 동작을 시험하는 방식을 블랙박스 모니터링이라고 부릅니다.

사용자의 요청은 앱 서버에 닿기 전에 여러 곳을 지납니다. 그중 한 곳에서 막히면 앱 서버는 요청이 있었다는 사실조차 모릅니다.

```flow
title: 앱 서버 지표가 보는 곳은 마지막 칸뿐입니다
steps:
  - DNS 조회 | 레코드가 틀리면 주소를 못 찾습니다
  - TCP 연결 | 방화벽이 막으면 연결이 안 됩니다
  - TLS 연결 | 인증서가 만료되면 브라우저가 접속을 막습니다
  - 부하 분산기 | 뒤 서버에 못 닿으면 오류를 줍니다
  - t: 앱 서버
    d: 여기 온 요청만 지표에 남습니다
    tone: blue
```

## 바깥에서 한 번 요청해 봅니다

Prometheus의 [blackbox_exporter](https://github.com/prometheus/blackbox_exporter/blob/v0.30.0/README.md)는 HTTP, TCP, DNS, ICMP 같은 방식으로 대상을 직접 검사합니다. 어떤 방식으로 무엇을 확인할지 묶어 둔 설정을 모듈이라고 합니다.

내 리눅스 PC에서 검사해 봅니다. 대상은 유효기간이 10일인 자체 서명 인증서로 띄운 HTTPS 서버입니다. 아래 압축 파일은 x86-64(amd64)용이고, curl과 OpenSSL 3.0 이상이 필요합니다. 새 Bash에서 빈 작업 폴더를 만들고 이후 명령도 이 셸에서 실행합니다. 18443번과 9115번 포트가 비어 있어야 합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
v=0.30.0 &&
f=blackbox_exporter-$v.linux-amd64.tar.gz &&
curl -fsSLO "https://github.com/prometheus/blackbox_exporter/releases/download/v$v/$f" &&
echo "91a606bba48670aa51ec451180758c9ceaf64beacfc4fc7b717b74a25338845c  $f" |
  sha256sum -c &&
tar -xzf "$f" --strip-components=1 &&
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -noenc \
  -keyout key.pem -out cert.pem -days 10 -subj /CN=web-01 \
  -addext subjectAltName=IP:127.0.0.1 &&
cat > probe.yml <<EOF
modules:
  https_local:
    prober: http
    http:
      tls_config:
        ca_file: $work/cert.pem
EOF
```

`https_local` 모듈은 방금 만든 인증서를 CA로 믿고 HTTP로 요청합니다. 대상이 IP 주소라서 인증서의 IP SAN(subjectAltName의 IP 항목)에 `127.0.0.1`을 넣었습니다. 응답 코드를 정하지 않았으니 2xx면 성공입니다.

같은 셸에서 HTTPS 서버와 blackbox_exporter를 띄웁니다. `openssl s_server -www`는 `GET /` 요청에 [`HTTP/1.0 200 ok`로 답합니다](https://github.com/openssl/openssl/blob/openssl-3.6.5/apps/s_server.c). 두 프로그램이 뜰 때까지 1초 기다린 뒤 `/probe`에 모듈과 대상을 넘겨 한 번 검사합니다. 백그라운드 작업마다 Bash가 찍는 작업 번호 줄은 아래 출력에서 뺐습니다.

```console
$ openssl s_server -accept 127.0.0.1:18443 -cert cert.pem -key key.pem -www -quiet &
$ srv=$!
$ ./blackbox_exporter --config.file=probe.yml \
  --web.listen-address=127.0.0.1:9115 2> exporter.log &
$ bbe=$!
$ sleep 1
$ probe() { curl -fsS --retry 5 --retry-connrefused \
  "http://127.0.0.1:9115/probe?module=https_local&target=$1"; }
$ probe https://127.0.0.1:18443/ |
  grep -E '^probe_(success|http_status_code|ssl_earliest_cert_expiry) '
probe_http_status_code 200
probe_ssl_earliest_cert_expiry ...
probe_success 1
```

출력은 [HTTP 검사 코드](https://github.com/prometheus/blackbox_exporter/blob/v0.30.0/prober/http.go)와 Prometheus 텍스트 형식을 따른 예시입니다. 만료 시각은 실행할 때마다 달라 `...`로 줄였습니다. `probe_success` 1은 검사 성공, `probe_http_status_code`는 받은 응답 코드입니다.

`probe_ssl_earliest_cert_expiry`는 서버가 보낸 인증서 중 가장 먼저 끝나는 만료 시각입니다. 1970년 1월 1일부터 센 초(Unix time)라서 지금 시각을 빼면 남은 기간이 나옵니다. 같은 셸에서 남은 날수를 계산합니다.

```console
$ probe https://127.0.0.1:18443/ |
  awk -v now="$(date +%s)" '/^probe_ssl_earliest_cert_expiry /{printf "%d\n", ($2-now)/86400}'
9
```

만든 지 몇 초가 지나 9.99…일이 남았고, `%d`가 소수점 아래를 버렸습니다.

## 서버를 끄면 지표 하나가 사라집니다

같은 셸에서 HTTPS 서버를 멈추고 다시 검사합니다. 방화벽이 연결을 거부할 때처럼 TCP 연결부터 실패합니다.

```console
$ kill "$srv"
$ probe https://127.0.0.1:18443/ |
  grep -E '^probe_(success|http_status_code|ssl_earliest_cert_expiry) '
probe_http_status_code 0
probe_success 0
```

응답을 받지 못해 [코드](https://github.com/prometheus/blackbox_exporter/blob/v0.30.0/prober/http.go#L599-L603)가 응답 코드를 0으로 둡니다. TLS 연결이 없었으니 **인증서 만료 지표는 나오지 않습니다.** 인증서가 이미 만료됐을 때도 검증에 실패해 응답을 받지 못하므로 결과가 같습니다. 실패 이유는 `/probe` 주소에 `debug=true`를 붙이면 검사 로그로 볼 수 있습니다.

## Prometheus가 `/probe`를 부르게 합니다

Prometheus가 `/probe`를 [한 번 가져갈 때마다](/posts/pull-vs-push/) 한 번 검사합니다. 그래서 수집 간격이 곧 검사 간격입니다.

```seq
title: 대상 하나를 검사하는 한 번의 수집
actors: [Prometheus, blackbox_exporter, 대상]
msgs:
  - { from: Prometheus, to: blackbox_exporter, t: "GET /probe?target=…" }
  - { from: blackbox_exporter, to: 대상, t: DNS·연결·HTTP 요청 }
  - { from: 대상, to: blackbox_exporter, t: 응답 또는 실패, dash: true }
  - { from: blackbox_exporter, to: Prometheus, t: "probe_success 등", tone: green }
  - { note: "instance 라벨은 대상 주소", at: Prometheus }
```

Prometheus 서버의 Bash에서 `prometheus.yml`이 있는 폴더로 이동합니다. 지금 설정을 새 임시 폴더에 복사해 둡니다.

```bash
backup=$(mktemp -d) && cp -p prometheus.yml "$backup/"
```

`prometheus.yml`의 `scrape_configs` 아래에 job 하나를 더하고, `rule_files` 목록에 알림 규칙 파일을 넣습니다. 두 키가 이미 있으면 그 목록에 더합니다. job은 README의 예에서 대상만 바꿨습니다. exporter는 같은 서버의 9115번에서 압축 파일에 든 `blackbox.yml`로 돈다고 가정합니다. 그 안의 `http_2xx` 모듈은 2xx 응답을 확인합니다.

```yaml
rule_files: [probe-rules.yml]
scrape_configs:
  - job_name: blackbox
    metrics_path: /probe
    params:
      module: [http_2xx]
    static_configs:
      - targets: [https://www.example.com/]
    relabel_configs:
      - source_labels: [__address__]
        target_label: __param_target
      - source_labels: [__param_target]
        target_label: instance
      - target_label: __address__
        replacement: 127.0.0.1:9115
```

`static_configs`에 적은 값은 처음에 `__address__`에 들어갑니다. 첫 규칙은 이 값을 `__param_target`으로 옮깁니다. [`__param_<이름>` 라벨](https://prometheus.io/docs/prometheus/3.17/configuration/configuration/#relabel_config)은 수집할 때 URL 매개변수가 됩니다. 둘째 규칙은 그래프에서 구별할 수 있게 대상 주소를 `instance`에 남깁니다. 마지막 규칙이 실제로 접속할 곳을 exporter로 바꿉니다.

검사 시간 제한은 Prometheus가 헤더로 보내는 수집 시간 제한(기본 10초)에서 [0.5초를 뺀](https://github.com/prometheus/blackbox_exporter/blob/v0.30.0/prober/handler.go#L290-L310) 값이라서, 기본값 그대로면 9.5초입니다.

## 알림은 실패와 만료를 따로 겁니다

같은 폴더에 알림 규칙을 `probe-rules.yml`로 둡니다. 같은 이름의 파일이 있으면 다른 이름을 씁니다. 14일은 예시입니다. 인증서 갱신이 실패했을 때 손볼 시간이 남도록 정합니다.

```yaml
groups:
  - name: blackbox
    rules:
      - alert: ProbeFailing
        expr: probe_success == 0
        for: 3m
      - alert: CertExpiresSoon
        expr: probe_ssl_earliest_cert_expiry - time() < 14 * 86400
        for: 1h
```

`ProbeFailing`은 한 번의 실패로 깨우지 않도록 실패가 3분 넘게 이어질 때만 울립니다. `CertExpiresSoon`은 남은 시간이 14 × 86,400 = 1,209,600초보다 적으면 울립니다. 인증서가 만료돼 연결이 실패하면 비교할 값이 없어 `ProbeFailing`이 대신 울립니다.

Prometheus 서버의 같은 셸에서 Prometheus 3.17에 든 `promtool`로 두 파일을 검사합니다. 출력은 [promtool 소스](https://github.com/prometheus/prometheus/blob/v3.17.0/cmd/promtool/main.go)의 문구를 따른 예시입니다.

```console
$ promtool check config prometheus.yml
Checking prometheus.yml
  SUCCESS: 1 rule files found
 SUCCESS: prometheus.yml is valid prometheus config file syntax

Checking probe-rules.yml
  SUCCESS: 2 rules found
```

검사가 통과하면 같은 셸에서 Prometheus 프로세스에 SIGHUP을 보내 설정을 다시 읽게 합니다. 새 설정이 틀리면 Prometheus는 [적용하지 않습니다](https://prometheus.io/docs/prometheus/3.17/configuration/configuration/).

```bash
sudo kill -HUP "$(pidof prometheus)"
```

다음 수집이 끝난 뒤 Prometheus 조회 화면(`/query`)에서 `probe_success`를 조회하면 `instance`가 `https://www.example.com/`인 결과가 나옵니다. 이 job의 `up`은 exporter에 닿았는지를 뜻합니다. 대상이 죽어도 exporter가 결과를 돌려주면 1입니다.

되돌릴 때는 같은 셸에서 복사해 둔 파일을 되살리고 규칙 파일을 지운 뒤 다시 SIGHUP을 보냅니다. 끝나면 백업 폴더도 지웁니다.

```bash
cp -p "$backup/prometheus.yml" . && rm probe-rules.yml &&
  sudo kill -HUP "$(pidof prometheus)" &&
  rm -r "$backup"
```

## 검사를 어디서 돌릴까

같은 망 안에서 검사하면 사용자가 거치는 공인 DNS나 바깥 방화벽을 지나지 않을 수 있습니다. 그러면 그쪽이 고장 나도 검사는 성공합니다. 바깥이나 다른 지역에서 돌려야 사용자의 경로에 가까워집니다.

검사 결과와 사용자의 경험은 다를 수 있습니다. 검사하는 쪽의 회선이 끊기면 사이트가 멀쩡해도 실패합니다. 반대로 검사는 정해진 주소 몇 개만 수집 간격(위 job은 `global`의 `scrape_interval`, 없으면 1분)마다 요청합니다. 그 사이에만 난 장애나 특정 지역, 특정 페이지의 장애는 놓칩니다. 그래서 검사 위치를 두 곳 이상 두고, 한 곳만 실패하면 그 위치의 네트워크부터 확인합니다.

SRE Book은 블랙박스 모니터링이 곧 닥칠 문제에는 거의 쓸모가 없다고 말합니다. 디스크가 차오르는 것처럼 미리 알아야 하는 일은 서버 안의 지표로 봅니다.

실습이 끝나면 내 PC의 같은 셸에서 exporter를 멈추고 작업 폴더를 지웁니다.

```bash
kill "$bbe"
cd / && rm -rf "$work"
```
