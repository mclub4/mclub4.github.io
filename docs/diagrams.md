# 그림 쓰는 법

글(마크다운) 안에 아래처럼 코드 블록을 적으면 그림이 됩니다. 내용은 YAML입니다.

- 모든 그림에 `title`(제목), `desc`(한 줄 설명), `foot`(아래 덧붙임)을 쓸 수 있습니다. 셋 다 생략할 수 있습니다.
- `t`는 굵은 제목, `d`는 설명입니다. 짧으면 `제목 | 설명`처럼 한 줄로 써도 됩니다.
- `tone`은 색입니다. `gray`(기본), `red`(문제, 실패), `green`(정상, 해결), `blue`(강조, 통신), `orange`(주의, 대기), `brown`, `ink`(가장 중요한 것) 가운데 고릅니다.
- 글자에는 `` `코드` ``와 `**굵게**`를 쓸 수 있습니다. 백틱으로 시작하거나 `: `이 들어간 글자는 따옴표로 감쌉니다.

## flow: 차례대로 일어나는 일

단계가 4개 이하면 가로, 5개부터 세로로 놓입니다. `dir: down`으로 바꿀 수 있습니다. `next`는 다음 단계로 가는 화살표에 붙는 말입니다.

```flow
title: 명령을 치면 일어나는 일
steps:
  - t: 셸
    d: 입력을 읽고 낱말로 나눕니다
    next: fork
  - t: 자식 프로세스
    d: 셸을 복사해서 만듭니다
    tone: blue
    next: exec
  - t: ls
    d: 자식의 내용이 ls로 바뀝니다
    tone: green
```

```flow
title: 부팅 순서
steps:
  - UEFI 펌웨어 | 메모리와 디스크를 점검하고 부트로더를 찾습니다
  - GRUB | 커널과 initramfs를 메모리에 올립니다
  - 커널 | 하드웨어를 잡고 initramfs를 풉니다
  - initramfs | 진짜 루트 파일 시스템을 찾아 마운트합니다
  - t: systemd
    d: PID 1로 떠서 서비스를 켭니다
    tone: ink
```

## compare: 나란히 견주기

`panels`는 2~3개입니다. 칸마다 `t`, `sub`, `code`, `steps`, `list`, `note` 가운데 필요한 것만 씁니다.

```compare
title: NIC 링 크기를 어디에 적을까
panels:
  - t: 금지. NetworkManager 프로필
    tone: red
    sub: "`nmcli con mod eth0 ethtool.ring-rx 4096`"
    steps:
      - 연결이 올라옴 | 링 크기를 적용합니다
      - NIC 리셋 | 드라이버가 장치를 다시 켭니다
      - 링크 끊김 | 연결이 내려가고 처음으로 돌아갑니다
  - t: 대신. udev 규칙
    tone: green
    sub: "`/etc/udev/rules.d/71-rx-ring.rules`"
    steps:
      - 장치가 처음 잡힘 | 부팅 때 한 번
      - 링 크기 적용 | 링크가 몇 초 끊깁니다
      - 끝 | 다시 적용하지 않습니다
    note: 점검 시간에 한 대씩 적용합니다.
```

## cycle: 되풀이되는 고리

`steps`는 3~6개, `center`는 가운데 말입니다. 좁은 화면에서는 세로 목록으로 바뀝니다.

```cycle
title: 재시작이 끝나지 않는 이유
center: 끝나지 않고 계속 반복
tone: red
steps:
  - 연결이 올라옴 | 설정을 적용합니다
  - NIC 리셋 | 장치를 다시 켭니다
  - 링크 끊김 | 통신이 멈춥니다
  - 링크 복구 | 연결을 다시 올립니다
```

## layers: 쌓인 층

위에서 아래로 놓입니다. `items`는 작은 조각 목록입니다.

