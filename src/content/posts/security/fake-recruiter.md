---
title: "채용 과제를 실행했더니 회사 서버까지 뚫린 사고"
description: "1Password 개발자가 개인 PC에서 푼 코딩 과제가 어떻게 회사 서버의 고객 정보 유출로 이어졌을까요?"
category: security
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "1Password는 공격자가 개인 PC에서 SSH 연결을 이용해 회사 PC로 들어가 GitHub 토큰을 훔친 것으로 봅니다."
  - "공격자가 검토받지 않은 코드에 배포 태그를 붙이자 회사의 자동 배포 프로그램이 그 코드를 서버에 올렸습니다."
  - "채용 과제는 회사 자원에 접근할 수 없는 환경에서 풀고, 검토를 마친 코드를 배포할 때만 해당 저장소의 권한을 작업별로 줍니다."
tags: [1Password, 채용 사기, SSH, GitHub, 배포 태그]
needs: []
next: [npm-whitespace, agent-terminal]
sources:
  - { t: "1Password, 11월 25일 사고 공지", u: "https://1password.com/blog/update-on-nov-2026-security-incident" }
  - { t: "1Password, 12월 17일 원인 조사와 후속 조치", u: "https://1password.com/blog/security-incident-root-cause-remediation-nov-2026" }
  - { t: "Git, git tag의 --merged와 --no-merged", u: "https://git-scm.com/docs/git-tag" }
  - { t: "GitHub, 브랜치와 태그에 적용할 수 있는 규칙", u: "https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets" }
  - { t: "Unit 42, 개발자를 노린 가짜 면접 사례", u: "https://unit42.paloaltonetworks.com/two-campaigns-by-north-korea-bad-actors-target-job-hunters/" }
---

비밀번호 관리 서비스 1Password의 개발자에게 채용 제안이 왔습니다. 채용 담당자라는 사람이 면접을 보면서 코딩 과제를 풀어 달라고 했습니다. 개발자는 개인 PC에 코드를 내려받아 과제를 풀었습니다. 닷새 뒤, 공격자가 회사 서버에서 고객 정보를 빼냈습니다.

## 과제는 개인 PC에서 풀었는데 회사 PC에는 어떻게 들어갔을까

과제에 악성 코드가 섞여 있었습니다. 그런데 개인 PC는 회사 리눅스 PC와 SSH로 연결돼 있었습니다. SSH는 다른 컴퓨터에 원격으로 접속해 명령을 내릴 때 씁니다.

1Password는 공격자가 이 연결을 이용해 회사 PC에 들어간 것으로 봅니다. 공격자는 회사 PC에서 개발자의 업무용 GitHub **토큰**을 훔쳤습니다. 토큰은 프로그램이 사용자를 대신해 요청을 보낼 때 내미는 인증 정보입니다. 공격자는 이 토큰으로 회사의 비공개 저장소에서 소스 코드를 내려받았습니다.

```timeline
title: 2026년 가짜 면접부터 원인 보고서 공개까지
events:
  - at: 11월 14일
    t: 가짜 면접
    d: 개인 PC에서 과제 실행
  - at: 11월 14~17일
    t: GitHub 토큰 탈취
    d: SSH로 회사 PC에 침입한 것으로 추정
    tone: orange
  - at: 11월 17일
    t: 소스 코드 유출
    d: 비공개 저장소에서 코드 복사
  - at: 11월 19일
    t: 악성 코드 배포
    d: 미국 서비스에서 일부 고객 기록 유출
    tone: red
  - at: 배포 24분 뒤
    t: 이전 버전 복구
    tone: green
  - at: 11월 25일
    t: 사고 공개
  - at: 12월 17일
    t: 원인 보고서 공개
```

미국 서비스에서 일부 고객의 이름과 이메일 주소, 계정 생성 시각이 유출됐습니다. 일부 초대 메일과 계정 복구 메일에 쓰인 토큰도 포함됐습니다.

