---
title: "레지스트리의 이 이미지는 정말 우리 CI가 만든 것일까"
description: "cosign으로 이미지에 서명한 신원을 맞춰 보고, SLSA 출처 증명에서 빌드한 저장소와 커밋을 읽습니다. 서명이 보증하지 않는 것도 짚습니다."
category: security
level: 2
date: 2026-12-28
checked: 2026-12-28
tldr:
  - "keyless 서명은 CI의 OIDC 신원으로 10분짜리 인증서를 받아 이미지 다이제스트에 서명하고, 그 기록을 투명성 로그 Rekor에 남깁니다."
  - "cosign verify에는 --certificate-identity와 --certificate-oidc-issuer를 함께 주어 서명한 신원까지 맞춥니다. SLSA 출처 증명은 cosign verify-attestation으로 확인한 뒤 빌드한 저장소와 커밋을 읽습니다."
  - "서명과 출처 증명은 빌드 입력이 깨끗하다는 보증이 아닙니다. 2024년 12월 ultralytics 사례에서 첫 악성 배포는 정상 워크플로를 거쳐 출처 증명까지 달고 나갔습니다."
tags: [cosign, Sigstore, SLSA, 출처 증명, 공급망 보안, keyless 서명]
needs: [image-digest, github-actions]
next: [vuln-triage, ci-oidc-trust]
sources:
  - { t: "쿠버네티스 문서: 서명된 쿠버네티스 아티팩트 확인하기", u: "https://kubernetes.io/docs/tasks/administer-cluster/verify-signed-artifacts/" }
  - { t: "Sigstore 문서: keyless 서명이 동작하는 순서", u: "https://docs.sigstore.dev/cosign/signing/overview/" }
  - { t: "SLSA v1.2 명세: 빌드 출처 증명", u: "https://slsa.dev/spec/v1.2/build-provenance" }
  - { t: "PyPI 블로그: ultralytics 공급망 공격 분석", u: "https://blog.pypi.org/posts/2024-12-11-ultralytics-attack-analysis/" }
  - { t: "cosign v3.1.7 소스: 검증 결과 출력", u: "https://github.com/sigstore/cosign/blob/v3.1.7/cmd/cosign/cli/verify/common.go#L202-L223" }
---

레지스트리에 `ghcr.io/example/web:v1.4`가 올라와 있습니다. CI가 태그를 받아 빌드했을 수도 있고, 누군가 자기 PC에서 같은 이름으로 밀어 넣었을 수도 있습니다. 이미지만 봐서는 둘을 구별할 수 없습니다.

## 쿠버네티스 이미지로 먼저 확인합니다

쿠버네티스 릴리스 과정은 `registry.k8s.io`의 이미지에 Sigstore 프로젝트의 도구 cosign으로 서명합니다. 내 PC에 cosign v3.1.7과 jq를 설치하고 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work"
```

같은 셸에서 [쿠버네티스 문서](https://kubernetes.io/docs/tasks/administer-cluster/verify-signed-artifacts/)의 명령으로 kube-apiserver v1.38.0 이미지를 확인합니다. 서명 내용은 `sig.json`에 저장합니다. 출력은 [cosign v3.1.7 소스](https://github.com/sigstore/cosign/blob/v3.1.7/cmd/cosign/cli/verify/common.go#L202-L223)의 문구를 따른 예시이고 마지막 줄은 줄였습니다.

문서의 명령에 `--new-bundle-format=false`를 더했습니다. 이 이미지의 서명은 예전 형식(`.sig` 태그)으로 붙어 있고, 출처 증명은 새 번들 형식으로 붙어 있습니다. cosign 3은 새 형식 번들이 하나라도 있으면 새 형식에서만 서명을 찾습니다([v3.1.7 소스](https://github.com/sigstore/cosign/blob/v3.1.7/cmd/cosign/cli/verify/verify.go#L158-L172)). 이 옵션은 없어질 예정이라 실행하면 경고가 먼저 한 줄 나옵니다(아래에서는 줄였습니다).

```console
$ cosign verify registry.k8s.io/kube-apiserver-amd64:v1.38.0 \
    --new-bundle-format=false \
    --certificate-identity krel-trust@k8s-releng-prod.iam.gserviceaccount.com \
    --certificate-oidc-issuer https://accounts.google.com > sig.json
