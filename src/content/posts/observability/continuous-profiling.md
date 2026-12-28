---
title: "프로파일러를 운영 서버에 항상 켜 두면 얼마나 느려질까"
description: "연속 프로파일링의 비용이 표본 주기, 프로파일 종류, 라벨에서 생기는 이유를 보고, 서버 한 대에만 켜서 CPU와 p99를 직접 비교합니다."
category: observability
level: 2
date: 2026-12-28
checked: 2026-12-28
tldr:
  - "연속 프로파일러는 호출 스택을 기본 설정에서 초당 19번(Alloy eBPF)이나 100번(Go SDK) 표본으로 뜨고, 15초마다 묶어 시각, 라벨과 함께 저장합니다."
  - "Pyroscope를 만드는 쪽은 보통 설정에서 CPU와 지연 부담을 한 자릿수 초반 %, 메모리는 파드당 대개 50MB 미만으로 밝힙니다. 표본 주기를 올리거나 프로파일 종류를 늘리면 커집니다."
  - "내 서비스의 값은 같은 부하를 받는 서버 중 한 대에만 켜고, 나머지와 CPU 사용량과 p99를 비교해 잽니다."
tags: [연속 프로파일링, Pyroscope, pprof, eBPF, 오버헤드]
needs: [flame-graph, ebpf]
next: [kdump-crash, cardinality]
sources:
  - { t: "Grafana Labs 블로그, Continuous profiling in production (2026-02-09)", u: "https://grafana.com/blog/continuous-profiling-in-production-a-real-world-example-to-measure-benefits-and-costs/" }
  - { t: "Pyroscope v2.5.1 문서, 클라이언트 메모리 부담", u: "https://github.com/grafana/pyroscope/blob/v2.5.1/docs/sources/configure-client/memory-overhead.md" }
  - { t: "Google-Wide Profiling, IEEE Micro 2010", u: "https://research.google/pubs/google-wide-profiling-a-continuous-profiling-infrastructure-for-data-centers/" }
  - { t: "Go go1.27.5 소스, CPU 프로파일러의 100Hz", u: "https://github.com/golang/go/blob/go1.27.5/src/runtime/pprof/pprof.go#L885-L895" }
  - { t: "Grafana Alloy v1.23.0 문서, pyroscope.ebpf", u: "https://github.com/grafana/alloy/blob/v1.23.0/docs/sources/reference/components/pyroscope/pyroscope.ebpf.md" }
---

배포 직후 API 서버의 CPU 사용량이 두 배가 됐습니다. 롤백하자 원래대로 돌아왔지만 어느 함수가 CPU를 더 썼는지는 모릅니다. 그때의 프로파일이 없으니 시험 환경에서 같은 부하를 다시 만들어야 합니다.

프로파일러를 운영 서버에 늘 켜 두면 이 수고가 없어집니다. 대신 서비스가 느려질까 걱정됩니다.

## 짧은 표본을 쉬지 않고 모아 둡니다

프로파일러는 일정한 간격으로 그 순간 실행 중인 호출 스택을 기록합니다. 기록 하나가 표본입니다. 표본을 쌓아 그린 그림을 읽는 법은 [플레임 그래프 글](/posts/flame-graph/)에 있습니다.

