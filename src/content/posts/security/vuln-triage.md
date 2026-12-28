---
title: "이미지 검사에 취약점이 수백 개 나오면 무엇부터 고칠까"
description: "Trivy가 찾은 CVE를 배포판 표시, KEV, EPSS, 호출 여부 순으로 걸러 고칠 것을 고르고, 고치지 않는 이유는 VEX 파일에 남깁니다."
category: security
level: 2
date: 2026-12-28
checked: 2026-12-28
tldr:
  - "Trivy는 이미지에 설치된 패키지 이름과 판을 배포판 보안 정보와 비교합니다. 그 코드를 실제로 실행하는지는 보지 않습니다."
  - "CISA KEV에 오른 항목을 먼저 고칩니다. 나머지는 내 코드가 취약한 함수에 닿는지 확인한 뒤 EPSS와 CVSS로 순서를 정합니다."
  - "고치지 않기로 한 항목은 근거와 함께 VEX나 무시 목록에 적습니다. 무시 목록에 다시 볼 날짜(expired_at)를 넣으면 그날부터 다시 나옵니다."
tags: [취약점 관리, Trivy, VEX, EPSS, CISA KEV, govulncheck]
needs: [patch-backport, image-layers]
next: [image-provenance, binary-hardening]
sources:
  - { t: "Trivy v0.77.0 문서: 상태로 거르기와 무시 목록", u: "https://github.com/aquasecurity/trivy/blob/v0.77.0/docs/guide/configuration/filtering.md" }
  - { t: "Trivy v0.77.0 문서: VEX 파일", u: "https://github.com/aquasecurity/trivy/blob/v0.77.0/docs/guide/supply-chain/vex/file.md" }
  - { t: "Debian 보안 추적기: 상태 표시의 뜻", u: "https://security-team.debian.org/security_tracker.html" }
  - { t: "FIRST: EPSS를 쓰는 법과 KEV와의 관계", u: "https://www.first.org/epss/using-epss" }
  - { t: "Go 튜토리얼: govulncheck로 취약한 의존성 찾기", u: "https://go.dev/doc/tutorial/govulncheck" }
---

서비스 이미지를 검사했더니 CRITICAL과 HIGH가 수백 개 나왔습니다. 하나씩 열어 보면 앱이 쓰지 않는 패키지이거나, 고친 판이 없다고 표시된 항목이 대부분입니다. 그렇다고 목록 전체를 무시할 수도 없습니다.

이 글에서는 한 CVE를 끝까지 따라가며 왜 떴는지, 지금 고쳐야 하는지, 고치지 않는다면 무엇을 남길지 확인합니다. CVE는 공개된 취약점마다 붙는 번호입니다.

## 검사기는 설치된 패키지의 판을 봅니다

