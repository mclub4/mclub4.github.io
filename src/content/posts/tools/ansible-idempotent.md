---
title: "열 번 실행해도 결과가 같은 설정 자동화"
description: "같은 설정이 두 번 들어가는 이유를 살펴보고 Ansible로 파일과 서비스를 원하는 상태로 맞춥니다."
category: tools
level: 1
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "같은 작업을 몇 번 반복해도 한 번 했을 때와 결과가 같으면 멱등성이 있다고 합니다."
  - "Ansible의 copy 모듈로 전용 파일에 넣을 내용을 한 줄로 정하면 중복된 줄도 없어집니다."
  - "changed=0은 변경을 보고한 작업이 없다는 뜻이므로 설정을 적용한 뒤에는 Nginx 응답도 확인합니다."
tags: [Ansible, 멱등성, 셸 스크립트, 플레이북, Nginx]
needs: [first-commands]
next: [terraform-state, reconcile-loop, argo-cd-gitops]
sources:
  - { t: "Ansible 플레이북과 멱등성", u: "https://docs.ansible.com/projects/ansible/latest/playbook_guide/playbooks_intro.html" }
  - { t: "Ansible apt 모듈과 서비스 자동 시작", u: "https://docs.ansible.com/projects/ansible/latest/collections/ansible/builtin/apt_module.html" }
  - { t: "Ansible 핸들러 실행 순서", u: "https://docs.ansible.com/projects/ansible/latest/playbook_guide/playbooks_handlers.html" }
  - { t: "Nginx 설정 검사와 명령행 옵션", u: "https://nginx.org/en/docs/switches.html" }
  - { t: "Nginx 응답의 버전 표시 설정", u: "https://nginx.org/en/docs/http/ngx_http_core_module.html#server_tokens" }
---

서버 설정 파일에 한 줄을 덧붙이는 셸 스크립트가 있습니다. 어제 어디까지 했는지 기억이 안 나서 한 번 더 돌렸습니다. 파일을 열어 보니 같은 줄이 두 번 들어 있습니다.

내 PC에서 Bash로 빈 작업 폴더를 만들고 `setup.sh`를 씁니다. 폴더 생성이나 이동에 실패하면 멈춥니다.

```bash
work=$(mktemp -d) && cd "$work" && pwd &&
cat > setup.sh <<'EOF'
echo 'server_tokens off;' >> tokens.conf
EOF
```

