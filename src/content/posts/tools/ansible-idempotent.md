---
title: "열 번 실행해도 결과가 같은 설정 자동화"
description: "같은 설정이 두 줄씩 쌓이는 이유를 살펴보고 Ansible로 파일과 서비스를 원하는 상태로 맞춥니다."
category: tools
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "같은 작업을 몇 번 반복해도 한 번 했을 때와 결과가 같으면 멱등성이 있다고 합니다."
  - "Ansible의 패키지나 파일 모듈은 지금 상태와 원하는 상태를 비교합니다. 모든 작업이 성공하고 아무것도 바꾸지 않았다면 실행 요약에 changed=0이 찍힙니다."
tags: [Ansible, 멱등성, 셸 스크립트, 플레이북, Nginx]
needs: [first-commands]
next: [terraform-state, reconcile-loop]
sources:
  - { t: "Ansible 플레이북과 멱등성", u: "https://docs.ansible.com/projects/ansible/latest/playbook_guide/playbooks_intro.html" }
  - { t: "Ansible apt 모듈과 서비스 자동 시작", u: "https://docs.ansible.com/projects/ansible/latest/collections/ansible/builtin/apt_module.html" }
  - { t: "Ansible 핸들러 실행 순서", u: "https://docs.ansible.com/projects/ansible/latest/playbook_guide/playbooks_handlers.html" }
  - { t: "Ansible Lint의 변경 여부 판정 규칙", u: "https://docs.ansible.com/projects/lint/rules/no-changed-when/" }
  - { t: "HashiCorp가 설명하는 Terraform 상태의 역할", u: "https://developer.hashicorp.com/terraform/language/state/purpose" }
---

서버에 설정 한 줄을 넣는 셸 스크립트가 있습니다. 어제 어디까지 했는지 기억이 안 나서 한 번 더 돌렸습니다. 파일을 열어 보니 같은 줄이 두 번 들어 있습니다.

```console
$ cat setup.sh
echo 'server_tokens off;' >> tokens.conf
$ bash setup.sh
$ bash setup.sh
$ cat tokens.conf
server_tokens off;
server_tokens off;
```

웹 서버 Nginx가 응답에 버전 번호를 싣지 않게 하는 설정입니다. 오른쪽에 붙은 `>>`는 파일 끝에 한 줄을 덧붙입니다. 바로 위에 같은 줄이 있어도 또 씁니다.

## 이미 두 줄이면 어떻게 할까요

스크립트를 고쳐서 같은 줄이 없을 때만 덧붙이기로 합니다. 파일에 이미 같은 줄이 두 번 들어 있다면 한 줄만 남을까요?

```compare
title: 설정이 두 줄인 파일에 다시 실행하면
panels:
  - t: 없을 때만 추가
    tone: orange
    steps:
      - 같은 줄 검색 | 첫 줄에서 찾음
      - 추가 생략 | 두 번째 줄도 그대로 남음
    code: |
      server_tokens off;
      server_tokens off;
  - t: 파일 전체 관리
    tone: green
    steps:
      - 내용 비교 | 원하는 파일보다 한 줄 많음
      - 파일 교체 | 정해 둔 한 줄만 남음
    code: |
      server_tokens off;
```

두 방법 모두 그다음부터는 몇 번을 돌려도 결과가 같습니다. 같은 작업을 몇 번 반복해도 한 번 했을 때와 결과가 같으면 **멱등성**이 있다고 합니다. 두 줄을 그대로 두는 방법에도 멱등성이 있습니다.

그런데 이 설정이 두 번 나오면 Nginx는 중복 오류를 내고 시작하지 않습니다. 중복까지 없애려면 파일에 어떤 내용이 들어가야 하는지 정해 줘야 합니다.

## 파일에 들어갈 내용을 통째로 적습니다

Ansible은 서버 설정을 자동으로 맞춰 주는 도구입니다. 원격 리눅스 서버에는 보통 SSH로 접속합니다. 서버마다 Ansible 명령을 기다리는 프로그램을 따로 띄울 필요가 없습니다. 이런 프로그램을 에이전트라고 합니다.

Ansible에서 패키지 설치나 파일 복사를 맡는 코드를 모듈이라고 합니다. 여러 작업을 순서대로 적은 파일은 플레이북이라고 부릅니다. 아래 플레이북을 `web.yml`로 저장합니다.

```yaml
- hosts: localhost
  connection: local
  gather_facts: false
  tasks:
    - name: Nginx 설치
      ansible.builtin.apt:
        name: nginx
        state: present
        policy_rc_d: 101

    - name: 버전 표시 설정
      ansible.builtin.copy:
        dest: /etc/nginx/conf.d/tokens.conf
        content: "server_tokens off;\n"
        mode: "0644"

    - name: Nginx 시작
      ansible.builtin.service:
        name: nginx
        state: started
```

`present`는 패키지가 설치돼 있어야 한다는 뜻입니다. 설치 도중 Nginx가 먼저 뜨지 않도록 `policy_rc_d: 101`을 줬습니다. 그래야 설정 파일을 쓴 뒤에 처음으로 Nginx를 켤 수 있습니다.

`copy`의 `content`가 파일에 들어갈 내용 전부입니다. 그래서 이 설정만 담을 파일을 따로 뒀습니다. 여러 사람이 고치는 공용 파일을 지정하면 다른 설정까지 지워질 수 있습니다.