```layers
title: 명령이 하드웨어에 닿기까지
layers:
  - t: 응용 프로그램
    d: 화면과 기능을 만듭니다
    items: [nginx, java, bash]
  - t: 라이브러리
    d: 시스템 콜을 부르기 쉽게 감쌉니다
    items: [glibc]
  - t: 커널
    d: 파일, 메모리, 네트워크를 나눠 줍니다
    tone: blue
  - t: 하드웨어
    d: CPU, 메모리, 디스크, 랜카드
    tone: ink
```

## seq: 주고받는 순서

`msgs`에는 `from`, `to`, `t`를 적습니다. `d`(설명), `tone`, `dash: true`(점선), `lost: true`(도착 못 함)를 더할 수 있습니다. 혼자 하는 일은 `note`와 `at`, 시간이 흐르는 자리는 `gap`으로 적습니다.

```seq
title: TCP 연결 맺기
actors: [클라이언트, 서버]
msgs:
  - { from: 클라이언트, to: 서버, t: SYN, d: 연결을 열고 싶습니다 }
  - { from: 서버, to: 클라이언트, t: SYN-ACK, d: 받았습니다. 저도 엽니다 }
  - { from: 클라이언트, to: 서버, t: ACK, d: 확인했습니다 }
  - { note: ESTABLISHED, tone: green }
  - { gap: 데이터를 주고받음 }
  - { from: 서버, to: 클라이언트, t: FIN, tone: red, lost: true }
  - { note: 1초 뒤 다시 보냄, at: 서버 }
```

## timeline: 날짜나 시각

```timeline
title: xz 백도어가 들킨 날까지
events:
  - at: 2021년 말
    t: 새 기여자가 첫 패치를 보냄
  - at: 2024년 2월
    t: 백도어가 든 5.6.0 배포
    tone: red
  - at: 2024년 3월 29일
    t: 메일링 리스트에 공개
    d: SSH 로그인이 0.5초 느려진 것을 이상하게 본 개발자가 찾았습니다
    tone: green
```

## spans: 시간 축 위의 구간

`axis`에 `from`, `to`, `step`, `unit`을 적고, `rows`마다 `bars`를 놓습니다. 숫자만 씁니다.

```spans
title: 파드가 종료되는 30초
axis: { from: 0, to: 30, step: 5, unit: 초 }
rows:
  - t: preStop
    bars: [{ from: 0, to: 5, t: sleep 5, tone: orange }]
  - t: 앱 종료
    bars: [{ from: 5, to: 18, t: 남은 요청 처리, tone: green }]
  - t: 유예 시간
    bars: [{ from: 0, to: 30, t: terminationGracePeriodSeconds, tone: blue }]
```

## bits: 비트나 바이트 칸

`groups`의 `n`을 모두 더하면 칸 수와 같아야 합니다.

```bits
title: "exit 256의 아래 8비트"
rows:
  - label: 프로그램이 넘긴 값 256
    cells: [1, 0, 0, 0, 0, 0, 0, 0, 0]
    groups:
      - { n: 1, t: 버려짐, tone: red }
      - { n: 8, t: 셸이 보는 값 0, tone: green }
```

```bits
title: 권한 755
rows:
  - cells: [r, w, x, r, "-", x, r, "-", x]
    groups:
      - { n: 3, t: 소유자 7, tone: blue }
      - { n: 3, t: 그룹 5, tone: green }
      - { n: 3, t: 나머지 5, tone: orange }
```

## ring: 둥글게 이어진 칸

`size`는 4~16, `cells`는 칸에 적을 말(6글자 안쪽), `marks`는 바깥 화살표입니다. `at`은 0부터 셉니다. 0번 칸이 맨 위입니다.

```ring
title: 가득 찬 링 버퍼
size: 8
cells: [{ t: 9, tone: red }, { t: 10, tone: red }, 3, 4, 5, 6, 7, 8]
marks:
  - { at: 2, t: 다음에 쓸 칸, tone: red }
center: "칸 8개\n오래된 것부터 덮어씀"
```

## tree: 가지를 치는 나무

`shape: circle`이면 동그라미(짧은 글자), 없으면 네모입니다.

