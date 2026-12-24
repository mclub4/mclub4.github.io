---
title: "JWT를 받으면 서버는 무엇을 확인해야 할까"
description: "RFC 7519와 RFC 8725를 바탕으로 서버가 JWT 서명과 발급자, 수신 대상, 만료 시각을 확인하는 방법을 PyJWT 예제로 설명합니다."
category: security
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "암호화하지 않은 JWT는 누구나 본문을 읽을 수 있습니다. 내용을 신뢰하려면 서명과 클레임을 검증해야 합니다."
  - "서버는 미리 허용한 서명 알고리즘만 씁니다. 발급자의 JWKS에서 kid로 키를 찾아 서명을 검증하고 iss, aud, exp를 확인합니다. nbf가 있으면 함께 확인합니다."
  - "한 발급자가 여러 API용 토큰을 같은 키로 서명하면 서명만으로는 어느 API용인지 알 수 없습니다. 발급자가 API마다 다른 aud를 넣고, 각 API가 aud에 자기 식별자가 있는지 확인해야 막힙니다."
tags: [JWT, JWKS, aud, alg, PyJWT, OIDC]
needs: [oidc-flow]
next: [ssh-ca]
sources:
  - { t: "RFC 8725 JWT 모범 사례, 2절 공격과 3절 대책", u: "https://www.rfc-editor.org/rfc/rfc8725.html#section-3" }
  - { t: "RFC 7519 4.1절 등록된 클레임(iss, aud, exp, nbf)", u: "https://www.rfc-editor.org/rfc/rfc7519.html#section-4.1" }
  - { t: "RFC 7515 7.1절 JWS Compact Serialization과 2절 base64url", u: "https://www.rfc-editor.org/rfc/rfc7515.html#section-7.1" }
  - { t: "OpenID Connect Core 1.0, 3.1.3.7절 ID 토큰 검증과 10.1.1절 키 교체", u: "https://openid.net/specs/openid-connect-core-1_0.html#IDTokenValidation" }
  - { t: "PyJWT 2.15.1 소스, 클레임 검사", u: "https://github.com/jpadilla/pyjwt/blob/2.15.1/jwt/api_jwt.py" }
---

주문 API와 정산 API는 같은 로그인 서버가 발급한 액세스 토큰을 받습니다. 두 API 모두 서명과 만료 시각만 확인합니다. 그런데 정산 API가 주문 API용 토큰을 받고 정산 데이터를 내줍니다.

OpenID Connect(OIDC)는 [앞 글](/posts/oidc-flow/)에서 살펴본 ID 토큰의 형식을 JWT(JSON Web Token)로 정합니다. 로그인 서버(OP)는 설정에 따라 액세스 토큰도 JWT로 발급할 수 있습니다.

## 키 없이도 헤더와 본문을 읽을 수 있습니다

여기서는 서명만 하고 암호화하지 않은 JWT를 다룹니다. `헤더.본문.서명`처럼 세 부분을 점으로 구분합니다. 헤더와 본문은 각각 JSON을 base64url로 인코딩한 값입니다. JWT에서는 base64의 `+`를 `-`로, `/`를 `_`로 바꾸고 끝의 `=`를 뺍니다.

내 PC에서 터미널을 열고 빈 작업 폴더를 만듭니다. 여기에 헤더와 본문을 읽는 스크립트를 작성합니다.

```bash
work=$(mktemp -d) || exit 1
cd "$work" || exit 1
cat > peek.py <<'EOF'
import base64, json, sys
head, body, _ = "".join(sys.stdin.read().split()).split(".")  # 줄바꿈과 공백 제거
for part in (head, body):
    part += "=" * (-len(part) % 4)  # 뺀 = 를 다시 붙입니다
    print(json.dumps(json.loads(base64.urlsafe_b64decode(part)), indent=1))
EOF
```

