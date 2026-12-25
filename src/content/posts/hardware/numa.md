---
title: "메모리가 남았는데도 느린 서버, NUMA"
description: "DB가 느려졌을 때 numactl과 numastat으로 CPU와 메모리의 위치를 확인하는 법입니다."
category: hardware
level: 3
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "NUMA 서버에서는 CPU가 다른 노드의 메모리를 읽을 때 보통 시간이 더 걸립니다."
  - "DB 메모리와 조회 CPU가 서로 다른 노드에 있다는 사실만으로 지연 원인이라고 단정할 수 없습니다."
  - "시험 서버에서 배치를 바꾸고 같은 부하로 초당 조회 수와 느린 조회의 응답 시간, 스왑 입출력을 비교합니다."
tags: [NUMA, numactl, numastat, first-touch, MySQL]
needs: [server-anatomy, latency-numbers]
next: [requests-limits, gpu-sharing, pcie-lanes, cpu-manager-numa]
sources:
  - { t: "Red Hat 실시간 커널 튜닝 가이드의 numactl 출력", u: "https://docs.redhat.com/en/documentation/red_hat_enterprise_linux_for_real_time/7/pdf/tuning_guide/tuning-guide.pdf#page=47" }
  - { t: "MySQL 8.4의 접속 번호와 운영체제 스레드 번호", u: "https://dev.mysql.com/doc/refman/8.4/en/performance-schema-threads-table.html" }
  - { t: "리눅스 커널의 zone_reclaim_mode 설정", u: "https://docs.kernel.org/admin-guide/sysctl/vm.html#zone-reclaim-mode" }
  - { t: "MySQL 서버에서 메모리가 한쪽에 몰려 스왑이 발생한 사례", u: "https://blog.jcole.us/2010/09/28/mysql-swap-insanity-and-the-numa-architecture/" }
  - { t: "MySQL 8.4의 innodb_numa_interleave 설정", u: "https://dev.mysql.com/doc/refman/8.4/en/innodb-parameters.html#sysvar_innodb_numa_interleave" }
---

주문 내역을 저장하는 데이터베이스(DB)를 새 서버로 옮겼습니다. CPU를 두 개나 달고 메모리도 넉넉히 넣었습니다. 그런데 같은 주문을 조회해도 예전보다 오래 걸립니다. 자주 찾는 주문은 이미 메모리에 다 올라와 있는데 말입니다.

## CPU마다 가까운 메모리가 따로 있습니다

CPU를 꽂는 자리를 소켓이라고 합니다. 소켓이 두 개인 서버는 보통 소켓마다 메모리가 따로 붙어 있습니다. 여기서는 소켓 하나의 CPU와 메모리가 한 NUMA 노드를 이룬다고 해 보겠습니다.

DB 서버에 `numactl`과 `numastat`을 준비합니다. 서버에서 노드별 CPU 번호와 거리를 확인합니다. Red Hat 공식 문서에 나온 출력입니다.

```console
$ numactl --hardware
available: 2 nodes (0-1)
node 0 cpus: 0 1 2 3
...
node 1 cpus: 4 5 6 7
...
node distances:
node   0   1
  0:  10  21
  1:  21  10
```

CPU는 두 개인데 번호가 여덟 개인 것은 리눅스가 논리 CPU마다 번호를 붙이기 때문입니다. 0~3번은 노드 0에, 4~7번은 노드 1에 속합니다.

주문 내역은 노드 0의 메모리에 있습니다. CPU 캐시에 이 주문이 없으면 CPU 2와 CPU 6은 서로 다른 경로로 메모리를 읽습니다.

```map
title: CPU 캐시에 없는 주문을 노드 0의 메모리에서 읽는 경로
size: [11, 6]
groups:
  - { t: 노드 0, x: 0, y: 0, w: 4.5, h: 6, tone: blue }
  - { t: 노드 1, x: 6.5, y: 0, w: 4.5, h: 6, tone: gray }
nodes:
  - { id: left, x: 0.5, y: 0.9, w: 3.5, h: 1.6, t: 소켓 0, d: CPU 2에서 조회, tone: blue }
  - { id: right, x: 7, y: 0.9, w: 3.5, h: 1.6, t: 소켓 1, d: CPU 6에서 조회, tone: orange }
  - { id: orders, x: 0.5, y: 4, w: 3.5, h: 1.5, t: 메모리, d: 주문 내역, tone: ink }
  - { id: ram, x: 7, y: 4, w: 3.5, h: 1.5, t: 메모리 }
edges:
  - { from: right, to: left, t: 소켓 간 연결, tone: orange }
  - { from: left, to: orders, tone: blue }
  - { from: right, to: ram, plain: true, dash: true }
foot: 소켓마다 노드가 하나씩 있습니다. CPU 6의 읽기 요청만 소켓 간 연결을 건넙니다.
```