예시는 [Trivy 문서](https://github.com/aquasecurity/trivy/blob/v0.77.0/docs/guide/supply-chain/vex/file.md)가 쓰는 `debian:11.6` 이미지입니다. 내 PC에 Trivy v0.77.0과 jq를 설치하고, 빈 작업 폴더에서 결과를 JSON으로 저장합니다.

```bash
scan=$(mktemp -d) && cd "$scan" &&
trivy image --format json --output debian11.json debian:11.6
```

같은 폴더에서 CVE-2019-8457 한 건만 고릅니다. 패키지 이름과 판, 상태는 Trivy 문서의 VEX 예시와 [Trivy가 Debian 표시를 옮기는 소스](https://github.com/aquasecurity/trivy-db/blob/1d10bfc91358b38f30bc18a47b459b1dad6809ec/pkg/vulnsrc/debian/debian.go#L694-L707)를 따른 예시입니다. Debian 11은 지원이 끝난 판이라 지금 검사하면 상태가 다르게 나올 수 있습니다.

```console
$ pick='.Results[].Vulnerabilities[]? | select(.VulnerabilityID == "CVE-2019-8457")'
$ jq -r "$pick"' | [.PkgName, .InstalledVersion, .Severity, .Status] | join(" ")' \
    debian11.json
libdb5.3 5.3.28+dfsg1-0.8 CRITICAL will_not_fix
```

Trivy는 이미지 안의 패키지 목록을 읽고, 설치된 판을 배포판이 공지한 수정 판과 비교합니다. 배포판의 정보를 쓰므로 [백포트로 고친 판](/posts/patch-backport/)도 고친 것으로 셉니다. 대신 그 파일을 프로그램이 불러 쓰는지는 보지 않습니다. 이미지에 들어 있기만 해도 목록에 오릅니다.

## 배포판 표시가 고칠 판이 나올지 알려 줍니다

[Debian 보안 추적기](https://security-tracker.debian.org/tracker/CVE-2019-8457)에서 이 CVE를 찾으면 메모에 Debian 11(bullseye)의 `db5.3`은 `<ignored>`라고 적혀 있습니다. 취약한 코드가 들어 있지만 Debian에서는 쓰지 않고, 고치기가 위험해서 업데이트를 내지 않는다는 설명입니다.

| Debian 추적기 표시 | 뜻 | Trivy의 Status |
| --- | --- | --- |
| `unimportant` | Debian이 만든 바이너리 패키지에는 영향이 없음 | 고친 판이 없으면 `affected` |
| `<no-dsa>` | 보안 공지를 낼 만큼은 아님. 정기 업데이트로 고칠 수 있음 | `affected` |
| `<postponed>` | 다음 보안 공지 때 함께 고칠 예정 | `fix_deferred` |
| `<ignored>` | 업데이트를 내지 않음 | `will_not_fix` |

`--ignore-unfixed`를 주면 Trivy는 `affected`, `will_not_fix`, `fix_deferred`, `end_of_life`를 숨기고 `fixed`만 보여 줍니다. 지금 업데이트로 고칠 수 있는 목록을 볼 때 씁니다. 숨긴 항목이 안전하다는 뜻은 아닙니다.

## 악용 기록을 먼저 보고 순서를 정합니다

[FIRST의 안내](https://www.first.org/epss/using-epss)는 실제 악용이 확인된 기록을 점수보다 앞에 두라고 권합니다. 그래서 KEV, 호출 여부, EPSS, CVSS 순으로 봅니다.

```flow
title: 무엇부터 고칠지 묻는 순서
steps:
  - t: KEV에 있나
    d: 실제 악용이 확인됨
    tone: red
    next: 없으면
  - t: 내 코드가 닿나
    d: 쓰는 패키지, 부르는 함수인지
    tone: blue
    next: 닿으면
  - t: EPSS가 높나
    d: 30일 안에 악용될 확률
    next: 같으면
  - t: CVSS
    d: 나머지의 순서
foot: KEV에 오른 항목은 닿는지 따지기 전에 먼저 고칩니다.
```

CISA의 KEV 목록은 실제 악용이 확인된 취약점 목록입니다. EPSS는 FIRST가 매일 내는 점수로, 공개된 CVE가 앞으로 30일 안에 악용될 확률(0~1)입니다. [2026년 6월 15일](https://www.first.org/epss/data)부터 v5 모델로 계산합니다. CVSS는 취약점의 특성과 심각도를 0.0~10.0으로 나타내고 9.0 이상을 Critical이라 부릅니다. [CVSS v4.0 명세](https://www.first.org/cvss/v4-0/specification-document)도 위험을 판단하려면 쓰는 환경의 정보를 더하라고 말합니다.

내 PC의 같은 셸과 작업 폴더에서 두 값을 봅니다. KEV 목록에 없으면 첫 jq는 아무것도 출력하지 않습니다. 아래 EPSS 값은 2026-12-27 점수이고 날마다 바뀝니다.

```console
$ curl -sS -o kev.json \
    https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json
$ jq -r '.vulnerabilities[] | select(.cveID == "CVE-2019-8457") | .dateAdded' kev.json
$ curl -sS 'https://api.first.org/data/v1/epss?cve=CVE-2019-8457' |
    jq -r '.data[] | "\(.epss) \(.percentile) \(.date)"'
0.485000000 0.989310000 2026-12-27
```

KEV에는 없지만 EPSS는 0.485로, 점수가 매겨진 CVE의 98.9%보다 높습니다. 그런데 [FIRST의 FAQ](https://www.first.org/epss/faq)는 EPSS가 내 환경에 영향이 있는지는 재지 않는다고 말합니다. 이 점수는 CVE 전체에 매긴 값입니다. 이 이미지의 libdb5.3에서는 Debian이 그 코드를 쓰지 않는다고 했습니다.

## 내 코드가 그 함수를 부르는지 봅니다

앱 의존성에서는 호출 여부를 도구로 확인할 수 있는 경우도 있습니다. Go의 govulncheck는 코드가 실제로 부르는 함수를 기준으로 결과를 나눕니다. [Go 튜토리얼](https://go.dev/doc/tutorial/govulncheck)의 예제를 내 PC에서 Go 1.27.5로 준비합니다.

```bash
gowork=$(mktemp -d) && cd "$gowork" &&
go mod init vuln.tutorial &&
cat > main.go <<'EOF' &&
package main

import (
	"fmt"
	"os"

	"golang.org/x/text/language"
)

func main() {
	for _, arg := range os.Args[1:] {
		tag, err := language.Parse(arg)
		if err != nil {
			fmt.Printf("%s: error: %v\n", arg, err)
		} else if tag == language.Und {
			fmt.Printf("%s: undefined\n", arg)
		} else {
			fmt.Printf("%s: tag %s\n", arg, tag)
		}
	}
}
EOF
go mod tidy && go get golang.org/x/text@v0.3.5 &&
go install golang.org/x/vuln/cmd/govulncheck@v1.11.0
```

같은 폴더에서 검사합니다. 출력은 [govulncheck v1.11.0 시험 코드](https://github.com/golang/vuln/blob/v1.11.0/cmd/govulncheck/testdata/common/testfiles/source-call/source_call_text.ct)의 형식에 튜토리얼의 번호와 위치를 넣은 예시이고, 설명 줄은 줄였습니다.

```console
$ "$(go env GOPATH)/bin/govulncheck" ./...
=== Symbol Results ===

Vulnerability #1: GO-2021-0113
...
  Module: golang.org/x/text
    Found in: golang.org/x/text@v0.3.5
    Fixed in: golang.org/x/text@v0.3.7
    Example traces found:
      #1: main.go:12:29: vuln.tutorial.main calls language.Parse

Your code is affected by 1 vulnerability from 1 module.
...
```

`Symbol Results`에는 `main`이 실제로 부르는 `language.Parse`의 취약점만 나옵니다. 같은 모듈에 있지만 부르지 않는 함수의 취약점은 마지막 줄 아래에 개수로만 나옵니다. 고칠 대상은 위쪽입니다.

튜토리얼은 v0.3.8로 올리지만, 그 뒤에 x/text 취약점이 두 개 더 공개되어 v0.39.0과 v0.41.0에서 고쳐졌습니다. 같은 폴더에서 2026년 12월 28일 기준 최신 판인 `go get golang.org/x/text@v0.45.0`으로 올리고, `go list -m golang.org/x/text`가 `golang.org/x/text v0.45.0`을 출력하는지 확인합니다. 다시 검사하면 시험 코드에 나온 대로 `No vulnerabilities found.`가 나옵니다. 표준 라이브러리 취약점은 쓰는 Go 판에 따라 더 나올 수 있습니다.

## 고치지 않을 항목은 근거를 파일에 남깁니다

조사한 결과를 남기지 않으면 다음 검사 때 누군가 같은 CVE를 처음부터 다시 조사합니다. VEX는 "이 제품은 이 취약점의 영향을 받지 않는다"를 이유와 함께 적는 문서 형식입니다. Trivy는 [OpenVEX](https://github.com/openvex/spec/blob/v0.2.0/OPENVEX-SPEC.md)를 읽습니다. 처음 만든 `scan` 작업 폴더에 Trivy 문서의 예를 바탕으로 저장합니다.

```bash
cd "$scan" &&
cat > debian11.openvex.json <<'EOF'
{
  "@context": "https://openvex.dev/ns/v0.2.0",
  "@id": "https://example.com/vex/debian11-2026-12-28",
  "author": "web 팀",
  "timestamp": "2026-12-28T09:00:00+09:00",
  "version": 1,
  "statements": [
    {
      "vulnerability": {"name": "CVE-2019-8457"},
      "products": [{"@id": "pkg:deb/debian/libdb5.3@5.3.28+dfsg1-0.8"}],
      "status": "not_affected",
      "justification": "vulnerable_code_not_in_execute_path",
      "impact_statement": "Debian 추적기: 코드는 있으나 쓰이지 않음"
    }
  ]
}
EOF
```

같은 셸에서 VEX를 주고 다시 검사한 뒤 앞의 `pick`으로 같은 CVE를 찾습니다. 이번에는 아무것도 나오지 않습니다.

```console
$ trivy image --vex debian11.openvex.json --format json --output after.json debian:11.6
$ jq -r "$pick"' | .PkgName' after.json
```

`products`에 판까지 적었으므로 libdb5.3이 다른 판으로 바뀌면 이 문장은 더는 적용되지 않습니다. 다시 볼 날짜가 필요하면 [`.trivyignore.yaml`](https://github.com/aquasecurity/trivy/blob/v0.77.0/docs/guide/configuration/filtering.md)에 `statement`(이유)와 `expired_at`(만료일)을 적고 `--ignorefile`로 넘깁니다. 만료일이 지나면 그 항목이 다시 목록에 나옵니다.

## 기본 이미지부터 새로 빌드합니다

고치는 순서는 보통 이렇습니다. 먼저 지원 중인 새 기본 이미지로 다시 빌드합니다. Debian 11은 LTS 지원이 2026년 8월 31일에 끝났습니다. 다음은 쓰지 않는 패키지가 빠진 더 작은 기본 이미지로 바꾸기입니다. [실행에 필요한 파일만 새 이미지로 복사](/posts/image-layers/)하는 방법도 여기에 듭니다. 마지막이 앱 의존성 올리기입니다.

기본 이미지를 바꾸기 전에 지금 배포한 이미지의 다이제스트를 적어 둡니다. 배포를 [다이제스트로 고정](/posts/image-digest/)해 두면 문제가 생겼을 때 그 값으로 되돌리면 됩니다.

[Debian 추적기](https://security-tracker.debian.org/tracker/CVE-2019-8457)는 Debian 13(trixie)의 `db5.3`을 고친 판으로 표시합니다. 내 PC의 `scan` 폴더에서 새 기본 이미지를 검사하고 같은 jq를 실행하면 이 CVE는 나오지 않습니다.

```console
$ trivy image --format json --output debian13.json debian:13
$ jq -r "$pick"' | .PkgName' debian13.json
```

확인이 끝나면 `cd ~ && rm -r "$scan" "$gowork"`로 두 작업 폴더를 지웁니다.
