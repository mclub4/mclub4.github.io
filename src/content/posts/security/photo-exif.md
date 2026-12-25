---
title: "사진 한 장으로 집 위치가 드러나는 이유"
description: "중고 거래 글에 올린 사진에 촬영 장소가 남았는지 확인하고 공유할 사본에서 위치 정보를 지웁니다."
category: security
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "집에서 찍은 사진에 촬영 장소의 위도와 경도가 남아 있으면 받는 사람도 그 위치를 지도에서 찾을 수 있습니다."
  - "공유할 때 위치를 빼고, 상대가 내려받는 파일에 좌표가 남았는지 확인합니다."
tags: [EXIF, GPS, 사진, 위치 정보, exiftool]
needs: []
next: [qr-menu, incognito]
sources:
  - { t: "Apple 사진 앱에서 위치 메타데이터 관리하기", u: "https://support.apple.com/ko-kr/guide/personal-safety/ips0d7a5df82/web" }
  - { t: "Google 포토 카메라 위치 설정 변경하기", u: "https://support.google.com/photos/answer/9921876?co=GENIE.Platform%3DAndroid&hl=ko" }
  - { t: "Google 포토에서 사진 위치 확인과 추정", u: "https://support.google.com/photos/answer/6153599?co=GENIE.Platform%3DAndroid&hl=ko" }
  - { t: "ExifTool 매뉴얼", u: "https://manpages.debian.org/trixie/libimage-exiftool-perl/exiftool.1p.en.html" }
  - { t: "OpenStreetMap, 위도 37.5665와 경도 126.978의 위치(서울시청, 세종대로 110)", u: "https://www.openstreetmap.org/?mlat=37.5665&mlon=126.978#map=18/37.5665/126.978" }
---

중고로 팔 키보드를 집에서 찍습니다. 책상 위에 흰 종이를 깔고 키보드만 화면에 꽉 채웁니다. 흠집까지 잘 보이게 중고 거래 글에 사진을 원본으로 올리려 합니다. 사진에 방 안도 창밖도 안 보이는데 집이 어디인지 알 수 있을까요?

## 휴대폰에서 촬영 장소를 확인합니다

사진 파일에 촬영 장소가 남아 있다면 가능합니다. 먼저 내 휴대폰에서 키보드 사진을 엽니다.

- 아이폰 사진 앱에서는 사진을 위로 쓸어올려 지도에 표시된 위치를 봅니다.
- 안드로이드의 Google 포토에서는 ‘더보기’를 눌러 위치를 확인합니다.

Google 포토는 다른 사진을 보고 위치를 추정하기도 합니다. 앱에 장소가 보여도 사진 파일에 좌표가 들어 있는지는 따로 확인해야 합니다.

## 흰 사진 한 장을 열어 봅니다

집 사진 대신 흰색으로만 채운 사진에 서울시청 부근의 좌표를 넣어 봅니다. 사진 파일의 부가 정보를 읽고 쓰는 도구인 ExifTool을 씁니다.

내 PC가 데비안이라면 터미널에서 다음 명령으로 ExifTool을 설치합니다. 이미 설치했다면 버전을 확인하는 마지막 줄만 실행합니다.

```bash
sudo apt install libimage-exiftool-perl
exiftool -ver
```

버전 번호가 나오면 내 PC의 같은 터미널에서 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work" && pwd
```

그림 편집기에서 새 그림을 흰색으로 채웁니다. Windows의 그림판은 새 그림이 처음부터 흰색입니다. `pwd`가 보여 준 폴더에 JPEG 형식으로 저장합니다. 파일 이름은 `paper.jpg`입니다.

내 PC의 같은 터미널에서 `-o`로 사본 이름을 지정합니다. 위도와 경도는 사본 `test.jpg`에만 적습니다.

```bash
exiftool -GPSLatitude=37.5665 -GPSLatitudeRef=N \
  -GPSLongitude=126.9780 -GPSLongitudeRef=E -o test.jpg paper.jpg
```

위 명령에서 [`N`은 북위, `E`는 동경](https://github.com/exiftool/exiftool/blob/13.25/lib/Image/ExifTool/GPS.pm#L65-L99)을 뜻합니다. 좌표를 넣은 `test.jpg`를 열어도 흰색만 보입니다.

내 PC의 작업 폴더에서 사본의 위도와 경도를 차례로 읽습니다. 아래는 ExifTool 매뉴얼의 출력 형식을 따른 예시입니다.

```console
$ exiftool -n -s3 -f -GPSLatitude -GPSLongitude test.jpg
37.5665
126.978
```

`-n`은 좌표를 소수로 표시하고 `-s3`는 항목 이름을 빼고 값만 보여 줍니다. `-f`를 붙이면 없는 항목도 `-`로 표시합니다. 지도 앱에 `37.5665, 126.978`을 입력하면 서울시청 근처가 나옵니다.

## 사진에 좌표가 왜 들어갈까

휴대폰 사진 앱에서 지도를 열면 여행지별로 사진을 모아 볼 수 있습니다. 카메라가 촬영 장소를 사진 파일에 적어 두면 가능한 일입니다.

사진 파일에 촬영 시각이나 카메라 기종 같은 정보를 기록하는 표준이 **EXIF**입니다. 카메라에서 위치 저장을 켜면 위도와 경도도 기록할 수 있습니다. 위에서 읽은 좌표도 EXIF의 GPS 항목에 들어 있습니다.

좌표만 보고는 그곳이 누구 집인지 알 수 없습니다. 그런데 판매 글에 “집에서 방금 찍었습니다”라고 쓰면 촬영 장소가 판매자의 집이라는 단서까지 생깁니다.

## 상대가 받는 파일을 확인합니다

서비스에 따라 사진을 올릴 때 위치 정보를 지우기도 합니다. 같은 게시물에서도 작은 사진만 보고 원본에 좌표가 남았는지 판단할 수는 없습니다.

```tree
title: 작은 사진에서만 위치를 지운 예
root:
  t: 올린 사진
  d: 촬영 위치 있음
  children:
    - t: 목록의 작은 사진
      d: 위치 정보 없음
      tone: green
    - t: 원본 다운로드
      d: 촬영 위치 그대로
      tone: orange