```tree
title: red-black tree
shape: circle
root:
  t: 13
  tone: ink
  children:
    - { t: 8, tone: red, children: [{ t: 1, tone: ink }, { t: 11, tone: ink }] }
    - { t: 17, tone: red, children: [{ t: 15, tone: ink }, { t: 25, tone: ink }] }
```

```tree
title: 프로세스는 부모와 자식으로 이어집니다
root:
  t: systemd
  d: PID 1
  tone: ink
  children:
    - { t: sshd, d: PID 812, children: [{ t: bash, d: PID 2204, tone: blue }] }
    - { t: nginx, d: PID 903, children: [{ t: worker, d: PID 904 }, { t: worker, d: PID 905 }] }
```

## dirs: 폴더처럼 들여 쓰는 목록

```dirs
title: 자주 보는 폴더
items:
  - t: /etc
    d: 설정 파일
    children:
      - /etc/ssh | SSH 서버 설정
      - /etc/systemd | 서비스 정의
  - t: /tmp
    d: 누구나 쓸 수 있는 임시 폴더
    tone: red
```

## bars: 크기 견주기

`v`는 숫자, `label`은 화면에 보일 글자입니다. 차이가 아주 크면 `scale: log`를 씁니다.

```bars
title: 데이터를 한 번 꺼내는 데 걸리는 시간
scale: log
rows:
  - { t: L1 캐시, v: 1, label: 1ns, tone: green }
  - { t: 메모리, v: 100, label: 100ns }
  - { t: NVMe SSD, v: 80000, label: 80µs, tone: orange }
  - { t: HDD, v: 8000000, label: 8ms, tone: red }
```

## map: 자유롭게 놓는 구성도

`size`는 [가로 칸, 세로 칸]입니다. 칸 하나는 가로 60, 세로 44 정도입니다. 상자는 `x`, `y`(왼쪽 위), `w`, `h`로 놓습니다. 상자끼리 겹치면 오류가 납니다. `groups`는 뒤에 깔리는 구역, `edges`는 화살표입니다. 화살표는 `dash`, `both`(양쪽), `plain`(화살촉 없음)을 쓸 수 있습니다. 가로 화살표에 글자(`t`)를 붙이면 상자 사이를 2.3칸 넘게 벌립니다. 휴대폰에서는 옆으로 밀어서 봐야 하므로 꼭 필요할 때만 쓰고, 흐름이면 `flow`나 `seq`를 먼저 생각합니다.

```map
title: 로드밸런서 뒤의 서버
size: [14, 6]
groups:
  - { t: 내부 망, x: 8.6, y: 0, w: 5.4, h: 6, tone: blue }
nodes:
  - { id: user, x: 0, y: 2, w: 2.2, h: 2, t: 사용자 }
  - { id: lb, x: 4.5, y: 2, w: 2.8, h: 2, t: 로드밸런서, d: 203.0.113.10, tone: ink }
  - { id: a, x: 10, y: 1, w: 3.4, h: 1.6, t: web-01, d: 192.0.2.11, tone: green }
  - { id: b, x: 10, y: 3.8, w: 3.4, h: 1.6, t: web-02, d: 응답 없음, tone: red }
edges:
  - { from: user, to: lb, t: HTTPS }
  - { from: lb, to: a, tone: green }
  - { from: lb, to: b, tone: red, dash: true }
```

## widget: 만져 보는 도구

`name`에 도구 이름을 적습니다. `chmod`, `exitcode`, `totp`, `cidr`, `nice`, `slo`, `counter32`, `ringbuffer`가 있습니다.

```widget
title: 숫자를 바꿔 보세요
name: exitcode
value: 256
```

> [!NOTE]
> `> [!NOTE]`는 참고, `[!TIP]`은 알아 두기, `[!WARNING]`은 주의, `[!TRY]`는 직접 해 보기, `[!KEY]`는 핵심 상자입니다.

> [!WARNING]
> 운영 서버에서는 먼저 시험 환경에서 확인합니다.
