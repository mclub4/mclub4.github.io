---
title: "Git에 비밀값을 올렸다면 지우기보다 먼저 할 일"
description: "커밋을 지워도 클론, 포크, PR 화면에 비밀값이 남을 수 있습니다. 키를 먼저 폐기하거나 교체하고 사용 기록을 본 뒤, 꼭 필요할 때만 기록을 고쳐 씁니다."
category: security
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "기록을 고쳐 강제로 푸시해도 이미 받은 클론과 포크, 커밋 해시로 여는 화면, 풀 리퀘스트(PR)가 참조하는 커밋에는 비밀값이 남을 수 있습니다."
  - "먼저 유출된 키를 폐기하거나 교체합니다. 그다음 서비스 로그에서 해당 키를 언제 어디서 썼는지 확인합니다. GitHub 문서는 폐기한 비밀값이라면 대개 기록을 고칠 필요가 없다고 말합니다."
  - "개인정보처럼 바꿀 수 없는 값만 git filter-repo로 기록에서 지웁니다. GitHub 지원팀에는 남은 PR 참조와 캐시를 지워 달라고 요청합니다."
tags: [비밀값 유출, git filter-repo, 비밀값 검사, 푸시 보호, 키 교체]
needs: [git-is-snapshots]
next: [vault-dynamic-secrets, fake-recruiter, rotation-order]
sources:
  - { t: "GitHub 문서: 저장소에서 민감한 데이터 지우기", u: "https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository" }
  - { t: "GitHub 문서: 푸시 보호", u: "https://docs.github.com/en/code-security/concepts/secret-security/push-protection" }
  - { t: "GitHub 문서: 비밀값 검사", u: "https://docs.github.com/en/code-security/concepts/secret-security/secret-scanning" }
  - { t: "git-filter-repo v2.47.0 매뉴얼, Sensitive Data Removals", u: "https://github.com/newren/git-filter-repo/blob/v2.47.0/Documentation/git-filter-repo.txt" }
  - { t: "AWS IAM 사용 설명서: 액세스 키 교체", u: "https://docs.aws.amazon.com/IAM/latest/UserGuide/id-credentials-access-keys-update.html" }
---

AWS 액세스 키가 든 `.env` 파일을 실수로 공개 저장소에 푸시했습니다. 옆자리 동료가 "커밋을 지우고 강제 푸시하면 되지 않아요?"라고 묻습니다.

## 강제 푸시로는 다른 사람의 사본을 지울 수 없습니다

Git은 커밋할 때마다 프로젝트 상태를 [스냅샷](/posts/git-is-snapshots/)으로 기록합니다. 기록을 고쳐 강제로 푸시하면 GitHub의 해당 브랜치는 새 커밋을 가리킵니다. [GitHub 문서](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository)는 이전 커밋이 어디에 남을 수 있는지 설명합니다.

PC에 복제한 저장소를 클론, GitHub에서 원본을 따로 복제한 저장소를 포크라고 합니다. 커밋 식별자(해시)로 여는 화면에도 키가 남을 수 있습니다. 코드 변경을 제안하는 풀 리퀘스트(PR)도 마찬가지입니다.

```tree
title: 강제 푸시 뒤에도 옛 커밋이 남는 곳
root:
  t: 키가 든 커밋
  tone: red
  children:
    - { t: 다른 사람의 클론, d: 다음 푸시 때 되돌아올 수 있음 }
    - { t: 포크, d: 포크 주인이 지워야 함 }
    - { t: 커밋 해시 주소, d: GitHub의 캐시된 화면 }
    - { t: PR, d: "refs/pull/번호/head가 가리킴" }
```

이전 클론을 가진 사람은 두 기록을 비교해 어느 파일에서 키를 지웠는지 쉽게 알 수 있습니다.