마지막 줄의 `started`는 Nginx가 실행 중이어야 한다는 뜻입니다. 이미 떠 있으면 그대로 둡니다.

## 두 번째에도 세 작업을 다 확인합니다

도커로 새 데비안 12 컨테이너를 띄워 봅니다. 데비안 13의 기본 `nginx.conf`에는 이미 `server_tokens off;`가 있습니다. 그래서 데비안 13에서 위 플레이북을 그대로 실행하면 중복 오류로 멈춥니다.

`web.yml`을 저장한 폴더에서 다음 명령을 실행합니다.

```bash
docker run --rm -it -v "$PWD/web.yml:/web.yml:ro" debian:bookworm-slim bash
```

컨테이너 안에서 관리자 권한으로 Ansible 실행 도구인 `ansible-core`를 설치합니다. 이번에는 SSH로 다른 서버에 접속할 필요가 없습니다. `localhost`와 `connection: local`을 적었으니 이 컨테이너 안에서 작업합니다.

```bash
apt-get update
apt-get install -y ansible-core python3-apt procps
ansible-playbook /web.yml
ansible-playbook /web.yml
```

마지막에 나오는 `PLAY RECAP`은 서버별 실행 요약입니다. 처음에 세 작업이 모두 상태를 바꾸고 그 뒤로 아무도 손대지 않았다면 요약은 다음과 같습니다. 앞의 두 항목만 남긴 예시입니다.

```text
localhost : ok=3    changed=3    ...
localhost : ok=3    changed=0    ...
```

위가 첫 실행이고 아래가 두 번째입니다. `ok`는 성공한 작업 수입니다. 그중 변경이 있었다고 보고한 작업 수가 `changed`입니다. 두 번째에도 **성공한 작업은 세 개**입니다.

이번에는 Nginx만 꺼 두면 어떨까요? 다음 실행에서 패키지와 파일은 그대로 두고 Nginx만 다시 켭니다. 이때는 `changed=1`입니다.

## 설정이 바뀔 때만 다시 띄우려면

파일을 고쳐도 실행 중인 Nginx는 예전 설정을 그대로 씁니다. 그렇다고 `started`를 `restarted`로 바꾸면 매번 재시작합니다.

핸들러는 다른 작업이 변경을 알릴 때만 실행하는 작업입니다. 위 플레이북에서 `ansible.builtin.copy:` 바로 위에 `notify: Nginx 재시작`을 넣습니다. 두 줄의 들여쓰기를 맞춥니다. 맨 아래에는 `tasks:`와 나란히 `handlers:`를 추가합니다.

```yaml
  handlers:
    - name: Nginx 재시작
      ansible.builtin.service:
        name: nginx
        state: restarted
```

```seq
title: 설정 파일 두 개를 한꺼번에 고치면
actors: [파일 작업, 핸들러, Nginx]
msgs:
  - { from: 파일 작업, to: 핸들러, t: 첫 파일 변경, d: 재시작 예약 }
  - { from: 파일 작업, to: 핸들러, t: 둘째 파일 변경, d: 같은 예약이 이미 있음 }
  - { gap: 일반 작업이 모두 끝남 }
  - { from: 핸들러, to: Nginx, t: 한 번만 재시작, tone: green }
```

컨테이너 안에서 같은 설정을 일부러 한 줄 더 넣어 봅니다. 그런 다음 플레이북을 적용하기 전에 어느 줄이 빠질지 확인합니다.

```bash
echo 'server_tokens off;' >> /etc/nginx/conf.d/tokens.conf
ansible-playbook /web.yml --check --diff
```

`--check`는 무엇이 바뀔지 미리 계산하고 `--diff`는 파일에서 어느 부분이 바뀔지 보여 줍니다. 각 옵션을 지원하는 모듈만 결과를 보여 줍니다. 실제로 중복을 없애려면 두 옵션을 빼고 다시 실행합니다.

## 셸 명령을 그대로 넣으면 어떻게 될까요

`shell`은 셸을 거쳐 명령을 실행하고 `command`는 프로그램을 직접 실행합니다. 둘 다 명령이 남겨야 할 결과까지는 모릅니다. 처음의 `>>` 명령을 `shell`로 옮겨도 줄은 계속 늘어납니다.

파일을 처음 한 번만 만들 때는 `creates`에 경로를 적습니다. 그 파일이 있으면 명령을 건너뜁니다. 파일 안의 틀린 줄까지 고쳐야 한다면 앞에서 쓴 `copy`가 맞습니다.

> [!WARNING]
> `changed_when`은 변경이 있었다고 보고할 조건입니다. `changed_when: false`를 붙이면 줄은 계속 늘어나는데 실행 요약에는 `changed=0`이 찍힐 수 있습니다.

## Terraform도 원하는 상태를 적습니다

Terraform은 가상 서버 같은 인프라를 관리하는 도구입니다. 가상 서버를 만들면 설정에 적은 이름과 실제 서버의 식별자를 상태 파일에 함께 기록합니다. 다음 실행 때 어느 서버를 고칠지 찾는 데 씁니다.

그 서버 안에 Nginx가 설치돼 있는지는 Ansible의 패키지 모듈이 서버에 직접 물어봅니다. 누군가 패키지를 지웠다면 지난번 실행 기록이 없어도 다시 설치할 수 있습니다.
