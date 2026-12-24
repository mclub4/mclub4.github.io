---
title: "해커가 서버에 들어오면 /tmp부터 찾는 이유"
description: "권한이 거의 없는 계정으로 들어와도 파일을 쓰고 실행할 수 있는 폴더가 있습니다."
category: security
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "웹 서버를 뚫고 들어온 공격자는 대개 `www-data` 같은 힘없는 계정입니다. 이 계정이 파일을 쓸 수 있는 곳은 몇 군데 없습니다."
  - "`/tmp`, `/var/tmp`, `/dev/shm`은 누구나 쓸 수 있습니다. 그래서 악성 파일이 이 세 곳에 자주 남습니다."
  - "침해가 의심되면 이 세 폴더에서 실행 권한이 있는 파일과, 거기서 실행된 프로세스부터 봅니다."
tags: [/tmp, /dev/shm, noexec, 침해 대응, 채굴기, sticky bit]
needs: [permissions]
next: [kubeflow-miner, exposed-db]
sources:
  - { t: "Aqua: /tmp에 숨은 악성코드 perfctl 분석과 noexec 권고", u: "https://www.aquasec.com/blog/perfctl-a-stealthy-malware-targeting-millions-of-linux-servers/" }
  - { t: "Linux 매뉴얼: mount(8), noexec 설명", u: "https://man7.org/linux/man-pages/man8/mount.8.html" }
  - { t: "systemd.exec: PrivateTmp=", u: "https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html" }
---

웹 애플리케이션의 취약점으로 서버에 들어온 공격자는 처음부터 root가 아닙니다. 뚫린 프로그램의 권한을 그대로 물려받습니다. 우분투의 Nginx나 PHP라면 `www-data`, 톰캣이라면 `tomcat` 같은 계정입니다.

이 계정으로 할 수 있는 일은 많지 않습니다. `/etc`도, `/usr/bin`도, 남의 홈 폴더도 쓰기가 막혀 있습니다. 가상화폐 채굴기든 원격 제어 프로그램이든 내려받아 둘 폴더가 필요합니다. 이 계정으로 파일을 쓸 수 있는 폴더를 찾으면 거의 항상 `/tmp`가 나옵니다.

## 누구나 쓸 수 있게 만든 폴더입니다

```console
$ ls -ld /tmp /var/tmp /dev/shm
drwxrwxrwt  2 root root   40 Dec 24 08:55 /dev/shm
drwxrwxrwt 12 root root 4096 Dec 24 09:10 /tmp
drwxrwxrwt  5 root root 4096 Dec 24 08:55 /var/tmp
```

권한이 `rwxrwxrwt`입니다. 모든 사용자가 읽고, 쓰고, 들어갈 수 있다는 뜻입니다. 맨 끝의 `t`는 sticky bit인데, 남이 만든 파일을 지우지 못하게 막을 뿐 새 파일을 만드는 것은 막지 않습니다.

이렇게 열어 둔 데는 이유가 있습니다. 프로그램들이 잠깐 쓸 파일을 둘 공용 자리가 필요하기 때문입니다. 편하자고 열어 둔 문을 공격자도 쓰는 것입니다.

```compare
title: 세 폴더는 조금씩 다릅니다
panels:
  - t: /tmp
    tone: red
    list:
      - 가장 많이 쓰입니다
      - 재부팅하면 비워지는 배포판이 많습니다
  - t: /var/tmp
    tone: orange
    list:
      - 재부팅해도 남습니다
      - 오래 숨겨 둘 때 씁니다
  - t: /dev/shm
    tone: blue
    list:
      - 디스크가 아니라 메모리입니다
      - 전원을 끄면 흔적이 사라집니다
```

## 침입한 뒤 1분 동안 일어나는 일

자동화된 공격은 사람이 손으로 치지 않습니다. 취약점이 통하는 순간 아래 과정이 한 줄짜리 명령으로 끝납니다.

