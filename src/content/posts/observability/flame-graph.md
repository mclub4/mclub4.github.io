---
title: "CPU 플레임 그래프에서 어느 함수부터 볼까"
description: "한 번 부른 함수와 100번 부른 함수를 나란히 놓고, 플레임 그래프의 폭과 높이를 읽어 봅니다."
category: observability
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "CPU 시간을 잰 플레임 그래프에서는 윗변이 넓게 드러난 함수부터 봅니다."
  - "칸의 폭은 해당 경로에 쌓인 측정값의 비율이며, 표본마다 가중치가 같으면 표본 수의 비율과 같습니다."
  - "좌우 위치로는 실행 순서를 알 수 없습니다."
tags: [플레임 그래프, FlameGraph, perf, CPU, 프로파일링]
needs: [load-average]
next: [ebpf-hooks, continuous-profiling]
sources:
  - { t: "Brendan Gregg, CPU Flame Graphs", u: "https://www.brendangregg.com/FlameGraphs/cpuflamegraphs.html" }
  - { t: "FlameGraph, 호출 스택별 period 합산", u: "https://github.com/brendangregg/FlameGraph/blob/master/stackcollapse-perf.pl#L225-L270" }
  - { t: "리눅스 커널 v6.12, cpu-clock의 표본 주기 계산", u: "https://github.com/torvalds/linux/blob/v6.12/kernel/events/core.c#L11286" }
  - { t: "리눅스 perf-record 매뉴얼, 표본 수집과 호출 경로 기록", u: "https://man7.org/linux/man-pages/man1/perf-record.1.html" }
  - { t: "GNU gprof 매뉴얼, 함수별 시간과 호출 횟수", u: "https://sourceware.org/binutils/docs/gprof/Flat-Profile.html" }
---

파일을 하나씩 검사한 뒤 한꺼번에 압축하는 프로그램이 있습니다. 실행할 때마다 CPU 하나를 거의 다 씁니다. 파일이 100개면 검사 함수는 100번, 압축 함수는 한 번 부릅니다. 어느 함수부터 손봐야 할까요?

## 한 번 부른 함수가 더 오래 걸립니다

두 함수가 일하는 순서만 흉내 내 봅니다. 실제로 파일을 읽고 압축하는 대신 두 함수 모두 숫자를 1씩 올립니다.

GCC와 GNU `gprof`가 있는 리눅스 PC에서 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work"
```

이 폴더에 아래 코드를 `work.c`로 저장합니다.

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

먼저 함수별로 CPU를 얼마나 썼는지 `gprof`로 재 봅니다. 컴파일할 때 `-pg`를 붙이면 프로그램이 정상 종료할 때 `gmon.out`에 기록을 남깁니다. 같은 PC의 작업 폴더에서 실행합니다. 출력의 형식은 [GNU gprof 매뉴얼의 flat profile](https://sourceware.org/binutils/docs/gprof/Flat-Profile.html)과 같고, 시간 값은 컴퓨터와 실행마다 조금씩 다릅니다.

```console
$ gcc -O0 -g -fno-omit-frame-pointer -pg work.c -o work-gprof
$ ./work-gprof
$ LC_ALL=C gprof -b -p ./work-gprof gmon.out
Flat profile:

Each sample counts as 0.01 seconds.
  %   cumulative   self              self     total
 time   seconds   seconds    calls   s/call   s/call  name
 80.35      1.39     1.39        1     1.39     1.39  pack
 19.65      1.73     0.34      100     0.00     0.00  scan
```

`calls`는 호출 횟수이고 `self seconds`는 함수 자체에서 쓴 CPU 시간의 추정값입니다. `scan`은 100번을 다 합쳐도 0.34초입니다. `pack`은 한 번에 1.39초를 썼습니다. 코드를 다시 보면 `scan`은 모두 합쳐 2억 번, `pack`은 한 번에 8억 번 값을 올립니다.

## 맨 아래가 넓은 이유는 뭘까

맨 아래 함수의 폭에는 그 함수가 부른 다른 함수의 시간도 들어갑니다.

`gprof`는 주기적으로 어느 함수가 실행 중인지 확인한 기록으로 시간을 추정합니다. 기록 하나를 표본(sample)이라고 합니다. 위 출력에서 표본 하나는 0.01초에 해당합니다.

표본을 뜬 순간에 누가 누구를 불렀는지 따라가 봅니다. 실행 중인 함수까지 이어진 호출 경로를 호출 스택이라고 합니다. **플레임 그래프**는 이 스택들을 나란히 놓고 아래부터 같은 칸을 합친 그림입니다.

위에서 잰 비율을 반올림하고 코드에 나온 호출 관계를 더해 그려 봅니다.

```spans
title: gprof 표본 수로 그린 두 함수의 비율
axis: { from: 0, to: 100, step: 20, unit: "%" }
rows:
  - t: 실행 중
    bars:
      - { from: 0, to: 80, t: pack, tone: orange }
      - { from: 80, to: 100, t: scan, tone: red }
  - t: 호출한 함수
    bars: [{ from: 0, to: 100, t: main, tone: brown }]