Flag --new-bundle-format has been deprecated, ...

Verification for registry.k8s.io/kube-apiserver-amd64:v1.38.0 --
The following checks were performed on each of these signatures:
  - The cosign claims were validated
  - Existence of the claims in the transparency log was verified offline
...
```

cosign은 서명에 적힌 다이제스트가 받은 이미지와 같은지, 서명 기록이 투명성 로그에 있는지 봅니다. 줄인 마지막 줄은 인증서가 Sigstore의 루트 인증서로 이어지는지 확인했다는 내용입니다.

`--certificate-identity`는 인증서에 적힌 신원, `--certificate-oidc-issuer`는 그 신원을 확인해 준 OIDC 발급자입니다. cosign 2.0부터 keyless 서명을 검증할 때 이 둘을 요구합니다. 신원을 다른 값으로 주면 검증이 실패하고 종료 코드는 0이 아닙니다.

## 서명 키는 어디에 보관할까

보관할 키가 없습니다. 이 방식을 keyless 서명이라고 합니다. GitHub Actions 작업은 [OIDC](/posts/oidc-flow/) 토큰으로 워크플로의 신원을 증명합니다.

```seq
title: CI 작업이 키 없이 서명하는 순서
actors: [CI 작업, Fulcio, Rekor, 레지스트리]
msgs:
  - { note: 메모리에 일회용 키 쌍 생성, at: CI 작업 }
  - { from: CI 작업, to: Fulcio, t: OIDC 토큰과 공개 키 }
  - { from: Fulcio, to: CI 작업, t: 10분짜리 인증서, d: 워크플로 신원을 적어 줌, tone: blue }
  - { from: CI 작업, to: Rekor, t: 서명과 인증서 기록 }
  - { from: Rekor, to: CI 작업, t: 기록했다는 증명, dash: true }
  - { from: CI 작업, to: 레지스트리, t: 다이제스트 서명 올림, tone: green }
  - { note: 개인 키는 버림, at: CI 작업, tone: orange }
```

Fulcio는 Sigstore의 인증 기관입니다. 토큰을 확인하고 신원과 공개 키를 묶어 10분 동안 유효한 X.509 인증서를 발급합니다. Rekor는 기록을 덧붙이기만 하는 투명성 로그입니다.

검증하는 쪽은 Rekor 기록의 시각으로 인증서가 유효할 때 서명했는지 확인합니다. 개인 키는 서명 한 번 뒤에 버리므로 훔쳐 갈 키가 남지 않습니다.

## 서명, SBOM, 출처 증명은 다른 질문에 답합니다

| 문서 | 답하는 질문 |
| --- | --- |
| 서명 | 이 다이제스트에 어느 신원이 서명했나 |
| SBOM | 이미지 안에 어떤 패키지가 어느 판으로 들었나 |
| SLSA 출처 증명 | 어느 빌드 시스템이 어느 저장소의 어느 커밋을 어떤 설정으로 빌드했나 |

SLSA는 소프트웨어 공급망의 신뢰 수준을 단계로 정한 명세입니다. 지금 판인 [v1.2 명세](https://slsa.dev/spec/v1.2/build-provenance)의 출처 증명은 `buildDefinition`(빌드 입력)과 `runDetails`(빌더와 실행 정보)로 나뉩니다. 셋 중 어느 것도 커밋의 코드가 안전하다고 말하지 않습니다.

## CI 워크플로가 서명과 출처 증명을 붙입니다

공개 저장소 `example/web`에 태그를 올리면 이미지를 빌드하는 [워크플로](/posts/github-actions/)입니다. 저장소의 `.github/workflows/release.yml`에 저장합니다.

```yaml
on:
  push:
    tags: ['v*']
permissions:
  contents: read