```

흰 사진 `test.jpg`를 평소처럼 올립니다. 게시물에서 상대가 받을 수 있는 사진을 작업 폴더에 새 이름으로 내려받습니다. 원본을 따로 받을 수 있다면 그 파일도 받습니다.

내 PC의 작업 폴더에서 앞의 조회 명령을 다시 실행합니다. `test.jpg` 자리에 내려받은 파일 이름을 하나씩 넣습니다. **좌표가 나오면 상대도 그 파일에서 위치를 읽을 수 있습니다.**

## 새로 찍을 때와 이미 찍었을 때

앞으로 찍을 사진에 위치가 필요 없다면 카메라 설정을 바꿉니다.

- 아이폰은 설정 → 개인정보 보호 및 보안 → 위치 서비스 → 카메라에서 ‘안 함’을 고릅니다.
- 안드로이드는 카메라 앱 설정에서 ‘위치 저장’이나 ‘위치 태그’를 끕니다. 기종마다 이름이 조금씩 다릅니다.

이 설정을 바꿔도 이미 찍은 사진에 저장된 좌표는 그대로 남습니다. 아이폰 사진 앱에서는 사진을 고르고 공유 버튼을 누릅니다. ‘옵션’에서 ‘위치’를 끄면 보낼 사진에서만 위치를 뺄 수 있습니다. 옵션 버튼 위에 ‘위치가 포함되지 않음’이 표시되는지 확인합니다.

내 PC의 작업 폴더에서 연습용 JPEG 사진으로 공유할 사본을 만듭니다.

```bash
exiftool -all= -o share.jpg test.jpg
```

`-all=`은 위치뿐 아니라 촬영 시각과 기종 같은 정보도 지웁니다. `-o share.jpg`로 새 파일을 만들었으니 `test.jpg`는 그대로입니다.

내 PC의 작업 폴더에서 같은 명령으로 두 파일을 비교합니다. 아래는 ExifTool 매뉴얼의 출력 형식을 따른 예시입니다.

```console
$ exiftool -n -s3 -f -GPSLatitude -GPSLongitude test.jpg
37.5665
126.978
$ exiftool -n -s3 -f -GPSLatitude -GPSLongitude share.jpg
-
-
```

오류 없이 `-`가 두 줄 나오면 사본에서 위도와 경도를 찾지 못했다는 뜻입니다.

키보드 사진도 JPEG라면 내 PC에 앞에서처럼 빈 작업 폴더를 만듭니다. 그곳에 키보드 사진을 `test.jpg`라는 이름으로 복사합니다. 위의 사본 만들기와 좌표 확인만 반복합니다. 아이폰은 기본으로 HEIC 형식으로 저장합니다. [ExifTool은 HEIC도 읽고 쓸 수 있으니](https://exiftool.org/#supported) 파일 이름을 `test.heic`와 `share.heic`로 바꿔 같은 명령을 씁니다.

사진의 방향 정보도 지워져 세로 사진이 옆으로 누워 보일 수 있습니다. 좌표가 나오지 않으면 `share.jpg`를 열어 사진이 똑바로 보이는지 확인합니다. 누워 보이면 원본에서 방향 정보(`Orientation`)만 다시 가져온 사본을 새 이름으로 만듭니다. `-tagsFromFile @`는 원본 파일에서 태그를 복사하라는 뜻입니다.

```bash
exiftool -all= -tagsFromFile @ -Orientation -o share2.jpg test.jpg
```

`share2.jpg`에서도 좌표 확인을 반복합니다. 똑바로 보이고 좌표가 나오지 않는 사본만 올립니다.

## 서버에서는 어떤 파일을 공개할까

중고 거래 서비스를 만든다면 사진이 올라올 때 서버에서 위치 정보를 지운 사본을 만듭니다. 목록에 쓸 작은 사진도 이 사본에서 만듭니다. 원래 크기로 내려받는 버튼에도 위치를 지운 사본을 연결합니다.

> [!WARNING]
> 파일에서 좌표를 지워도 사진 속 풍경은 그대로입니다. 창밖에 보이는 정류장 이름이나 맞은편 아파트의 동 번호도 살펴보세요.