```flow
title: 취약한 웹 앱에서 채굴기까지
dir: down
steps:
  - 취약점으로 명령 실행 | 웹 서버 계정의 권한만 얻습니다
  - t: "`/tmp`에 내려받기"
    d: 쓰기가 되는 폴더라서 고릅니다
    tone: red
  - 실행 권한 주기 | 자기가 만든 파일이라 `chmod +x`가 됩니다
  - t: 실행
    d: 채굴을 시작하거나 바깥 서버와 연결합니다
    tone: red
  - 원본 파일 지우기 | 실행 중인 프로그램은 파일을 지워도 계속 돕니다
```

마지막 단계가 까다롭습니다. 폴더를 열어 봐도 아무것도 없는데 프로그램은 돌고 있습니다. 리눅스에서는 실행 중인 파일을 지우면 이름만 사라지고, 내용은 프로세스가 끝날 때까지 남습니다.

## 어디를 봐야 할까

먼저 세 폴더에서 실행 권한이 붙은 파일을 찾습니다. 임시 폴더에 실행 파일이 있을 이유는 별로 없습니다.

```console
$ sudo find /tmp /var/tmp /dev/shm -type f -perm /111 -ls
  1311  6420 -rwxr-xr-x 1 www-data www-data 6574080 Dec 24 03:12 /tmp/.cache/kworker
```

점으로 시작하는 폴더에 숨기고, `kworker`처럼 커널 스레드와 같은 이름을 붙였습니다. 커널 스레드는 커널 안에서 도는 작업이라 실행 파일이 없습니다. 그러니 이런 파일은 가짜입니다.

다음으로 이 폴더에서 실행됐거나, 실행 파일이 이미 지워진 프로세스를 찾습니다.

```console
$ sudo ls -l /proc/[0-9]*/exe 2>/dev/null | grep -E '/tmp/|/dev/shm/|deleted'
lrwxrwxrwx 1 www-data www-data 0 Dec 24 09:20 /proc/2210/exe -> /dev/shm/.x (deleted)
```

`(deleted)`가 붙었다고 모두 악성은 아닙니다. 패키지를 업데이트한 뒤 재시작하지 않은 서비스도 이렇게 보입니다. 경로가 임시 폴더인지 함께 봅니다.

> [!WARNING]
> 찾았다고 바로 지우거나 재부팅하지 마세요. 어떻게 들어왔는지 알려 줄 증거가 함께 사라집니다. 먼저 서버를 네트워크에서 떼어 놓고 `sudo cp /proc/2210/exe /root/evidence.bin`처럼 실행 파일을 복사해 둡니다.

## 막는 방법

**임시 폴더에서 실행을 막습니다.** 마운트는 디스크나 메모리를 폴더에 연결하는 일입니다. 이때 `noexec` 옵션을 주면 그 안의 파일을 직접 실행할 수 없습니다.

```console
$ /tmp/hello
bash: /tmp/hello: Permission denied
$ bash /tmp/hello.sh
안녕하세요
```

두 번째 명령에서 보듯 완벽한 방법은 아닙니다. `bash`나 `python3`에 파일을 읽혀 실행하면 막히지 않습니다. 그래도 내려받은 실행 파일을 바로 돌리는 자동 공격은 여기서 많이 멈춥니다. 설치 과정에서 `/tmp`를 쓰는 프로그램도 있으니 시험 서버에서 먼저 확인합니다.

**서비스마다 자기만의 `/tmp`를 줍니다.** systemd 유닛에 `PrivateTmp=yes`를 넣으면 해당 서비스는 전용 폴더를 `/tmp`와 `/var/tmp`로 씁니다. 다른 서비스의 임시 파일을 엿보거나 바꿔치기할 수 없습니다.

**컨테이너는 읽기 전용으로 띄웁니다.** 쿠버네티스라면 `readOnlyRootFilesystem: true`로 설정합니다. 꼭 필요한 폴더만 `emptyDir`로 붙입니다. `emptyDir`는 파드가 사라지면 함께 지워지는 빈 폴더입니다.

그래도 가장 효과가 큰 것은 처음 들어온 구멍을 막는 일입니다. `/tmp`의 파일을 지워도 취약점이 그대로면 같은 파일이 다시 생길 수 있습니다.