앞서 본 `node distances` 표에서 **행은 CPU가 있는 노드, 열은 메모리가 있는 노드**입니다. CPU 6에서 출발하면 `1:` 행을 봅니다. 노드 0까지는 21, 자기 노드까지는 10입니다.

표의 숫자는 자기 노드를 10으로 잡은 상대값이라, 21이 21나노초나 2.1배 느린 조회를 뜻하지는 않습니다.

CPU가 다른 노드의 메모리를 읽을 때는 보통 시간이 더 걸립니다. 이렇게 메모리 위치에 따라 접근 시간이 달라지는 구조를 NUMA(Non-Uniform Memory Access)라고 합니다.

다만 이것이 새 서버가 느린 이유인지는 시험 서버에서 메모리 배치를 바꾸고 같은 부하로 비교해 답합니다.

## 주문 내역은 왜 노드 0에 있을까

MySQL의 저장 엔진인 InnoDB는 한 번 읽은 주문을 메모리에 보관합니다. 이 공간을 버퍼 풀이라고 부릅니다.

리눅스는 메모리를 페이지 단위로 나눠 줍니다. 파일에 연결하지 않은 새 메모리라면 주소를 미리 잡아도 물리 메모리는 보통 각 페이지에 처음 값을 쓸 때 받습니다.

리눅스의 기본 정책에서는 **처음 값을 쓴 CPU가 속한 노드**에서 페이지를 먼저 구합니다. 이를 first-touch라고 합니다. 주소를 잡은 CPU가 6번이어도 처음 값을 쓴 CPU가 2번이면 노드 0을 먼저 찾습니다.

그래서 CPU 2에서 버퍼 풀을 0으로 채우면 노드 0에 자리가 있는 만큼 페이지가 몰리고, CPU 6이 조회를 맡아도 페이지가 곧장 따라오지 않습니다.

## 다른 노드에서 몇 번 읽었는지 알 수 있을까

DB 서버에서 옵션 없이 `numastat`을 실행하면 `numa_miss`와 `other_node`가 나옵니다. 둘 다 서버 전체에서 **새로 할당한 페이지 수**를 노드별로 셉니다. CPU 6이 노드 0에 있는 주문을 몇 번이나 읽었는지는 여기에 잡히지 않습니다.

| 노드 1에서 늘어나는 값 | 언제 늘어날까 |
| --- | --- |
| `numa_miss` | 원래 노드 0에서 받으려던 페이지였습니다. |
| `other_node` | 페이지를 요청한 CPU가 노드 0에 있었습니다. |

CPU 2에서 처음부터 노드 1을 골라 페이지를 받으면 두 값 중 `other_node`만 늘어납니다. 노드 0을 먼저 찾았다가 자리가 없어 노드 1에서 받으면 둘 다 늘어납니다.

## DB가 쓰는 메모리와 CPU를 같이 봅니다

DB에서 주문 조회 같은 일을 맡는 실행 단위를 스레드라고 합니다. `performance_schema.threads`를 읽을 수 있는 계정으로 MySQL 8.4에 접속합니다.

주문을 조회할 세션에서 현재 접속 번호인 `CONNECTION_ID()`로 리눅스 스레드 번호를 찾습니다.

```sql
SELECT THREAD_OS_ID
FROM performance_schema.threads
WHERE PROCESSLIST_ID = CONNECTION_ID();
```

스레드 풀을 쓰면 결과가 `NULL`이라 담당 스레드를 찾지 못할 수 있습니다. 번호가 나오면 같은 세션에서 주문 조회를 반복합니다.

DB 서버의 다른 터미널에서 `pgrep -x mysqld`로 프로세스 번호를 찾습니다. 아래 명령에서 `1234`를 방금 찾은 프로세스 번호로 바꿉니다.