jobs:
  image:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      packages: write
      id-token: write
      attestations: write
      artifact-metadata: write
    steps:
      - uses: docker/setup-buildx-action@f87e5991a6d7451dcb8d9637bfbc97413f497069 # v4.4.1
      - uses: docker/login-action@8aa5831fb8d48d8f76594c7ddde61ae58019f550 # v4.8.0
        with:
          registry: ghcr.io
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}
      - id: push
        uses: docker/build-push-action@c3c9e263c25d99ce0380d002d59b67737d91b0dc # v7.4.0
        with:
          push: true
          tags: ghcr.io/${{ github.repository }}:${{ github.ref_name }}
      - uses: sigstore/cosign-installer@881c63bd87e38389154debd8331404ce7ca8a3ab # v4.1.4
        with:
          cosign-release: v3.1.7
      - env:
          DIGEST: ${{ steps.push.outputs.digest }}
        run: cosign sign --yes "ghcr.io/${GITHUB_REPOSITORY}@${DIGEST}"
      - uses: actions/attest@1e69f48acb82d1966a394da916b4c1698aa569d6 # v4.2.2
        with:
          subject-name: ghcr.io/${{ github.repository }}
          subject-digest: ${{ steps.push.outputs.digest }}
          push-to-registry: true
```

`id-token: write`가 있어야 작업이 OIDC 토큰을 받습니다. 서명은 태그가 아니라 빌드 단계가 알려 준 다이제스트에 합니다. [`actions/attest`](https://github.com/actions/attest/blob/v4.2.2/README.md)는 SLSA 출처 증명을 만들어 서명하고 레지스트리에 올립니다. 공개 저장소라서 둘 다 공개 Sigstore를 씁니다. 비공개 저장소의 출처 증명은 GitHub의 비공개 Sigstore로 서명되므로 아래 cosign 명령을 그대로 쓸 수 없습니다. 그때는 [GitHub 문서](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations)가 안내하는 `gh attestation verify oci://ghcr.io/example/web:v1.4 -R example/web`을 씁니다.

