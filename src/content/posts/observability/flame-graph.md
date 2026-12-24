---
title: "CPU 플레임 그래프에서 어느 함수부터 볼까"
description: "한 번 부른 함수와 100번 부른 함수를 나란히 놓고, 플레임 그래프의 폭과 높이를 읽어 봅니다."
category: observability
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "CPU 플레임 그래프에서 각 칸의 폭은 그 호출 경로가 전체 표본에서 차지하는 비율입니다."
  - "위에 다른 함수가 쌓이지 않은 부분이 넓을수록 그 함수 자체가 CPU를 많이 썼습니다."
  - "좌우는 호출 경로를 이름순으로 정렬한 결과입니다. 실행 순서는 알 수 없습니다."
tags: [플레임 그래프, FlameGraph, perf, CPU, 프로파일링]
needs: [load-average]
next: [ebpf-hooks]
sources:
  - { t: "Brendan Gregg, Flame Graphs 읽는 법", u: "https://www.brendangregg.com/flamegraphs.html" }
  - { t: "Brendan Gregg, CPU Flame Graphs", u: "https://www.brendangregg.com/FlameGraphs/cpuflamegraphs.html" }
  - { t: "Brendan Gregg, Off-CPU Flame Graphs", u: "https://www.brendangregg.com/FlameGraphs/offcpuflamegraphs.html" }
  - { t: "리눅스 perf-record 매뉴얼, 표본 수집과 호출 경로 기록", u: "https://man7.org/linux/man-pages/man1/perf-record.1.html" }
  - { t: "GNU gprof 매뉴얼, 함수별 시간과 호출 횟수", u: "https://sourceware.org/binutils/docs/gprof/Flat-Profile.html" }
---

파일을 하나씩 검사한 뒤 한꺼번에 압축하는 프로그램이 있습니다. 실행할 때마다 CPU 하나를 거의 다 씁니다. 파일 100개를 처리한다면 100번 부르는 검사 함수와 한 번 부르는 압축 함수 중 어디부터 손봐야 할까요?

## 한 번 부른 함수가 더 오래 걸립니다

두 함수가 일하는 순서만 흉내 내 봅니다. 아래 코드를 `work.c`로 저장합니다. 실제로 파일을 읽고 압축하는 대신 두 함수 모두 숫자를 1씩 올립니다.

```c
volatile unsigned value;

void scan(void) {
    for (unsigned i = 0; i < 2000000; i++) value++;
}

void pack(void) {
    for (unsigned i = 0; i < 800000000; i++) value++;
}

int main(void) {
    for (int i = 0; i < 100; i++) scan();
    pack();
    return 0;
}
```

먼저 함수별로 CPU를 얼마나 썼는지 GNU `gprof`로 재 봅니다. 컴파일할 때 `-pg`를 붙이면 프로그램이 끝날 때 측정 기록을 `gmon.out`에 남깁니다.

```console
$ gcc -O0 -g -fno-omit-frame-pointer -pg work.c -o work
$ ./work
$ LC_ALL=C gprof -b -p ./work gmon.out
Flat profile:

Each sample counts as 0.01 seconds.
  %   cumulative   self              self     total
 time   seconds   seconds    calls   s/call   s/call  name
 79.52      1.67     1.67        1     1.67     1.67  pack
 20.48      2.10     0.43      100     0.00     0.00  scan
```

`calls`가 호출 횟수이고 `self seconds`가 함수 자체에서 쓴 CPU 시간입니다. `scan`은 100번을 다 합쳐도 0.43초입니다. `pack`은 한 번에 1.67초를 썼습니다. 코드를 다시 보면 `scan`은 모두 합쳐 2억 번, `pack`은 한 번에 8억 번 값을 올립니다.

## 맨 아래가 넓은 이유는 뭘까

호출 횟수는 셀 수 있는데 시간은 어떻게 쟀을까요? `gprof`는 프로그램이 도는 동안 주기적으로 어느 함수가 실행 중인지 확인한 기록을 씁니다. 기록 하나를 표본(sample)이라고 합니다. 위 출력에서 표본 하나는 0.01초에 해당합니다.

여기에 실행 중인 함수를 누가 불렀는지도 함께 기록해 봅니다. 그 순간 `main`부터 실행 중인 함수까지 이어진 호출 경로를 호출 스택이라고 합니다. **플레임 그래프**는 이 스택들을 나란히 놓고 아래부터 같은 칸을 합친 그림입니다.

위에서 잰 비율을 반올림하고 코드에 나온 호출 관계를 더해 그려 봅니다.

```spans
title: main이 부른 두 함수
axis: { from: 0, to: 100, step: 20, unit: "%" }
rows:
  - t: 실행 중
    bars:
      - { from: 0, to: 80, t: pack, tone: orange }
      - { from: 80, to: 100, t: scan, tone: red }
  - t: 호출한 함수
    bars: [{ from: 0, to: 100, t: main, tone: brown }]
```

각 칸의 가로 폭은 전체 표본 중 그 칸을 거친 표본의 비율입니다. 가로축의 60% 지점에 손가락을 대고 아래부터 읽어 봅니다. `main`이 `pack`을 불렀고, 표본을 뜬 순간 CPU는 맨 위의 `pack`을 실행하고 있었습니다. 세로로 한 층 올라갈 때마다 호출이 한 단계 깊어집니다.