```

여기서는 표본마다 시간이 같아서 칸의 폭이 표본 수의 비율과 같습니다. 가로축의 60% 지점에 손가락을 대고 아래부터 읽어 봅니다. `main`이 `pack`을 불렀고, 표본을 뜬 순간 CPU는 맨 위의 `pack`을 실행하고 있었습니다. 세로로 한 층 올라갈 때마다 호출이 한 단계 깊어집니다.

`main`은 양쪽 표본에 다 들어가서 폭이 100%입니다. 위아래 칸을 더하면 같은 표본을 두 번 세게 됩니다.

그런데 `main` 위를 두 함수가 다 덮고 있습니다. 이번 측정에서 `main` 자체가 실행 중이던 표본은 0개입니다. 반면 `pack`은 **윗변이 드러난 부분**이 전체 폭의 약 80%입니다. 그래서 `pack`부터 봅니다.

코드에서는 `scan`이 먼저 돌았는데 그림 왼쪽에는 `pack`이 있습니다. 플레임 그래프는 같은 호출 경로를 한데 모으려고 스택을 이름순으로 정렬합니다. 왼쪽부터 읽어도 어느 순간에 검사가 끝났는지는 알 수 없습니다.

## perf로 호출 스택을 모아 봅니다

실제 프로그램에서는 함수 하나를 여러 곳에서 부릅니다. 어느 쪽에서 불렀을 때 CPU를 많이 썼는지 보려면 호출 스택을 함께 기록합니다.

이번에는 리눅스의 성능 측정 도구인 `perf`를 씁니다. 그림을 그리려면 Git과 Perl도 필요합니다. `cpu-clock:u`는 사용자 공간에서 실행할 때만 CPU 시간 표본을 모읍니다. 같은 PC의 작업 폴더에서 일반 사용자로 측정할 수 있는지 먼저 확인합니다.

```bash
perf record -o check.data -e cpu-clock:u -F 99 -g -- /bin/true
```

> [!WARNING]
> 권한 오류가 나면 여기서 멈춥니다. `sudo perf record`로 실행하면 뒤에 지정한 프로그램도 관리자 권한으로 실행됩니다. 관리자에게 [사용자 공간 측정이 허용되는지](https://www.kernel.org/doc/html/latest/admin-guide/perf-security.html) 확인합니다.

`perf record`의 `-F 99`는 초당 99번을 목표로 표본을 모으라는 뜻입니다. `-g`는 호출 스택도 기록합니다. `perf script`로 `perf.data`를 읽어 [FlameGraph](https://github.com/brendangregg/FlameGraph) 스크립트에 넘깁니다. 같은 PC의 작업 폴더에서 `-pg`를 빼고 다시 컴파일해 실행합니다.

```bash
gcc -O0 -g -fno-omit-frame-pointer work.c -o work &&
perf record -e cpu-clock:u -F 99 -g -- ./work &&
perf script -F comm,tid,time,period,event,ip,sym,dso > stacks.txt &&
git clone https://github.com/brendangregg/FlameGraph.git &&
perl FlameGraph/stackcollapse-perf.pl stacks.txt > stacks.folded &&
perl FlameGraph/flamegraph.pl --countname=ns stacks.folded > cpu.svg
```

`perf script`의 `period`는 표본을 뜨는 주기입니다. 단위는 측정 대상에 따라 다릅니다. `cpu-clock`에서는 나노초(ns)라서 그림에도 `--countname=ns`로 단위를 표시합니다. `stackcollapse-perf.pl`은 같은 스택의 주기를 더해 줄 끝에 적습니다. 주기가 빠지면 표본 하나를 1로 셉니다.

같은 PC의 작업 폴더에서 다음 두 명령을 실행합니다. `pack` 표본 하나의 주기와 같은 호출 경로에서 모은 표본들의 주기 합을 비교합니다. 아래는 Ubuntu 24.04에서 perf 6.8로 수집한 기록을 두 명령으로 확인한 결과입니다.

```console
$ awk '/cpu-clock/ {e=$NF;p=$(NF-1)} $2=="pack" {print e,p,$2;exit}' stacks.txt
cpu-clock:u: 10101010 pack
$ grep ';main;pack ' stacks.folded
work;_start;__libc_start_main;[libc.so.6];main;pack 1454545440
```

첫 줄의 10,101,010ns는 1초를 99로 나눠 나노초 미만을 버린 값입니다. 이번에 모은 표본 178개는 모두 주기가 같았습니다. 이 중 144개는 `main`이 호출한 `pack`에서 모았습니다. 이 표본들의 주기를 더하면 1,454,545,440ns입니다.

`flamegraph.pl`은 이 합계가 전체에서 차지하는 비율만큼 칸을 그립니다. 표본마다 주기가 다르면 표본 수의 비율과 폭이 달라질 수 있습니다.

## 위에 아무것도 없는 부분을 찾습니다

PC의 브라우저에서 `cpu.svg`를 엽니다. 아래는 방금 비교한 기록으로 만든 SVG의 칸과 비율을 옮긴 그림입니다. 실행할 때마다 비율은 조금씩 달라질 수 있습니다.

```spans
title: cpu-clock 주기 합계로 그린 플레임 그래프
axis: { from: 0, to: 100, step: 20, unit: "%" }
rows:
  - t: 실행 중
    bars:
      - { from: 0, to: 80.9, t: pack, tone: orange }
      - { from: 80.9, to: 100, t: scan, tone: red }
  - t: 확대할 칸
    bars: [{ from: 0, to: 100, t: "`main`", tone: blue }]
  - t: 호출자
    bars: [{ from: 0, to: 100, t: "`[libc.so.6]`", tone: brown }]
  - t: 호출자
    bars: [{ from: 0, to: 100, t: "`__libc_start_main`", tone: brown }]
  - t: 시작점
    bars: [{ from: 0, to: 100, t: "`_start`", tone: brown }]
  - t: 프로그램
    bars: [{ from: 0, to: 100, t: "`work`", tone: brown }]
  - t: 전체
    bars: [{ from: 0, to: 100, t: "`all`", tone: brown }]