[OIDC Core](https://openid.net/specs/openid-connect-core-1_0.html) 부록 A.2에서 `id_token` 값만 복사합니다. 같은 폴더에 `token.txt`로 저장하고 스크립트를 실행합니다. 아래는 부록의 예시를 스크립트 출력 형식으로 옮긴 결과입니다. 본문 뒷부분은 생략했습니다.

```console
$ python3 peek.py < token.txt
{
 "kid": "1e9gdk7",
 "alg": "RS256"
}
{
 "iss": "https://server.example.com",
 "sub": "248289761001",
 "aud": "s6BhdRkqt3",
 "nonce": "n-0S6_WzA2Mj",
 "exp": 1311281970,
 "iat": 1311280970,
 "name": "Jane Doe",
...
}
```

헤더의 `alg`는 서명 알고리즘이고 `kid`는 서명에 쓴 키의 식별자입니다. 본문의 각 항목을 클레임이라고 합니다. `iss`는 발급자, `aud`는 토큰을 받을 대상을 나타냅니다.

`iat`는 발급 시각이고 `exp`는 만료 시각입니다. 둘 다 1970년 1월 1일 0시(UTC)부터 지난 시간을 초로 나타냅니다. 이 토큰은 발급 후 1,000초가 지나면 만료됩니다.

발급자는 헤더와 본문을 점으로 이은 문자열에 서명합니다. 헤더나 본문을 바꾸면 원래 서명과 맞지 않습니다. 서명해도 내용은 그대로 보이므로 비밀번호는 넣지 않습니다.

## 서버가 허용할 알고리즘과 키를 정합니다

발급자는 서명을 검증할 공개 키를 JWKS(JSON Web Key Set)라는 목록으로 제공합니다. 서버는 신뢰하는 발급자의 JWKS에서만 키를 찾습니다. 다음은 검사 순서의 한 예입니다.

```flow
title: API가 JWT를 받았을 때 확인하는 순서
dir: down
steps:
  - t: alg 확인
    d: 서버가 정한 목록에 있는 알고리즘만 받습니다
    tone: blue
  - t: 키 고르기
    d: 발급자의 JWKS에서 kid가 같은 키를 찾습니다
  - t: 서명 검증
    d: 그 키와 그 키에 정해 둔 알고리즘으로 검증합니다
    tone: ink
  - t: iss, aud
    d: 발급자와 받는 쪽이 정확히 맞는지 봅니다
  - t: exp, nbf
    d: 지금 시각이 유효 구간 안인지 봅니다
    tone: green
```

[RFC 8725](https://www.rfc-editor.org/rfc/rfc8725.html#section-2.1)는 토큰의 `alg`를 그대로 믿어 생긴 문제를 두 가지 소개합니다. 일부 라이브러리는 `alg`가 `none`이면 서명 없는 토큰을 받아들였습니다. `RS256`과 `HS256`을 혼동해 RSA 공개 키를 HMAC의 비밀 키로 쓴 사례도 있습니다. HMAC으로 메시지를 인증하려면 양쪽만 아는 비밀 키가 필요합니다. 공개 키는 누구나 알 수 있습니다.

그래서 서버는 허용할 알고리즘을 미리 정해 라이브러리에 알려 줍니다. 키 하나에는 알고리즘 하나만 씁니다.

OIDC에서는 발급자의 설정 문서에서 `jwks_uri`를 찾아 그 주소로 JWKS를 요청합니다. 토큰 헤더의 `jku`에 적힌 주소는 쓰지 않습니다. 검증 전에는 `kid`도 신뢰할 수 없습니다. 데이터베이스를 조회하거나 LDAP으로 디렉터리를 검색할 때 이 값을 그대로 넣지 않습니다.

로그인 서버가 키를 교체하면 처음 보는 `kid`가 올 수 있습니다. 이때는 JWKS를 다시 받아 키를 찾습니다. OIDC Core 10.1.1절은 이전 공개 키도 한동안 JWKS에 남겨 두라고 권고합니다.

서명을 검증한 뒤에는 `iss`가 미리 정한 발급자 식별자와 일치하는지 확인합니다. 서버 시계로 `exp`에 이르면 토큰은 만료됩니다. `nbf`가 있으면 그 시각부터 토큰을 쓸 수 있습니다. RFC 7519에 따르면 서버 간 시계 차이를 고려해 보통 몇 분 이내의 여유를 둘 수 있습니다.

## 서명이 맞아도 `aud`를 확인해야 합니다

앞의 예에서 로그인 서버는 두 API용 토큰에 같은 키로 서명합니다. 그래서 주문 API용 토큰도 정산 API의 서명 검사를 통과합니다. 어느 API에 보낼 토큰인지는 `aud`로 구분합니다.

```seq
title: 정산 API가 aud를 보지 않으면
actors: [주문 앱, 주문 API, 정산 API]
msgs:
  - { from: 주문 앱, to: 주문 API, t: "토큰(aud: 주문 API)" }
  - { note: 주문 API가 토큰을 받아 둠, at: 주문 API, tone: orange }
  - { from: 주문 API, to: 정산 API, t: 같은 토큰으로 요청, tone: red }
  - { note: 서명과 exp는 맞음, at: 정산 API }
  - { from: 정산 API, to: 주문 API, t: 정산 데이터 응답, tone: red, dash: true }
```

RFC 8725는 이를 바꿔치기 공격(substitution)이라고 부릅니다. 로그인 서버가 여러 API에 각각 토큰을 발급한다면 각 토큰에 `aud`를 넣어야 합니다. `aud`에는 식별자를 문자열 하나로 적거나 문자열 배열로 담습니다.

각 API는 `aud`가 없거나 자기 식별자가 `aud`에 없으면 토큰을 거절해야 합니다. 그러면 주문 API가 침해되거나 로그에 토큰이 남아도 주문 전용 토큰으로 정산 데이터를 받을 수 없습니다.

[RFC 9068](https://www.rfc-editor.org/rfc/rfc9068.html#section-4)을 따르는 API는 토큰의 종류도 확인합니다. 헤더의 `typ` 값은 `at+jwt` 또는 `application/at+jwt`여야 합니다. 대소문자는 구분하지 않습니다. 이 검사는 ID 토큰을 액세스 토큰으로 잘못 받는 일을 막습니다.

## PyJWT로 정산 API용 토큰을 검증합니다

아래 코드는 키를 먼저 고른 뒤 `jwt.decode`에서 `alg`가 `RS256`인지 확인합니다. 이 예제에서는 RFC 9068에서 요구하는 `typ` 검사와 일부 필수 클레임 검사를 생략했습니다.

정산 API의 테스트 서버에서 Python 3.9 이상으로 가상 환경을 만듭니다. PyJWT 2.15.1을 설치할 때 `crypto`를 지정합니다. 그러면 RSA 서명 검증에 필요한 `cryptography`도 함께 설치됩니다. `ISSUER`, `AUDIENCE`, JWKS 주소는 테스트 환경에 맞게 바꿉니다.

```bash
work=$(mktemp -d) || exit 1
cd "$work" || exit 1
python3 -m venv venv
venv/bin/pip install 'pyjwt[crypto]==2.15.1'
cat > verify.py <<'EOF'
import sys
import jwt

ISSUER = "https://server.example.com"
AUDIENCE = "https://billing.example.com"           # 정산 API 자신의 식별자
jwks = jwt.PyJWKClient("https://server.example.com/jwks.json")  # jwks_uri

token = sys.stdin.read().strip()
try:
    key = jwks.get_signing_key_from_jwt(token)      # 머리의 kid로 고릅니다
    claims = jwt.decode(
        token, key,
        algorithms=["RS256"],                       # 서버가 정한 알고리즘만
        issuer=ISSUER,
        audience=AUDIENCE,
        leeway=30,                                  # 시계 차이 30초까지 허용
        options={"require": ["exp", "iss", "aud", "sub"]},
    )
    print(claims["sub"])
except jwt.PyJWTError as e:
    print(type(e).__name__, e)
    sys.exit(1)
EOF
```

PyJWT는 `issuer`를 지정해야 `iss` 값을 비교합니다. 기본 설정에서는 `exp`가 있을 때만 만료 시각을 검사합니다. 이 예제에서는 토큰의 주체를 나타내는 `sub`도 출력합니다. 그래서 `require`에 `exp`, `iss`, `aud`, `sub`를 모두 넣었습니다.

`PyJWKClient`는 기본 설정에서 JWKS를 받은 뒤 30초 동안 다시 조회하지 않습니다. 이때 모르는 `kid`가 오면 토큰을 거절합니다. 30초가 지난 뒤 모르는 `kid`가 오면 한 번 더 조회합니다. 이 제한은 클라이언트마다 따로 적용됩니다. 위 스크립트는 실행할 때마다 클라이언트를 새로 만듭니다.

로그인 서버에서 두 API용 테스트 토큰을 발급받습니다. 테스트 서버에서 `verify.py`가 있는 폴더로 이동합니다. 주문 API용은 `order-token.txt`로, 정산 API용은 `billing-token.txt`로 저장합니다. 두 토큰을 차례로 검사합니다.

아래 예시의 오류 메시지는 PyJWT 2.15.1 소스에서 가져왔습니다. `sub` 값은 OIDC Core 2절의 예시를 따랐습니다.

```console
$ venv/bin/python verify.py < order-token.txt
InvalidAudienceError Audience doesn't match
$ venv/bin/python verify.py < billing-token.txt
24400320
```

주문 API용 토큰은 서명이 맞아도 `aud`에 정산 API의 식별자가 없어 검사를 통과하지 못합니다. 정산 API용 토큰은 검사를 통과해 `sub` 값이 나옵니다.

PyJWT의 기본 설정에서 `audience`를 생략하면 어떻게 될까요? 토큰의 `aud`에 값이 있으면 `Invalid audience` 오류가 납니다. 라이브러리마다 기본 동작이 다를 수 있으니 `audience`에 API 식별자를 명시합니다.

> [!WARNING]
> 모든 API용 토큰에 같은 `aud`가 들어 있으면 `aud`만으로는 용도를 구분할 수 없습니다. 로그인 서버에서 API마다 다른 식별자를 `aud`에 넣도록 설정합니다.