| DB 서버에서 실행할 명령 | 볼 곳 |
| --- | --- |
| `sudo numastat -p 1234` | `Total` 행에서 DB가 쓰는 메모리 양을 노드별로 비교합니다. |
| `ps -L -p 1234 -o tid,time,psr` | `TID`가 앞에서 찾은 `THREAD_OS_ID`와 같은 행을 봅니다. |

조회 중에 DB 서버에서 위 `ps` 명령을 몇 초 간격으로 반복합니다. 해당 스레드의 누적 CPU 시간인 `TIME`이 늘었을 때 `PSR`을 봅니다. `6`이면 마지막으로 실행된 곳은 노드 1의 CPU 6입니다.

이때 DB 메모리가 노드 0에 몰려 있다면 배치를 바꿔 시험해 볼 만합니다. 다만 스레드가 잠들어도 `PSR`에는 마지막 CPU 번호가 남으므로, 같은 번호가 반복된다고 그 CPU에서 자주 돌았다는 뜻은 아닙니다. `Total`과 `PSR`도 위치만 알려 주고 읽은 횟수는 알려 주지 않습니다.

## 한쪽 메모리가 먼저 바닥나면

DB 서버에서 `numactl --hardware`의 `node 0 free`와 `node 1 free`를 견주어 한쪽만 빈 메모리가 부족한지 봅니다.

DB 서버에서 `sysctl vm.zone_reclaim_mode`로 회수 정책을 봅니다. 기본값 `0`이면 가까운 노드에서 먼저 메모리를 회수하지 않고 다른 노드에서도 페이지를 구합니다. `5`라면 가까운 노드에서 먼저 회수하고(`1`) 이때 페이지를 스왑으로 내보낼 수도 있습니다(`4`).

기본값 `0`이어도 서버 전체에 메모리가 부족하면 스왑이 일어나, 내보낸 주문 페이지를 다음 조회 때 다시 읽어 옵니다.