`main`은 어느 쪽을 짚어도 나옵니다. 두 함수를 모두 불렀으니 양쪽 표본에 다 들어갑니다. 그래서 폭이 100%입니다. 위아래 칸을 더하면 같은 표본을 두 번 세게 됩니다.

코드에서는 `scan`이 먼저 돌았는데 그림 왼쪽에는 `pack`이 있습니다. 플레임 그래프는 같은 호출 경로를 한데 모으려고 스택을 이름순으로 정렬합니다. 왼쪽부터 읽어도 어느 순간에 검사가 끝났는지는 알 수 없습니다.

## perf로 호출 스택을 모아 봅니다

실제 프로그램에서는 함수 하나를 여러 곳에서 부릅니다. 어느 쪽에서 불렀을 때 CPU를 많이 썼는지 보려면 호출 스택을 함께 기록합니다.

리눅스의 성능 측정 도구인 `perf`로 같은 프로그램을 실행해 봅니다. 이번에는 `gprof`용 옵션인 `-pg`를 뺍니다. 그림을 그릴 때는 Brendan Gregg의 [FlameGraph](https://github.com/brendangregg/FlameGraph) 스크립트와 Perl이 필요합니다.

```bash
gcc -O0 -g -fno-omit-frame-pointer work.c -o work
perf record -F 99 -g -- ./work
perf script > stacks.txt
git clone https://github.com/brendangregg/FlameGraph.git
./FlameGraph/stackcollapse-perf.pl stacks.txt > stacks.folded
./FlameGraph/flamegraph.pl stacks.folded > cpu.svg
```

`-F 99`는 초당 99번을 목표로 표본을 모으라는 뜻입니다. `perf record`의 `-g`가 호출 스택도 함께 기록합니다. `perf script`는 `perf.data`에 기록한 내용을 읽어 텍스트로 출력합니다. 권한 오류는 `kernel.perf_event_paranoid` 설정이 성능 측정을 제한할 때도 발생합니다. 실습 서버라면 `perf record`와 `perf script` 앞에 각각 `sudo`를 붙입니다.

`stackcollapse-perf.pl`은 같은 스택을 한 줄로 합칩니다. 함수 이름은 세미콜론으로 구분하고 줄 끝에는 스택의 크기를 적습니다. `perf script` 출력에 표본마다 주기(period) 값이 있으면 스택별로 그 값을 더합니다. 그래서 줄 끝의 숫자가 표본 수보다 훨씬 클 수 있습니다. `flamegraph.pl`은 이 숫자에 맞춰 칸의 폭을 정합니다.

## 위에 아무것도 없는 부분을 찾습니다

브라우저에서 `cpu.svg`를 엽니다. `main` 아래에는 `_start`처럼 프로그램을 시작할 때 실행되는 함수의 칸도 보입니다. 먼저 `main`을 클릭해 그 위쪽을 확대합니다. 앞의 그림과 비율이 조금 달라도 괜찮습니다. 실행할 때마다 표본을 뜨는 순간이 다릅니다.

눈으로 그림의 윗선을 따라가며 **평평하게 드러난 부분이 넓은 함수**를 찾습니다. 가장 높은 곳만 보면 호출이 얕은 쪽을 놓칩니다. 칸의 절반에만 다른 함수가 쌓였다면 나머지 절반이 그 함수 자체에서 잡힌 표본입니다.

예제에서는 `pack`의 윗변이 넓게 드러납니다. 실제 압축 프로그램이라면 바로 아래 칸도 봅니다. 미리보기를 만들 때와 내려받을 파일을 만들 때 모두 `pack`을 부른다면 두 곳에 따로 나타납니다. 미리보기 쪽만 넓다면 요청마다 같은 파일을 다시 압축하는지부터 확인할 수 있습니다.

## 함수 이름이나 호출 경로가 빠졌다면

`perf script`에 함수 이름 대신 `[unknown]`이 보이면 먼저 심볼을 확인합니다. 심볼은 코드의 주소와 함수 이름을 연결해 주는 정보입니다. 실행 파일에서 이 정보를 지웠다면 측정할 때 쓴 파일과 짝이 맞는 디버그 파일을 찾습니다.

함수 이름은 보이는데 호출 경로가 중간에 끊길 때도 있습니다. 호출한 함수를 거슬러 찾을 때 쓰는 단서가 프레임 포인터입니다. 컴파일러가 이를 생략하면 이 방식으로는 스택을 끝까지 읽기 어렵습니다. 예제에서 GCC에 `-fno-omit-frame-pointer`를 준 이유입니다.

> [!WARNING]
> 스레드가 잠금이나 디스크 읽기를 기다리느라 잠들면 그동안은 CPU 표본이 쌓이지 않습니다. 이렇게 스레드가 CPU에서 실행되지 않는 시간을 off-CPU 시간이라고 합니다. 응답은 느린데 CPU가 한가하다면 [입출력을 기다리는 작업이 있는지](/posts/load-average/)도 살펴봅니다.