1Password는 고객의 비밀번호 등을 암호화해 보관하는 공간을 금고라고 부릅니다. 회사가 접속 기록을 조사한 결과, 공격자가 금고에 접근하거나 내용을 내려받은 흔적은 없었습니다.

## 동료가 코드를 검토하는 단계는 어떻게 통과했을까

공격자는 검토를 건너뛰었습니다. 당시 1Password에서는 코드에 배포용 태그를 붙이면 자동으로 배포가 시작됐습니다. Git에서 코드의 변경 이력을 기록하는 단위를 커밋이라고 합니다. 커밋에 버전 이름을 붙일 때 태그를 씁니다.

Git에서 작업을 여러 갈래로 나눌 때 각 갈래를 브랜치라고 합니다. 동료가 승인한 변경만 `main` 브랜치에 합칠 수 있는 팀을 예로 듭니다. `main`에서 `work` 브랜치를 만들어 커밋을 하나 더 남겼습니다.

```flow
title: 두 브랜치와 태그가 가리키는 커밋
steps:
  - t: 커밋 A
    d: main과 v1.0이 가리킵니다
    next: work에서 작업
  - t: 커밋 B
    d: work와 v1.1이 가리킵니다
    tone: orange
```

`--allow-empty`를 쓰면 파일을 바꾸지 않고도 커밋을 남길 수 있습니다. Git 2.28 이상이 설치된 내 PC에서 새 Bash 창을 엽니다. 아래 명령으로 임시 폴더에 승인 규칙 없이 커밋 이력만 만듭니다.

```bash
work=$(mktemp -d) && cd "$work" &&
git init -q -b main &&
git config --local user.name app &&
git config --local user.email app@example.com &&
git commit -q --allow-empty -m A &&
git tag v1.0 &&
git switch -q -c work &&
git commit -q --allow-empty -m B &&
git tag v1.1
```

내 PC의 같은 폴더에서 태그 목록을 확인합니다. 아래 출력은 Git 공식 문서의 형식을 따른 예시입니다.

```console
$ git tag
v1.0
v1.1
$ git tag --no-merged main
v1.1
```

두 번째 명령은 `main` 이력에 없는 커밋을 가리키는 태그만 보여 줍니다. `main`이 가리키는 A에서 부모 커밋을 따라가도 그 뒤에 만든 B에는 닿지 않습니다. 그래서 B에 붙인 **`v1.1`만 남았습니다.**

```compare
title: 같은 v1.1 태그를 보고 배포 여부를 결정하는 두 방식
panels:
  - t: 태그 이름만 확인
    tone: red
    steps:
      - v1.1 | 배포용 이름과 일치
      - 배포 시작 | 커밋 B를 서버에 배포
  - t: 변경 이력도 확인
    tone: green
    steps:
      - v1.1 | 배포용 이름과 일치
      - 배포 중단 | 커밋 B가 main 이력에 없음
foot: 두 경우 모두 동료가 승인한 변경만 main에 합칠 수 있다고 가정합니다.
```

다만 `git tag --no-merged`는 **검토나 승인 기록을 확인하지 않습니다.** 내 PC의 같은 임시 저장소에서 승인 절차 없이 `work`를 `main`에 합쳐 봅니다. 출력은 Git 공식 문서의 형식을 따른 예시입니다.

```console
$ git switch -q main
$ git merge -q --ff-only work
$ git tag --no-merged main
$ git tag --merged main
v1.0
v1.1
```

이제 `--no-merged`로는 아무것도 나오지 않습니다. 반대로 `--merged`로 보면 두 태그가 다 나옵니다. 아무도 검토하지 않았지만 B가 `main` 이력에 들어갔기 때문입니다.

1Password 사고에서 공격자는 훔친 토큰으로 악성 코드를 저장소에 올렸습니다. 검토를 받지 않고도 그 코드에 배포 태그를 붙일 수 있었습니다. 회사의 자동 배포 프로그램이 이 코드를 고객 요청을 처리하는 서버에 올렸습니다. 공격자는 이 서버를 이용해 고객 기록을 내려받았습니다.