DB 서버에서 조회 중에 스왑 입출력을 1초마다 확인합니다. 부팅 이후 평균인 첫 측정값을 건너뛰고 두 열만 뽑습니다. 아래는 [vmstat(8)](https://man7.org/linux/man-pages/man8/vmstat.8.html)의 열 이름에 스왑이 없는 경우의 값을 넣은 예시입니다.

```console
$ vmstat -S K 1 3 | awk 'NR == 2 || NR > 3 {print $7, $8}'
si so
0 0
0 0
```

`si`는 스왑에서 읽어 온 양, `so`는 내보낸 양이고 단위는 KiB/s입니다. 두 구간 모두 0입니다. 이 값은 서버 전체 통계라 0보다 크면 어느 프로세스의 페이지인지 따로 봐야 합니다.

2010년에 공개된 MySQL 사례에서는 MySQL이 노드 0의 메모리를 거의 다 써서, 노드 1에 여유가 있는데도 스왑이 일어났습니다.

```bars
title: 2010년 MySQL 사례에서 메모리 배치를 바꾼 결과
rows:
  - { t: 변경 전 노드 0, v: 30.45, label: 30.45 GiB, tone: orange }
  - { t: 변경 전 노드 1, v: 20.75, label: 20.75 GiB, tone: orange }
  - { t: 변경 후 노드 0, v: 26, label: 26.00 GiB, tone: blue }
  - { t: 변경 후 노드 1, v: 26, label: 26.00 GiB, tone: blue }
foot: 원문에 나온 페이지 수를 한 페이지당 4 KiB로 환산했습니다. 변경 후에는 두 노드에서 번갈아 할당했습니다.
```

메모리를 나눈 뒤에도 평소 처리 성능은 비슷했고, 매번 스왑이 일어나던 시험에서는 스왑이 사라졌습니다.

## 한쪽에 모을까, 양쪽에 나눌까

시험 서버의 MySQL 세션에서 버퍼 풀 배치 설정을 봅니다.

```sql
SHOW VARIABLES LIKE 'innodb_numa_interleave';
```

이 기능을 지원하는 리눅스용 MySQL은 8.4.0부터 기본값이 `ON`입니다. 켜져 있으면 InnoDB가 버퍼 풀을 만들 때 여러 노드에 페이지를 번갈아 배정하도록 요청합니다. 버퍼 풀을 다 만들면 기본 정책으로 돌아갑니다.

이미 `ON`이라면 먼저 실제로 메모리가 나뉘었는지 봅니다. DB가 직접 배치를 정하지 않는다면 시험 서버에서 평소 쓰는 DB 시작 명령에 다음 옵션을 붙여 봅니다.

**한 노드에 모읍니다.** 노드 0만으로 바쁜 시간대의 주문을 처리할 수 있을 때입니다. 시험 서버에서 DB 실행 명령 앞에 `numactl --cpunodebind=0 --membind=0`을 붙입니다. CPU와 메모리를 모두 노드 0으로 제한합니다. MySQL이라면 `innodb_numa_interleave`를 `OFF`로 바꾼 뒤에 시험합니다. 켜져 있으면 InnoDB가 `--membind=0`과 상관없이 버퍼 풀을 두 노드에 나눕니다.

> [!WARNING]
> `--membind=0`을 쓰면 노드 1에 메모리가 남아도 노드 0에서 할당에 실패할 수 있습니다. 버퍼 풀 외에 새 접속을 받거나 조회 결과를 정렬할 때 쓸 메모리도 남겨 둡니다.

**두 노드에 나눕니다.** 양쪽 CPU가 큰 버퍼 풀을 함께 쓸 때입니다. 시험 서버에서 DB 실행 명령 앞에 `numactl --interleave=0,1`을 붙입니다. 연속된 페이지마다 먼저 시도할 노드를 번갈아 고릅니다. 한쪽에 자리가 없으면 다른 쪽에서 받을 수 있습니다.

systemd 서비스로 띄운 MySQL의 실행 명령은 `ExecStart=` 줄입니다. 서비스 이름(`mysql` 또는 `mysqld`)은 배포판마다 다릅니다. 시험 서버에서 `systemctl cat mysql`로 지금의 `ExecStart=` 줄을 적어 둡니다. 그다음 `sudo systemctl edit --drop-in=numa mysql`(systemd 253부터)로 덮어쓰기 파일(drop-in) `numa.conf`를 열고 아래처럼 씁니다. 빈 `ExecStart=`가 원래 줄을 지우고, 다음 줄이 `numactl`을 붙인 새 명령입니다. `/usr/sbin/mysqld` 자리에는 적어 둔 원래 명령을 씁니다.

```ini
[Service]
ExecStart=
ExecStart=/usr/bin/numactl --interleave=0,1 /usr/sbin/mysqld
```

저장한 뒤 `sudo systemctl restart mysql`로 다시 시작하고 `numastat -p`로 배치를 봅니다. 되돌릴 때는 `sudo rm /etc/systemd/system/mysql.service.d/numa.conf`로 이 파일만 지우고 `sudo systemctl daemon-reload` 뒤에 다시 시작합니다([systemctl(1)](https://www.freedesktop.org/software/systemd/man/latest/systemctl.html)의 `edit` 설명).

## 같은 부하에서 느린 조회가 줄었는지 봅니다

배치를 바꾸기 전후에 같은 주문을 미리 조회해 버퍼 풀에 올려 두어, 디스크를 읽는 시간이 섞이지 않게 합니다.

주문 목록과 동시 접속 수, 초당 요청 수, 측정 시간을 맞춥니다. 시험 서버에서는 매번 새로 찾은 번호로 앞의 `numastat -p`와 `ps` 명령을 실행합니다. 노드 0에 모았다면 조회 스레드의 `PSR`이 노드 0의 CPU 번호인지 봅니다. 두 노드에 나눴다면 `Total`이 한쪽에 덜 쏠리는지 봅니다.

시험 서버에서 `vmstat 1`로 첫 측정값을 빼고 측정 시간 내내 `si`와 `so`를 기록합니다. 요청을 보낸 쪽에서는 초당 성공한 조회 수와 응답 시간의 99백분위수(p99)를 비교합니다. 응답 시간 100개를 짧은 순으로 놓으면 99번째 값이 p99입니다.

스왑 입출력이 줄어도 p99가 그대로라면 느린 조회가 빨라졌다고 보기는 어렵습니다. 같은 시험을 반복해도 처리량을 유지하면서 p99가 낮아지는지 봅니다.