연속 프로파일링은 이 측정을 끄지 않고 일정한 간격으로 잘라 저장합니다. Go용 Pyroscope SDK(pyroscope-go v1.5.0)는 Go 런타임의 CPU 프로파일러를 씁니다. [Go 소스](https://github.com/golang/go/blob/go1.27.5/src/runtime/pprof/pprof.go#L885-L895)는 이 주기를 100Hz로 고정해 두었습니다. SDK는 기본으로 15초마다 모은 표본을 서버에 보냅니다.

```spans
title: Go SDK가 1분 동안 하는 일
axis: { from: 0, to: 60, step: 15, unit: 초 }
rows:
  - t: 표본
    bars: [{ from: 0, to: 60, t: CPU를 쓰는 동안 초당 100번, tone: blue }]
  - t: 서버로 보냄
    bars:
      - { from: 0, to: 15, t: 프로파일 1 }
      - { from: 15, to: 30, t: 프로파일 2 }
      - { from: 30, to: 45, t: 프로파일 3, tone: orange }
      - { from: 45, to: 60, t: 프로파일 4, tone: orange }
foot: 30초에 배포했다면 프로파일 1·2와 3·4를 비교합니다
```

표본 100개는 CPU 시간 1초에 해당합니다. 15초 동안 코어 두 개를 꽉 쓰는 프로세스라면 프로파일 하나에 표본이 약 3,000개 담깁니다.

SDK 없이도 Go 앱이 `net/http/pprof`를 가져오고 `localhost:6060`에서 HTTP 서버를 열면 같은 프로파일러를 부를 수 있습니다. 앱 서버에서 아래 명령을 실행하면 30초 동안 표본을 뜹니다. 출력은 [pprof 소스](https://github.com/golang/go/blob/go1.27.5/src/cmd/vendor/github.com/google/pprof/internal/report/report.go#L1186-L1193)의 형식에 맞춘 예시입니다.

```console
$ go tool pprof -top 'http://localhost:6060/debug/pprof/profile?seconds=30'
...
Type: cpu
...
Duration: 30s, Total samples = 60s (200.00%)
...
```

30초 동안 CPU 시간을 60초 썼으니 코어 두 개를 꽉 쓴 셈이고, 표본은 6,000개입니다. 연속 프로파일링은 이런 측정을 사람이 부르지 않아도 계속 해 두는 것입니다.

프로파일마다 시각과 라벨이 붙습니다. 서비스 이름, 판, 노드를 라벨로 붙이면 배포 전후나 느렸던 시간대를 고를 수 있습니다. Grafana의 Profiles Drilldown에 있는 [Diff flame graph 화면](https://grafana.com/docs/learning-paths/drilldown-profiles/diff-flame-graphs/)은 두 구간에서 함수마다 차지한 비율을 견줍니다. 비율이 커진 함수는 빨간색, 작아진 함수는 초록색입니다. Pyroscope v2.5.1의 자체 UI에는 이 화면이 없습니다.

## 앱 안에서 뜰지, 커널에서 뜰지 고릅니다

수집하는 방법은 크게 두 가지입니다.

```compare
title: 같은 Pyroscope로 보내는 두 수집 방법
panels:
  - t: 언어 SDK
    sub: "pyroscope-go v1.5.0"
    list:
      - "앱 코드에 `pyroscope.Start` 추가"
      - CPU 표본은 100Hz 고정
      - 기본은 CPU와 메모리 4종(할당, 사용 중)
      - 잠금 대기(mutex, block)는 따로 켬
  - t: eBPF 에이전트
    sub: "Alloy v1.23.0 `pyroscope.ebpf`"
    list:
      - 앱 코드 변경 없음
      - root 권한과 호스트 PID 네임스페이스
      - 기본 19Hz
      - 기본은 CPU 표본만
```

eBPF 방식은 커널의 perf 이벤트에 [eBPF](/posts/ebpf/) 프로그램을 붙여, `targets`에 적은 컨테이너나 프로세스의 표본을 뜹니다. 보내는 간격은 SDK와 같은 15초입니다. 문서는 네이티브 코드와 HotSpot JVM, Python, Ruby, PHP, Node.js(V8), Perl을 지원 언어로 적습니다. 함수 이름은 실행 파일의 심볼 정보로 찾습니다. 심볼을 지운(strip) 실행 파일은 `libc.so.6` 같은 파일 이름만 보입니다. 프레임 포인터를 생략하고 컴파일한 코드는 스택이 한두 칸에서 끊길 수 있습니다.

## 비용은 대상 서버와 저장소에서 따로 생깁니다

대상 서버의 CPU 비용은 표본을 뜨는 횟수가 많을수록 커집니다. [Grafana Labs의 글](https://grafana.com/blog/continuous-profiling-in-production-a-real-world-example-to-measure-benefits-and-costs/)은 200Hz로 올리면 비용이 커지고 50Hz로 내리면 작아진다고 설명합니다. 메모리 할당이나 잠금 대기 프로파일을 더하면 기록할 일도 늘어납니다. 같은 글은 보통 설정에서 CPU와 지연 부담이 한 자릿수 초반 %라고 밝힙니다.

메모리는 서버로 보내기 전까지 모아 두는 버퍼가 대부분입니다. [Pyroscope 문서](https://github.com/grafana/pyroscope/blob/v2.5.1/docs/sources/configure-client/memory-overhead.md)는 파드당 대개 50MB 미만이라고 적습니다. Pyroscope 서버가 멈추거나 느리면 앱의 메모리가 모자라지 않게 새 프로파일을 버립니다.

서버를 고르는 방법으로도 비용을 줄일 수 있습니다. Google은 2010년 IEEE Micro에 실은 GWP 논문에서 한 순간에는 전체 서버 중 일부만 프로파일링한다고 밝혔습니다. 표본을 뜨는 최대 빈도는 서버 한 대의 부담이 몇 %를 넘지 않게 정했고, 전체로 모은 부담은 0.01% 미만이었습니다.

저장소의 비용은 라벨에서 커집니다. Pyroscope 문서는 프로파일 라벨을 Prometheus 라벨에 견줍니다. 사용자 ID나 요청 ID처럼 값이 끝없이 늘어나는 라벨은 붙이지 않습니다. [카디널리티 글](/posts/cardinality/)과 같은 원리입니다.

## 서버 한 대에만 켜고 나머지와 견줍니다

다른 회사가 잰 숫자는 내 서비스의 숫자가 아닙니다. 같은 로드밸런서 뒤에서 같은 부하를 받는 Go 서버들 가운데 `web-01` 한 대에만 켜 봅니다.

앱 저장소에서 `go get github.com/grafana/pyroscope-go@v1.5.0`으로 모듈을 받고, `main` 함수 첫머리에 다음 코드를 넣습니다. 환경 변수가 있을 때만 CPU 프로파일을 켭니다. `log`, `os`, `github.com/grafana/pyroscope-go` 가져오기가 필요합니다.

```go
if addr := os.Getenv("PYROSCOPE_SERVER_ADDRESS"); addr != "" {
	_, err := pyroscope.Start(pyroscope.Config{
		ApplicationName: "api",
		ServerAddress:   addr,
		ProfileTypes:    []pyroscope.ProfileType{pyroscope.ProfileCPU},
	})
	if err != nil {
		log.Printf("pyroscope: %v", err)
	}
}
```

이 코드를 모든 서버에 배포해도 환경 변수가 없으면 아무 일도 하지 않습니다. 이제 `web-01`에서만 systemd 추가 설정 파일로 환경 변수를 넣고 서비스를 재시작합니다. 서비스 이름 `api`와 Pyroscope 주소는 내 환경에 맞춥니다. 같은 이름의 파일이 있으면 바꾸지 않고 멈춥니다.

```bash
f=/etc/systemd/system/api.service.d/90-pyroscope.conf
if [ -e "$f" ]; then
  echo "$f가 이미 있습니다" >&2
else
  sudo mkdir -p "${f%/*}" &&
  printf '[Service]\nEnvironment=%s\n' \
    'PYROSCOPE_SERVER_ADDRESS=http://pyroscope.example.com:4040' |
    sudo tee "$f" > /dev/null &&
  sudo systemctl daemon-reload && sudo systemctl restart api
fi
```

같은 서버에서 `systemctl show api -p Environment`를 실행해 값이 들어갔는지 확인합니다. 다른 환경 변수가 없는 서비스라면 이렇게 나옵니다.

```console
$ systemctl show api -p Environment
Environment=PYROSCOPE_SERVER_ADDRESS=http://pyroscope.example.com:4040
```

내 PC에서 Prometheus 조회 화면을 열고, 부하가 고른 시간대에서 서버별 값을 봅니다. 첫 줄은 Go 클라이언트 라이브러리가 내보내는 프로세스 CPU 사용량입니다. 둘째 줄의 히스토그램 이름은 앱이 내보내는 요청 시간 지표로 바꿉니다.

```promql
rate(process_cpu_seconds_total{job="api"}[5m])

histogram_quantile(0.99,
  sum by (instance, le) (rate(http_request_duration_seconds_bucket{job="api"}[5m])))
```

`web-01`의 값에서 나머지 서버 평균을 빼고, 그 평균으로 나누면 부담의 비율입니다. 서버마다 요청 수가 다르면 비교가 틀리니 요청 수 지표(예: `rate(http_requests_total[5m])`)가 고른지도 봅니다.

> [!WARNING]
> 비교가 끝나면 `web-01`에서 `sudo rm /etc/systemd/system/api.service.d/90-pyroscope.conf && sudo systemctl daemon-reload && sudo systemctl restart api`로 되돌립니다. `systemctl show api -p Environment`에 `PYROSCOPE_SERVER_ADDRESS`가 없으면 꺼진 것입니다.