foot: 전체 1,797,979,780ns 중 pack 80.90%, scan 19.10%
```

SVG에서 `main`을 클릭하면 그 칸이 화면 너비에 맞게 확대됩니다. 여기서는 이미 전체 폭을 차지해 크기가 그대로입니다. 그림의 윗선을 따라가며 **평평하게 드러난 부분이 넓은 함수**를 찾습니다. 가장 높은 곳만 보면 호출이 얕은 쪽을 놓칩니다.

예제에서는 `pack`의 윗변이 넓게 드러납니다. 실제 압축 프로그램이라면 바로 아래 칸도 봅니다. 미리보기를 만들 때와 내려받을 파일을 만들 때 모두 `pack`을 부른다면 두 곳에 따로 나타납니다. 미리보기 쪽만 넓다면 요청마다 같은 파일을 다시 압축하는지부터 확인할 수 있습니다.

## 함수 이름이나 호출 경로가 빠졌다면

`perf script`에 함수 이름 대신 `[unknown]`이 보이면 먼저 심볼을 확인합니다. 심볼은 코드의 주소와 함수 이름을 연결해 주는 정보입니다. 실행 파일에서 이 정보를 지웠다면 측정할 때 쓴 파일과 짝이 맞는 디버그 파일을 찾습니다. 앞의 그림에 나온 `[libc.so.6]`도 이런 칸입니다. `perf script`가 libc 안의 함수 이름을 찾지 못해 `[unknown]`으로 적은 자리를 `stackcollapse-perf.pl`이 파일 이름으로 바꿨습니다.

함수 이름은 보이는데 호출 경로가 중간에 끊길 때도 있습니다. 호출한 함수를 거슬러 찾을 때 쓰는 단서가 프레임 포인터입니다. 컴파일러가 이를 생략하면 이 방식으로는 스택을 끝까지 읽기 어렵습니다. 예제에서는 GCC에 `-fno-omit-frame-pointer`를 줬습니다. 위 `grep` 결과에서 `main;pack`이 이어져 있는지 확인합니다.

> [!WARNING]
> 스레드가 잠금이나 디스크 읽기를 기다리느라 잠들면 그동안은 CPU 표본이 쌓이지 않습니다. 이렇게 스레드가 CPU에서 실행되지 않는 시간을 off-CPU 시간이라고 합니다. 응답은 느린데 CPU가 한가하다면 [입출력을 기다리는 작업이 있는지](/posts/load-average/)도 살펴봅니다.