공개 저장소에서 누가 키를 복사해 갔는지 일일이 알 수는 없습니다. 그래서 GitHub 문서와 [git-filter-repo 매뉴얼](https://github.com/newren/git-filter-repo/blob/v2.47.0/Documentation/git-filter-repo.txt)은 **유출된 키부터 폐기하거나 교체하라고** 권합니다. 폐기한 키로는 더 이상 접근할 수 없으므로 대개 Git 기록을 고칠 필요가 없습니다.

```flow
title: 유출을 알게 된 뒤의 순서
steps:
  - t: 폐기와 재발급
    d: 새 키를 배포하고 옛 키를 끕니다
    tone: ink
  - t: 사용 기록 확인
    d: 키가 쓰인 시각과 요청을 봅니다
    tone: blue
  - t: 기록 지우기
    d: 바꿀 수 없는 값일 때만 합니다
    tone: orange
  - t: 재발 막기
    d: 푸시 보호를 켭니다
    tone: green
```

## 앱에서 쓰는 키를 교체합니다

AWS에서 사용자와 권한을 관리하는 서비스가 IAM입니다. IAM 사용자의 키를 앱 중단 없이 교체하려면 [AWS IAM 사용 설명서](https://docs.aws.amazon.com/IAM/latest/UserGuide/id-credentials-access-keys-update.html)에 따라 새 키를 먼저 배포합니다. 교체가 늦어진다면 악용 위험과 서비스 중단의 영향을 따져 기존 키부터 끌지 정합니다.

IAM 관리 권한이 있는 내 PC의 AWS CLI에서 실행합니다. IAM 사용자 이름 `Bob`과 키 ID는 AWS CLI 문서의 예시입니다.

IAM 사용자당 액세스 키는 두 개까지 만들 수 있습니다. `aws iam create-access-key`에 `--user-name Bob`을 지정해 새 키를 만듭니다. 새 키를 비밀값 저장소에 넣고 앱과 도구에 배포합니다.

그다음 기존 키를 끕니다. AWS CLI 문서에 따르면 이 명령은 성공 시 출력이 없습니다.

```bash
aws iam update-access-key --user-name Bob \
  --access-key-id AKIAIOSFODNN7EXAMPLE --status Inactive
```

같은 PC에서 기존 키가 `Inactive`, 새 키가 `Active`인지 확인합니다. 아래 출력은 [list-access-keys 문서](https://docs.aws.amazon.com/cli/latest/reference/iam/list-access-keys.html)의 예시를 바탕으로 만들었습니다. 교체 후 상황에 맞게 두 키의 상태를 바꾸고 ID와 상태만 뽑았습니다.

```console
$ aws iam list-access-keys --user-name Bob \
    --query 'AccessKeyMetadata[].[AccessKeyId,Status]' --output text
AKIAIOSFODNN7EXAMPLE	Inactive
AKIAI44QH8DHBEXAMPLE	Active
```

`Inactive` 상태의 키는 다시 켤 수 있습니다. 키를 꺼도 그 키로 `GetSessionToken`이나 `AssumeRole`을 호출해 받은 임시 자격 증명은 [만료될 때까지 유효합니다](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_temp_control-access_disable-perms.html). 그 사용자와 맡을 수 있는 역할에 [`aws:TokenIssueTime`이 지금보다 이른 요청을 모두 거절하는 정책](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_use_revoke-sessions.html#revoke-session-policy)을 붙입니다. 이 정책은 임시 자격 증명으로 서명한 요청에만 적용되어 새 키는 막지 않습니다. 다음 절의 CloudTrail 조회에서는 그 키로 `AssumeRole`과 `GetSessionToken`을 호출한 기록도 찾습니다.

## 유출된 키로 어떤 요청을 보냈는지 확인합니다

키를 끈 것만으로는 그동안 누가 그 키를 썼는지 알 수 없습니다. 기존 키를 삭제하기 전에 같은 PC에서 마지막 사용 시각을 조회합니다. 아래는 [get-access-key-last-used 문서](https://docs.aws.amazon.com/cli/latest/reference/iam/get-access-key-last-used.html)에 나온 출력입니다.

```console
$ aws iam get-access-key-last-used --access-key-id AKIAIOSFODNN7EXAMPLE
{
    "UserName":  "Bob",
    "AccessKeyLastUsed": {
        "Region": "us-west-2",
        "ServiceName": "iam",
        "LastUsedDate": "2015-06-16T22:45:00Z"
    }
}
```

`LastUsedDate`가 푸시한 시각보다 늦다면 그때 앱이나 도구가 키를 썼는지 확인합니다. 시각만으로는 누가 썼는지 알 수 없습니다.

AWS 계정의 활동 기록은 CloudTrail에서 확인합니다. 조회 조건에 `AttributeKey=AccessKeyId`와 유출된 키의 ID를 지정합니다. 리전별로 [최근 90일](https://docs.aws.amazon.com/cli/latest/reference/cloudtrail/lookup-events.html) 동안 리소스를 만들거나 지운 기록 등 관리 이벤트를 찾을 수 있습니다. S3 객체 읽기 같은 데이터 이벤트는 이 조회에 포함되지 않습니다. 요청 시각과 출처를 앱 로그와 대조합니다.

필요한 기록을 보관하고 앱과 도구가 새 키로 정상 작동하는지 확인합니다. 그다음 `aws iam delete-access-key`로 기존 키를 삭제합니다. GitHub에서 비밀값 검사 경고를 받았다면 `Revoked`(폐기함)를 선택해 경고를 닫고 기록은 그대로 둡니다. GitHub 문서가 권하는 처리입니다.

## 교체할 수 없는 값은 Git 기록에서 지웁니다

고객 전화번호처럼 폐기할 수 없는 정보가 유출됐다면 Git 기록을 고쳐 씁니다. 대가가 큽니다. 해당 정보를 처음 담은 커밋과 그 뒤를 잇는 커밋의 해시가 바뀝니다. git-filter-repo는 커밋과 태그의 서명도 지웁니다.

닫힌 PR에서 이전 커밋을 가리키는 내부 참조를 지우면 변경 내역을 볼 수 없습니다. 열린 PR은 변경 내역이 달라질 수 있습니다. 먼저 동료들에게 작업이 끝날 때까지 푸시를 멈춰 달라고 요청합니다.

GitHub 문서는 `--sensitive-data-removal` 옵션이 있는 git-filter-repo 2.47 이상을 쓰라고 합니다. 이 옵션을 쓰면 브랜치와 태그 등 모든 참조를 가져옵니다. 이때 아직 푸시하지 않은 변경 사항을 덮어쓸 수 있습니다. 그래서 내 PC에 빈 작업 폴더를 만들고 새로 클론합니다.

아래 예시는 `config/customers.csv`를 기록에서 통째로 지웁니다. `OWNER/REPO`와 파일 경로는 실제 값으로 바꿉니다. 파일을 옮기거나 이름을 바꿨다면 예전 경로마다 `--path`를 추가합니다.

```bash
work=$(mktemp -d /tmp/leak-clean.XXXXXXXX) && cd "$work" &&
git clone https://github.com/OWNER/REPO.git repo &&
cd repo &&
git-filter-repo --sensitive-data-removal --invert-paths --path config/customers.csv
```

같은 폴더에서 git-filter-repo 매뉴얼에 나온 `git log` 명령으로 확인합니다. 해당 경로가 로컬 기록에서 사라졌다면 출력이 없습니다. 예전 경로도 확인합니다. 이어서 `grep`으로 영향을 받는 PR 수를 셉니다. `4`는 GitHub 문서의 예시입니다.

```console
$ git log --all --name-status -- config/customers.csv
$ grep -c '^refs/pull/.*/head$' .git/filter-repo/changed-refs
4
```

결과가 괜찮으면 같은 폴더에서 `git push --force --mirror origin`으로 원격 참조를 로컬에 맞춥니다. 로컬에 없는 원격 브랜치나 태그는 삭제될 수 있습니다. 여기서부터는 되돌릴 수 없습니다.

GitHub에서 `refs/pull/`로 시작하는 참조는 읽기 전용이라 푸시할 수 없습니다. 다른 참조도 푸시에 실패했다면 그 브랜치에 브랜치 보호가 켜져 있을 가능성이 큽니다. 브랜치 보호를 잠시 끄고 다시 푸시합니다. `refs/pull/`만 실패할 때까지 되풀이합니다. 푸시가 끝나면 브랜치 보호를 바로 다시 켜고 설정이 원래대로인지 확인합니다. 꺼 둔 채로 두면 다른 사람의 강제 푸시도 막지 못합니다.

키 교체로 위험을 없앨 수 없다면 GitHub 지원팀에 PR 참조와 캐시 정리를 요청합니다. `OWNER/REPO`, 영향을 받는 PR 수, git-filter-repo가 출력한 `First Changed Commit(s)`를 보냅니다. 데이터 종류와 삭제 이유는 적되 실제 값이나 커밋 내용은 적지 않습니다. PR 본문과 댓글에 남은 값은 따로 지웁니다.

동료들에게는 클론을 지우고 새로 받으라고 합니다. 이전 클론에서 `git pull`로 두 기록을 병합한 뒤 `git push`를 하면 지운 기록이 되살아날 수 있습니다. 포크에 남은 값은 포크 주인에게 삭제를 요청합니다.

## 푸시 보호를 켭니다

GitHub.com의 사용자 푸시 보호는 기본으로 켜져 있습니다. 공개 저장소에 푸시할 때 GitHub가 지원하는 형식의 비밀값을 발견하면 푸시를 막습니다.

저장소 푸시 보호는 기본으로 꺼져 있습니다. 비공개 저장소까지 막으려면 GitHub Secret Protection을 켜고 저장소 푸시 보호를 켭니다.

> [!WARNING]
> 푸시가 성공해도 비밀값이 없다고 단정할 수 없습니다. `.env`는 `.gitignore`에 추가합니다. 이미 추적 중이라면 내 PC의 저장소에서 `git rm --cached .env`로 추적을 중단합니다. 파일은 내 PC에 남습니다. 변경 사항을 함께 커밋하고 푸시합니다.
