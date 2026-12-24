---
title: "사진 한 장으로 집 위치가 드러나는 이유"
description: "중고 거래 글에 올린 사진에 촬영 장소가 남았는지 확인하고 공유할 사본에서 위치 정보를 지웁니다."
category: security
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "카메라가 사진 파일에 촬영 장소의 위도와 경도를 적어 두기도 합니다. 집에서 찍은 원본을 그대로 보내면 받는 사람도 그 위치를 지도에서 찾을 수 있습니다."
  - "공유할 때 위치를 빼고, 상대가 내려받는 파일에 좌표가 남았는지 확인합니다."
tags: [EXIF, GPS, 사진, 위치 정보, exiftool]
needs: []
next: [qr-menu, incognito]
sources:
  - { t: "Apple 사진 앱에서 위치 메타데이터 관리하기", u: "https://support.apple.com/ko-kr/guide/personal-safety/ips0d7a5df82/web" }
  - { t: "Google 포토 카메라 위치 설정 변경하기", u: "https://support.google.com/photos/answer/9921876?co=GENIE.Platform%3DAndroid&hl=ko" }
  - { t: "ExifTool GPS 항목 정의", u: "https://github.com/exiftool/exiftool/blob/master/lib/Image/ExifTool/GPS.pm" }
  - { t: "ExifTool 매뉴얼", u: "https://manpages.debian.org/trixie/libimage-exiftool-perl/exiftool.1p.en.html" }
  - { t: "서울시청 부근의 위도와 경도", u: "https://antipode.com/pages/seoul-coordinates" }
---

중고로 팔 키보드를 집에서 찍습니다. 책상 위에 흰 종이를 깔고 키보드만 화면에 꽉 채웁니다. 흠집까지 잘 보이게 중고 거래 글에 사진을 원본으로 올립니다. 사진에 방 안도 창밖도 안 보이는데 집이 어디인지 알 수 있을까요?

## 흰 사진 한 장을 열어 봅니다

흰색으로만 채운 사진 파일에 서울시청 부근의 좌표를 넣었습니다. 화면에는 흰색만 보입니다. 같은 파일에서 촬영 위치를 읽어 봅니다.

```console
$ python3 gps.py
GPSLatitudeRef N
GPSLatitude (37.0, 33.0, 59.4)
GPSLongitudeRef E
GPSLongitude (126.0, 58.0, 40.8)
```

앞의 두 줄은 북위 37도 33분 59.4초입니다. 뒤의 두 줄은 동경 126도 58분 40.8초입니다. 지도에서 찾기 쉽게 소수로 쓰면 `37.5665, 126.9780`입니다. 이 두 숫자를 지도 앱 검색창에 붙여 넣으면 서울시청 근처가 나옵니다.

위에서 쓴 `gps.py`는 아래 네 줄입니다. 파이썬에서 사진 파일을 다루는 도구인 Pillow로 `sample.jpg`를 읽습니다.

```python
from PIL import Image, ExifTags

gps = Image.open("sample.jpg").getexif().get_ifd(ExifTags.IFD.GPSInfo)
for key, value in gps.items():
    print(ExifTags.GPSTAGS[key], value)
```

## 사진에 좌표가 왜 들어갈까

휴대폰 사진 앱에서 지도를 열면 여행지별로 사진을 모아 볼 수 있습니다. 카메라가 촬영 장소를 사진 파일에 적어 두면 가능한 일입니다.

사진 파일에 촬영 시각이나 카메라 기종 같은 정보를 기록하는 표준이 **EXIF**입니다. 카메라에서 위치 저장을 켜면 위도와 경도도 기록할 수 있습니다. 위에서 읽은 좌표도 EXIF의 GPS 항목에 들어 있습니다.

좌표만 보고는 그곳이 누구 집인지 알 수 없습니다. 그런데 판매 글에 “집에서 방금 찍었습니다”라고 쓰면 어떨까요? 키보드를 찍은 곳이 판매자의 집이라는 단서까지 생깁니다.