## 면접관이 건넨 예제 프로그램도 조심합니다

면접관이 지원자에게 예제 프로그램을 고쳐 달라고 합니다. 어디가 잘못됐는지 보려면 일단 실행해 보는 게 자연스럽습니다. 게다가 개발자의 컴퓨터에는 회사 저장소에 코드를 올릴 때 쓰는 토큰이 남아 있을 수 있습니다. 공격자가 그 토큰을 손에 넣으면 토큰에 허용된 범위에서 코드를 올릴 수 있습니다.

보안 연구팀 Unit 42는 2023년에도 이런 수법을 관찰했습니다. 연구팀이 Contagious Interview라고 이름 붙인 사례입니다. 공격자는 면접 중에 개발자가 GitHub에서 악성 코드가 든 프로그램을 내려받아 설치하도록 유도했습니다.

## 과제를 풀기 전에 어디까지 연결돼 있는지 봅니다

과제는 끝나면 통째로 지울 수 있는 가상 머신(VM)에서 풉니다. 가상 머신은 내 컴퓨터 안에 따로 만든 컴퓨터입니다. 클라우드에 새 개발 환경을 만들어 써도 됩니다. 어느 쪽이든 회사 내부망에 연결하지 않습니다. 회사 계정으로 로그인하지 않고, 평소 쓰는 홈 폴더도 공유하지 않습니다.

업무와 개인 용도로 쓰는 기기를 나눕니다. 개인 PC에서 회사 PC에 원격으로 접속할 수 있는지도 세 곳에서 확인합니다. 리눅스 회사 PC에서는 `sudo ss -tlnp 'sport = :22'`로 22번 포트에서 접속을 기다리는 프로그램이 있는지 봅니다. macOS라면 시스템 설정의 공유 화면에서 원격 로그인이 꺼져 있는지 봅니다. 회사 PC의 `~/.ssh/authorized_keys`에 개인 PC의 공개 키가 있는지, 개인 PC의 `~/.ssh/config`에 회사 PC가 등록돼 있는지도 봅니다.

1Password는 사고 뒤 회사 PC가 외부에서 들어오는 원격 접속을 받지 못하게 막았습니다.

## 배포 태그와 배포 권한을 따로 관리합니다

1Password는 사고 뒤 지정한 자동화 프로그램만 배포 태그를 만들 수 있게 했습니다. 담당자가 변경 내용을 검토하고 승인해야 코드를 합치고 태그를 붙일 수 있습니다.

사고 당시 공격자의 브랜치는 아직 검토를 거치지 않았습니다. 그런데도 그 브랜치에서 실행한 자동화 작업은 저장소에 보관한 비밀 정보를 읽을 수 있었습니다. 이제 1Password는 검토를 마친 코드를 배포할 때만 작업별로 인증 정보를 발급합니다. 그 권한도 배포에 필요한 저장소 한 곳으로 제한합니다.

GitHub에서는 동료의 승인이 있어야 `main`에 합칠 수 있도록 브랜치 규칙을 설정합니다. 승인 뒤 내용이 바뀌면 다시 검토받게 합니다. 태그 규칙으로는 배포 프로그램만 배포 태그를 만들거나 바꿀 수 있게 합니다. 이 프로그램은 승인받아 `main`에 합친 커밋에만 태그를 붙입니다.

앞의 예에서 B를 아직 검토하지 않았다면 `main`에 합칠 수 없습니다. 개발자가 직접 `work`의 B에 `v1.1`을 붙여도 GitHub가 그 배포 태그를 받아들이지 않습니다.

> [!WARNING]
> 배포 태그를 보호해도 테스트 작업이 배포용 토큰을 읽을 수 있다면 토큰이 샐 수 있습니다. 테스트만 하는 작업에는 배포용 토큰을 주지 않습니다.