내 PC에서 두 번 실행합니다. [bash(1)](https://man7.org/linux/man-pages/man1/bash.1.html)의 `>>` 설명대로 결과를 적은 예시입니다.

```console
$ bash setup.sh
$ bash setup.sh
$ cat tokens.conf
server_tokens off;
server_tokens off;
```

웹 서버 Nginx의 응답에서 버전 번호를 숨기는 설정입니다. `>>`는 같은 줄이 있어도 파일 끝에 또 덧붙입니다.

## 이미 두 줄이면 어떻게 할까요

같은 줄이 없을 때만 덧붙이도록 고쳐도 이미 들어간 두 줄은 그대로 남습니다.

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

같은 작업을 몇 번 반복해도 한 번 했을 때와 결과가 같으면 **멱등성**이 있다고 합니다. 두 줄을 그대로 두는 방법에도 멱등성이 있습니다.

그런데 같은 `http` 블록에 `server_tokens`가 두 번 나오면 Nginx는 중복 오류를 내고 시작하지 않습니다.

## 파일에 들어갈 내용을 통째로 적습니다

Ansible은 서버 설정을 자동으로 맞춰 주는 도구입니다. 패키지 설치나 파일 복사를 맡는 코드를 모듈이라고 합니다. 여러 작업을 순서대로 적은 파일은 플레이북이라고 부릅니다.

내 PC에서 `pwd`로 확인한 폴더에 아래 내용을 `web.yml`로 저장합니다.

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

    - name: 전체 설정 검사
      ansible.builtin.command: nginx -t
      changed_when: false

    - name: Nginx 시작
      ansible.builtin.service:
        name: nginx
        state: started
```

`present`는 패키지가 설치돼 있어야 한다는 뜻입니다. 설치 도중 Nginx가 먼저 뜨지 않도록 `policy_rc_d: 101`을 줬습니다.

`copy`의 `content`가 파일에 들어갈 내용 전부입니다. 공용 파일을 지정하면 다른 설정까지 지워질 수 있어 전용 파일을 씁니다.

`nginx -t`는 전체 설정의 문법을 검사하고 설정에 나온 파일을 열어 봅니다. 검사 작업은 `changed_when: false`로 변경을 보고하지 않게 합니다. 실패하면 여기서 멈춥니다.

`started`로 지정하면 Nginx가 꺼져 있을 때만 켭니다.

## 깨끗한 컨테이너에서 두 번 실행합니다

데비안 12의 Nginx는 `http` 블록에서 `/etc/nginx/conf.d/*.conf`를 읽습니다. 기본 설정에 있는 `server_tokens off;`는 주석입니다.

내 PC의 작업 폴더에서 도커로 새 데비안 12 컨테이너를 띄웁니다.

```bash
docker run --rm -it -v "$PWD:/work:ro" debian:bookworm-slim bash
```

내 PC의 작업 폴더가 `/work`에 읽기 전용(`ro`)으로 연결됩니다. `connection: local`은 Ansible을 실행한 곳에서 작업하라는 뜻입니다.

컨테이너 안에서 관리자로 Ansible과 `curl` 등을 설치합니다.

```bash
apt-get update && apt-get install -y ansible-core python3-apt procps curl
```

컨테이너 안에서 플레이북을 두 번 실행합니다. Ansible 실행 요약(`PLAY RECAP`) 형식을 따른 예시입니다.

```console
$ ansible-playbook /work/web.yml
...
localhost : ok=4    changed=3    ...
$ ansible-playbook /work/web.yml
...
localhost : ok=4    changed=0    ...
```

`ok`는 성공한 작업 수이고 `changed`는 그중 변경을 보고한 작업 수입니다. 처음에는 설치, 파일 작성, 서비스 시작까지 세 작업이 상태를 바꿉니다. 그대로 다시 실행하면 **네 작업이 성공**하고 변경은 없습니다.

컨테이너 안에서 `curl -I`로 응답의 부가 정보인 헤더를 봅니다. Nginx 문서의 [`server_tokens` 설명](https://nginx.org/en/docs/http/ngx_http_core_module.html#server_tokens)을 따른 예시입니다.

```console
$ curl -sSI http://localhost/ | grep -E '^(Server|X-Example):'
Server: nginx
```

`Server`에는 이름만 남고 버전 번호는 없습니다. `X-Example`은 아직 없습니다.

## 셸 명령을 그대로 넣으면 어떻게 될까요

`shell`은 셸을 거쳐 명령을 실행하고 `command`는 프로그램을 직접 실행합니다. 처음의 `>>` 명령을 `shell`로 옮겨도 줄은 계속 늘어납니다.

`creates`에 적은 파일이 있으면 명령을 건너뜁니다. 중복까지 없애려면 `copy`가 맞습니다.

> [!WARNING]
> 줄을 덧붙이는 작업에 `changed_when: false`를 붙여도 명령은 실행됩니다. 줄은 계속 늘어나는데 실행 요약에는 `changed=0`이 찍힐 수 있습니다.

## 설정이 바뀔 때만 다시 띄우려면

파일을 고쳐도 실행 중인 Nginx는 예전 설정을 그대로 씁니다. 그렇다고 `started`를 `restarted`로 바꾸면 매번 재시작합니다.

핸들러는 다른 작업이 `notify`로 변경을 알릴 때만 실행하는 작업입니다.

컨테이너는 그대로 두고 내 PC에서 `web.yml`을 엽니다. `버전 표시 설정`을 아래 두 작업으로 바꿉니다. 두 번째 파일은 응답에 `X-Example` 헤더를 추가합니다.

```yaml
    - name: 버전 표시 설정
      ansible.builtin.copy:
        dest: /etc/nginx/conf.d/tokens.conf
        content: "server_tokens off;\n"
        mode: "0644"
      notify: Nginx 재시작

    - name: 응답 헤더 추가
      ansible.builtin.copy:
        dest: /etc/nginx/conf.d/header.conf
        content: "add_header X-Example ready always;\n"
        mode: "0644"
      notify: Nginx 재시작
```

검사와 시작 작업은 그대로 둡니다. 맨 아래에 `tasks:`와 들여쓰기를 맞춰 `handlers:`를 추가하고 저장합니다.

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
  - { from: 파일 작업, to: 핸들러, t: tokens.conf 수정, d: 재시작 예약 }
  - { from: 파일 작업, to: 핸들러, t: header.conf 생성, d: 같은 예약이 이미 있음 }
  - { gap: 전체 설정 검사와 시작 작업이 모두 성공 }
  - { from: 핸들러, to: Nginx, t: 한 번만 재시작, tone: green }
```

Ansible은 기본적으로 `nginx -t`가 실패하면 예약한 핸들러도 실행하지 않습니다. 이미 쓴 파일은 그대로 남습니다. `web.yml`에서 틀린 내용을 고치면 그 파일이 다시 `changed`가 되어 재시작이 예약됩니다. 오류를 Ansible 밖에서 고쳤다면 두 파일 모두 `changed`가 아니어서 재시작이 예약되지 않습니다. 이때는 `curl`로 새 설정이 적용됐는지 확인합니다.

컨테이너 안에서 `notify` 두 줄을 확인하고 처음 만든 스크립트로 중복을 만듭니다. `pwd`가 `/etc/nginx/conf.d`를 보여 주지 않으면 여기서 멈춥니다. Bash와 `grep`, `cat` 매뉴얼을 따른 예시입니다.

```console
$ grep 'notify:' /work/web.yml
      notify: Nginx 재시작
      notify: Nginx 재시작
$ cd /etc/nginx/conf.d && pwd
/etc/nginx/conf.d
$ bash /work/setup.sh
$ cat tokens.conf
server_tokens off;
server_tokens off;
```

컨테이너 안에서 두 파일의 변경 내용을 미리 봅니다. 이때는 `command`로 적은 `nginx -t`를 건너뜁니다.

```bash
ansible-playbook /work/web.yml --check --diff
```

컨테이너 안에서 두 옵션을 빼고 적용합니다. Ansible과 Nginx 소스 코드, `cat`과 `curl` 매뉴얼을 따른 예시입니다.

```console
$ ansible-playbook /work/web.yml
...
TASK [버전 표시 설정] ...
changed: [localhost]
TASK [응답 헤더 추가] ...
changed: [localhost]
TASK [전체 설정 검사] ...
ok: [localhost]
TASK [Nginx 시작] ...
ok: [localhost]
RUNNING HANDLER [Nginx 재시작] ...
changed: [localhost]
...
$ cat tokens.conf
server_tokens off;
$ curl -sSI http://localhost/ | grep -E '^(Server|X-Example):'
Server: nginx
X-Example: ready
```

두 파일이 바뀌었지만 `RUNNING HANDLER`는 한 번만 나옵니다. 설정은 한 줄만 남고 응답에는 새 헤더가 보입니다.

컨테이너 안에서 그대로 한 번 더 실행합니다. Ansible 실행 요약 형식을 따른 예시입니다.

```console
$ ansible-playbook /work/web.yml
...
localhost : ok=5    changed=0    ...
```

파일 작업이 하나 늘어 일반 작업은 다섯 개입니다. 이번에는 두 파일 모두 그대로라서 재시작하지 않습니다.