## 상대가 받는 파일을 확인합니다

서비스에 따라 사진을 올릴 때 위치 정보를 지우기도 합니다. 메신저에서 ‘원본 보내기’를 고르면 좌표가 남을 수 있습니다. 앱을 업데이트하면 처리 방식도 달라질 수 있습니다.

```tree
title: 한 게시물에서 두 파일을 받을 수 있습니다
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

집에서 찍은 사진을 올리기 전에 예시 좌표로 시험해 봅니다. 사진 파일의 부가 정보를 읽고 쓰는 도구가 `exiftool`입니다. 이 도구로 그림판에서 흰색으로 채워 저장한 파일 `paper.jpg`에 서울시청 부근의 좌표를 넣어 봅니다.

```bash
exiftool -GPSLatitude=37.5665 -GPSLatitudeRef=N \
  -GPSLongitude=126.9780 -GPSLongitudeRef=E -o test.jpg paper.jpg
exiftool -n -GPSLatitude -GPSLongitude test.jpg
```

첫 번째 명령은 사본 `test.jpg`를 만듭니다. 다음 명령은 그 사본에서 위도와 경도를 읽습니다. `-n`을 붙이면 좌표가 소수로 나옵니다.

두 숫자가 나오면 `test.jpg`를 평소처럼 올립니다. 이제 게시물에서 사진을 내려받습니다. 마지막 명령의 `test.jpg` 자리에 내려받은 파일 이름을 넣고 다시 실행합니다. **같은 숫자가 나오면 상대도 촬영 위치를 볼 수 있습니다.** 원본을 따로 받을 수 있다면 그 파일도 확인합니다.

## 새로 찍을 때와 이미 찍었을 때

앞으로 찍을 사진에 위치가 필요 없다면 카메라 설정을 바꿉니다.

- 아이폰은 설정 → 개인정보 보호 및 보안 → 위치 서비스 → 카메라에서 ‘안 함’을 고릅니다.
- 안드로이드는 카메라 앱 설정에서 ‘위치 저장’이나 ‘위치 태그’를 끕니다. 기종마다 이름이 조금씩 다릅니다.

이미 찍은 사진에는 좌표가 그대로 남습니다. 아이폰 사진 앱에서는 사진을 고르고 공유 버튼을 누릅니다. ‘옵션’에서 ‘위치’를 끄면 원본에는 위치를 남겨 두고 보낼 사진에서만 뺄 수 있습니다.

컴퓨터에서 JPEG 사진의 위치 정보를 지울 때도 `exiftool`을 씁니다.

```bash
exiftool -all= -o share.jpg test.jpg
exiftool -n -GPSLatitude -GPSLongitude share.jpg
```

`-all=`은 위치뿐 아니라 촬영 시각과 기종 같은 정보도 지웁니다. `-o share.jpg`로 새 파일을 만들었으니 `test.jpg`는 그대로입니다. 사진의 방향 정보도 지워져 세로 사진이 옆으로 누워 보일 수 있습니다. `share.jpg`를 열어 사진이 똑바로 보이는지 확인합니다. 두 번째 명령을 실행해 봅니다. 오류 메시지도 좌표도 나오지 않으면 `share.jpg`만 올립니다.

## 서버에서는 어떤 파일을 공개할까

중고 거래 서비스를 만든다면 사진이 올라올 때 서버에서 위치 정보를 지운 사본을 만듭니다. 목록에 쓸 작은 사진도 이 사본에서 만듭니다. 원래 크기로 내려받는 버튼은 어디에 연결해야 할까요? 처음 받은 파일을 그대로 보내면 좌표도 따라갑니다. 이 버튼에도 위치를 지운 사본을 연결합니다.

> [!WARNING]
> 파일에서 좌표를 지워도 사진 속 풍경은 그대로입니다. 창밖에 보이는 정류장 이름이나 맞은편 아파트의 동 번호도 살펴보세요.