[Fulcio 문서](https://docs.sigstore.dev/certificate_authority/oidc-in-fulcio/)대로 GitHub Actions의 신원은 워크플로 파일 URL 뒤에 `@`와 실행한 ref를 붙인 값입니다. 태그 `v1.4`라면 `refs/tags/v1.4`입니다.

## 서명한 신원과 빌드한 커밋을 확인합니다

내 PC의 작업 폴더에서 기대하는 신원으로 서명을 확인합니다. 화면에는 앞과 같은 검사 문구가 나옵니다.

```console
$ id=https://github.com/example/web/.github/workflows/release.yml@refs/tags/v1.4
$ iss=https://token.actions.githubusercontent.com
$ cosign verify ghcr.io/example/web:v1.4 \
    --certificate-identity "$id" --certificate-oidc-issuer "$iss" > web-sig.json
...
```

같은 셸에서 출처 증명을 확인하고 빌드 입력을 읽습니다. 쿠버네티스 문서가 이미지의 출처 증명을 확인하는 방식과 같습니다. `repo`는 web 저장소를 받아 둔 폴더로 바꿉니다. 출력은 [`actions/attest`가 출처 증명을 만드는 소스](https://github.com/actions/toolkit/blob/01538f29fbbf970ef8b044790b8c4f5139406db2/packages/attest/src/provenance.ts#L31-L74)의 형식을 따른 예시입니다.

```console
$ repo="$HOME/src/web"
$ cosign verify-attestation ghcr.io/example/web:v1.4 --type slsaprovenance1 \
    --certificate-identity "$id" --certificate-oidc-issuer "$iss" > prov.json
...
$ read_def='.payload | @base64d | fromjson | .predicate.buildDefinition'
$ jq -r "$read_def"' | .externalParameters.workflow.path,
    .resolvedDependencies[0].uri' prov.json
.github/workflows/release.yml
git+https://github.com/example/web@refs/tags/v1.4
$ want=$(git -C "$repo" rev-parse 'v1.4^{commit}')
$ jq -r "$read_def"' | .resolvedDependencies[0].digest.gitCommit' prov.json |
    grep -qx "$want" && echo "커밋 일치"
커밋 일치
```

`--type slsaprovenance1`은 SLSA v1 출처 증명만 고릅니다. `payload`는 base64로 인코딩된 JSON이라 jq의 `@base64d`로 풉니다. 커밋이 다르면 마지막 줄이 나오지 않습니다.

두 검증은 그 순간 태그가 가리키는 다이제스트를 확인합니다. 그 값은 `jq -r '.[0].critical.image."docker-manifest-digest"' web-sig.json`으로 읽을 수 있고, 배포에는 [이 다이제스트를 적습니다](/posts/image-digest/). 확인이 끝나면 같은 셸에서 `cd ~ && rm -r "$work"`로 작업 폴더를 지웁니다.

## 출처 증명은 막지 못하고 추적에 쓰였습니다

[PyPI가 공개한 분석 글](https://blog.pypi.org/posts/2024-12-11-ultralytics-attack-analysis/)에 2024년 12월 Python 패키지 ultralytics의 사례가 나옵니다. 악성 판 네 개가 올라갔다가 지워졌습니다. 여기서 증명은 PyPI가 받는 배포 증명으로, 어느 저장소의 어느 워크플로가 올렸는지 적습니다.

```compare
title: ultralytics 악성 배포 두 차례
panels:
  - t: 첫 번째 배포
    tone: red
    steps:
      - 빌드 캐시 공격 | 빌드 단계에 악성 코드가 섞임
      - 정상 워크플로 | 평소처럼 빌드하고 배포함
      - 출처 증명 있음 | 저장소와 워크플로가 맞음
  - t: 두 번째 배포
    tone: orange
    steps:
      - 남은 API 토큰 | 워크플로를 거치지 않고 올림
      - 출처 증명 없음 | 저장소 활동도 없음
    note: 저장소 활동도 증명도 없어 구별됐습니다.
```

첫 번째 배포는 빌드 단계에서 쓰는 GitHub Actions 캐시를 노렸고, 출처 증명은 정상 워크플로가 빌드했다고 맞게 적었습니다. 대신 조사 범위를 저장소와 빌드 과정으로 좁혀 주었습니다.

## 클러스터에서는 기록만 하는 모드로 시작합니다

배포 때마다 확인하는 일은 승인 정책에 맡깁니다. 여기서는 Sigstore의 [policy-controller](https://docs.sigstore.dev/policy-controller/overview/) v0.15.1이 설치된 클러스터를 씁니다. 내 PC의 작업 폴더에 정책을 저장합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
cat > web-policy.yaml <<'EOF'
apiVersion: policy.sigstore.dev/v1beta1
kind: ClusterImagePolicy
metadata:
  name: web-release-provenance
spec:
  mode: warn
  images:
    - glob: "ghcr.io/example/web**"
  authorities:
    - name: release-workflow
      signatureFormat: bundle
      keyless:
        identities:
          - issuer: https://token.actions.githubusercontent.com
            subjectRegExp: >-
              ^https://github\.com/example/web/\.github/workflows/release\.yml@refs/tags/v
      attestations:
        - name: slsa-provenance
          predicateType: https://slsa.dev/provenance/v1
EOF
```

`mode: warn`이면 조건에 맞지 않는 이미지도 막지 않고 경고만 남깁니다. `signatureFormat: bundle`은 `actions/attest`가 올린 Sigstore 번들 형식을 읽게 합니다.

> [!WARNING]
> policy-controller는 레이블을 붙인 네임스페이스에서 어느 정책에도 맞지 않는 이미지를 기본으로 거부합니다. 시험할 `web-staging`에 다른 이미지가 있다면 그 이미지를 받아 줄 정책을 먼저 만듭니다.

같은 폴더에서 정책을 만들고 네임스페이스 하나에만 적용합니다. `create`는 같은 이름의 정책이 있으면 실패하고 멈춥니다. 출력은 kubectl의 결과 문구 형식을 따른 예시입니다.

```console
$ kubectl create -f web-policy.yaml
clusterimagepolicy.policy.sigstore.dev/web-release-provenance created
$ kubectl label namespace web-staging policy.sigstore.dev/include=true
namespace/web-staging labeled
```

경고 없이 며칠이 지나면 `kubectl patch clusterimagepolicy web-release-provenance --type merge -p '{"spec":{"mode":"enforce"}}'`로 막기 시작합니다. 문제가 생기면 같은 명령에서 `enforce`를 `warn`으로 바꿔 되돌립니다. 시험을 끝낼 때는 `kubectl label namespace web-staging policy.sigstore.dev/include-`로 레이블을 먼저 뗍니다. 그다음 `kubectl delete clusterimagepolicy web-release-provenance`로 정책을 지우고 `cd ~ && rm -r "$work"`로 작업 폴더를 지웁니다.
