---
title: "식당 QR 메뉴판을 찍기 전에 볼 것"
description: "테이블에 붙은 QR 코드가 어디로 연결되는지 휴대폰에 뜬 주소로 확인하는 법을 알아봅니다."
category: security
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "QR 코드 위에 다른 스티커가 덧붙어 있으면 찍기 전에 직원에게 물어봅니다."
  - "카메라에 뜬 주소를 가게에서 알려 준 주소와 대조합니다."
  - "메뉴를 보기도 전에 카드 번호를 넣거나 앱을 깔라고 하면 일단 화면을 닫습니다."
tags: [QR 코드, 큐싱, 피싱, 도메인, 단축 주소]
needs: []
next: [totp-airplane, fake-recruiter]
sources:
  - { t: "영국 도싯 의회, 주차 정산기에서 발견한 가짜 QR 스티커", u: "https://www.dorsetcouncil.gov.uk/news/public-warning-scam-qr-code-stickers-found-on-parking-machines" }
  - { t: "호주 사이버 보안 센터, QR 코드를 이용한 피싱", u: "https://www.cyber.gov.au/guidance/learn-about-phishing-scams" }
  - { t: "미국 FBI, QR 코드 바꿔치기와 앱 설치 주의 사항", u: "https://www.ic3.gov/PSA/2022/PSA220118" }
  - { t: "RFC 1034 §3.1 도메인 이름의 구조", u: "https://www.rfc-editor.org/rfc/rfc1034.html#section-3.1" }
  - { t: "ZXing-C++에서 QR 코드를 읽는 코드", u: "https://github.com/zxing-cpp/zxing-cpp/blob/master/core/src/qrcode/QRDecoder.cpp" }
---

식당 테이블에 ‘메뉴는 여기서 보세요’라고 적혀 있습니다. 휴대폰을 꺼내는데 QR 코드 한쪽 귀퉁이가 들떠 있습니다. 그 밑으로 또 다른 QR 코드가 보입니다.

가게에서 메뉴판 주소를 바꾸면서 새 스티커를 붙였을 수도 있습니다. 그런데 손님이 자리에 앉기 전에 누군가 슬쩍 붙이고 갔다면 어떨까요?

## 주차 정산기에도 스티커가 붙었습니다

영국 웨스트베이 일대 주차 정산기에서 가짜 QR 스티커가 발견됐습니다. 2025년 6월 25일 도싯 의회가 알린 사례입니다. 스티커에 있는 QR 코드를 찍고 링크를 열면 주차 요금 결제 화면을 흉내 낸 페이지가 떴습니다. 여기에 카드 정보를 넣으면 사기꾼에게 넘어갔습니다.

그런데 도싯 의회가 운영하는 주차장에서는 **QR 코드로 주차 요금을 받지 않았습니다.** 정산기에 QR 코드가 붙어 있다는 사실부터가 이상했던 셈입니다.

식당에서도 먼저 직원에게 “여기 스티커 새로 붙이셨어요?” 하고 물어보면 됩니다.

## 이미 찍었다면 어디를 볼까

QR 코드는 글자나 숫자를 검고 흰 점으로 나타낸 그림입니다. 메뉴판이라면 보통 웹 주소가 들어 있습니다. 사람 눈으로는 점만 보고 어느 사이트로 갈지 알기 어렵습니다.

카메라로 주소를 읽었다고 카드 번호까지 넘어가지는 않습니다. 사기꾼은 손님이 가짜 사이트에 직접 카드 번호나 비밀번호를 입력하도록 유도합니다. 이렇게 QR 코드로 사람을 속여 정보를 빼내는 수법을 큐싱(quishing)이라고 합니다.

카메라에 링크가 뜨면 누르기 전에 주소부터 봅니다. 가게에서 알려 준 메뉴판 주소가 다음과 같다고 가정합니다.

 `https://menu.example.com/table/7`

이 주소에서 사이트 이름인 도메인만 꺼내 보면 이렇습니다.

```console
$ node -p 'new URL("https://menu.example.com/table/7").hostname'
menu.example.com
```

이 예에서는 `https://` 뒤부터 다음 `/` 앞까지 보면 됩니다. 뒤에 붙은 `/table/7`은 이 사이트 안에서 어느 페이지를 열지 가리킵니다.

```compare
title: 두 주소에 모두 example.com이 들어 있습니다
panels:
  - t: 가게에서 알려 준 주소
    sub: "menu.**example.com**"
    tone: green
    note: "오른쪽부터 com → example → menu"
  - t: 다른 사이트
    sub: "menu.example.com.**example.org**"
    tone: red
    note: "오른쪽부터 org → example → com → …"
```

도메인은 점으로 나눠서 **오른쪽부터** 읽습니다. `com` 아래에 `example`이 있고 그 아래에 `menu`가 있습니다. 두 번째 주소는 앞부분이 똑같아도 끝이 `example.org`입니다. 미리 보기에 앞부분만 보인다면 둘을 구별할 수 없습니다.

## 주소가 짧으면 더 읽기 쉬울까

긴 주소를 짧게 바꿔 주는 서비스가 있습니다. 이렇게 만든 단축 주소를 열면 중간에 다른 사이트를 거쳐 갑니다.

```flow
title: 단축 주소를 넣은 QR 코드
dir: down
steps:
  - t: 카메라 미리 보기
    d: "https://go.example.com/a7"
    next: 링크를 누릅니다
  - t: 단축 주소 서비스
    d: a7에 등록된 주소를 휴대폰에 알려 줍니다
    next: 브라우저가 자동으로 이동합니다
    tone: orange
  - t: 도착한 페이지
    d: "https://menu.example.com/table/7"
    tone: blue
```

미리 보기에서 `a7`을 보고 메뉴판이 열릴지 결제 화면이 열릴지 알 수는 없습니다. 이럴 때는 직원에게 메뉴판 주소를 직접 알려 달라고 합니다.

> [!WARNING]
> 아직 음식을 고르지도 않았는데 카드 등록이나 로그인을 요구하면 화면을 닫습니다. 메뉴를 보려면 앱을 깔아야 한다며 설치 파일을 내려받으라고 해도 거절합니다. 악성 앱을 설치하면 휴대폰에 저장한 정보까지 빼앗길 수 있습니다.

## 가게에서는 주소도 함께 적어 둡니다

테이블을 닦을 때 QR 코드 위에 다른 스티커가 붙어 있는지 살펴봅니다. 손님이 카메라에 뜬 주소와 견줘 볼 수 있게 QR 옆에 `menu.example.com`도 인쇄해 둡니다.

메뉴판을 만드는 개발자라면 QR 코드에 메뉴판 주소를 그대로 넣습니다. 메뉴나 가격이 바뀌면 같은 주소에서 내용만 고칩니다. 그러면 메뉴판을 고칠 때마다 새 스티커를 붙일 필요도 없습니다.
