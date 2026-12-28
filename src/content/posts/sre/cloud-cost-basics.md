---
title: "클라우드 청구서가 30% 늘었는데 누가 쓴 걸까"
description: "AWS 자원에 팀과 서비스 태그를 붙여 비용을 나누고, 주문 1,000건당 비용으로 성장과 낭비를 가린 뒤 놀고 있는 EBS 볼륨을 안전하게 지웁니다."
category: sre
level: 1
date: 2026-12-28
checked: 2026-12-28
tldr:
  - "AWS에서 비용을 팀과 서비스로 나누려면 자원에 team, service 같은 태그를 붙이고 결제 콘솔에서 비용 할당 태그로 활성화합니다. 지난달 비용에 적용하려면 백필을 요청하고, 태그를 붙이기 전의 비용은 백필해도 나뉘지 않습니다."
  - "총액 대신 주문 1,000건당 비용처럼 일의 양으로 나눈 단위 비용을 보면, 주문이 늘어 생긴 증가와 낭비를 구분할 수 있습니다."
  - "어느 인스턴스에도 붙어 있지 않은 EBS 볼륨은 상태가 available이고, 지울 때까지 요금이 붙습니다. 주인을 확인하고 스냅숏을 떠 둔 뒤 지웁니다."
tags: [클라우드 비용, FinOps, 비용 할당 태그, 단위 비용, EBS, AWS CLI]
needs: [snapshot-growth]
next: [log-retention-cost, capacity-loss]
sources:
  - { t: "AWS, 비용 할당 태그로 비용 나누기", u: "https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/cost-alloc-tags.html" }
  - { t: "AWS, 비용 할당 태그 백필", u: "https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/cost-allocation-backfill.html" }
  - { t: "FinOps Foundation, Unit Economics", u: "https://www.finops.org/framework/capabilities/unit-economics/" }
  - { t: "AWS CLI, describe-volumes의 status 필터와 출력 예시", u: "https://docs.aws.amazon.com/cli/latest/reference/ec2/describe-volumes.html" }
  - { t: "Amazon EBS, 떼어 낸 볼륨에도 붙는 요금", u: "https://docs.aws.amazon.com/ebs/latest/userguide/ebs-detaching-volume.html" }
---

월말에 클라우드 청구서를 열어 보니 지난달보다 30% 늘었습니다. 서비스별로 나눠 볼 방법이 없어서 회의에서는 누가 썼는지를 두고 이야기만 길어집니다.

이 글을 따라 하면 AWS 비용을 팀과 서비스로 나누고, 늘어난 비용이 주문이 늘어서 생긴 것인지 가릴 수 있습니다. 놀고 있는 디스크를 찾아 안전하게 지우는 방법도 봅니다.

## 자원에 태그를 붙여야 비용이 나뉩니다

AWS에서 요금이 붙는 서버와 디스크 같은 것을 자원(resource)이라고 합니다. 태그(tag)는 자원에 붙이는 키와 값 한 쌍입니다. 예를 들어 `team=order`, `service=checkout`, `env=prod`처럼 붙입니다.

AWS CLI v2는 AWS를 명령으로 다루는 도구입니다. 이 도구를 설치하고 권한을 설정한 내 PC(Linux나 macOS)의 터미널에서 인스턴스(AWS의 가상 서버) 하나에 태그를 붙입니다. 같은 키가 이미 있으면 값을 덮어쓰므로, 먼저 EC2 콘솔에서 지금 태그를 확인합니다. AWS CLI 문서에 따르면 성공해도 아무것도 출력하지 않습니다. 되돌릴 때는 적어 둔 옛 값으로 다시 붙이고, 새로 붙인 키는 `aws ec2 delete-tags --resources i-1234567890abcdef0 --tags Key=team`처럼 지웁니다.

```console
$ aws ec2 create-tags --resources i-1234567890abcdef0 \
    --tags Key=team,Value=order Key=service,Value=checkout Key=env,Value=prod
```

태그를 붙이기만 해서는 청구 화면에서 나눠 볼 수 없습니다. Billing and Cost Management 콘솔의 Cost allocation tags 메뉴로 갑니다. 거기서 태그 키 `team`과 `service`를 골라 [활성화](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/activating-tags.html)해야 합니다. 이 메뉴는 조직의 관리 계정이나 조직에 속하지 않은 단독 계정에만 있습니다.

새 태그 키가 이 메뉴에 나타나기까지 최대 24시간이 걸립니다. 활성화한 뒤 비용을 나눠 보는 화면인 Cost Explorer에 반영되기까지도 최대 24시간이 걸립니다.

지난달 비용까지 나누려면 같은 메뉴의 Backfill tags에서 시작 달을 고릅니다. 이번 달부터 지난 12개월까지 고를 수 있습니다. 백필은 지금의 태그 활성 상태만 과거 달에 적용합니다. 자원에 태그를 붙이기 전의 비용은 백필해도 태그 없는 비용으로 남습니다.

## 총액 대신 주문 1,000건당 비용을 봅니다

`service=checkout`으로 나눠 보니 주문 서비스의 비용이 1,000만 원에서 1,300만 원으로 늘었습니다. 이 숫자만으로는 낭비인지 알 수 없습니다. 주문이 늘었다면 비용도 느는 게 정상입니다.

비용을 일의 양으로 나눈 값을 단위 비용이라고 합니다. FinOps Foundation은 거래 1건당, 고객 1명당 비용 같은 예를 듭니다. 지난달 주문이 50만 건이었다면 1,000건당 비용은 1,000만 ÷ 500 = 2만 원입니다.

이번 달 주문이 65만 건이면 1,300만 ÷ 650 = 2만 원으로 그대로입니다. 주문이 늘어 생긴 증가입니다. 주문이 50만 건 그대로라면 1,300만 ÷ 500 = 2.6만 원입니다. 같은 일에 30%를 더 쓴 것이니 낭비를 찾아봅니다.

```bars
title: 주문 1,000건당 비용
desc: 이번 달 비용 1,300만 원, 지난달 1,000만 원인 경우입니다.
rows:
  - { t: 지난달 50만 건, v: 2, label: 2만 원 }
  - { t: 이번 달 65만 건, v: 2, label: 2만 원, tone: green }
  - { t: 이번 달 50만 건, v: 2.6, label: 2.6만 원, tone: red }
```

## 어디에도 붙어 있지 않은 디스크를 찾습니다

EBS 볼륨은 인스턴스에 붙여 쓰는 디스크입니다. 인스턴스를 지울 때 함께 지우도록 설정하지 않은 볼륨은 남습니다. 어느 인스턴스에도 붙어 있지 않으면 상태가 `available`입니다. EBS 문서에 따르면 떼어 낸 볼륨에도 저장 요금이 붙고, 지워야 요금이 멈춥니다.

같은 PC의 터미널에서 질의(query)를 변수에 담습니다. 볼륨 ID, 크기(GiB), 종류, 가용 영역(리전 안의 데이터센터 묶음), `team` 태그의 값을 차례로 고릅니다.

```bash
q="Volumes[].[VolumeId,Size,VolumeType,AvailabilityZone,Tags[?Key=='team'].Value|[0]]"
```

리전은 AWS 데이터센터가 모인 지역입니다. 같은 셸에서 지금 설정된 리전의 `available` 볼륨을 찾습니다. 다른 리전은 `--region`을 붙여 따로 봅니다. 출력은 AWS CLI 문서의 예시 볼륨을 이 질의의 텍스트 형식으로 옮긴 것입니다.

```console
$ aws ec2 describe-volumes --filters Name=status,Values=available \
    --query "$q" --output text
vol-1234567890abcdef0	100	gp2	us-west-2a	None
```

100GiB짜리 볼륨이 놀고 있습니다. 마지막 칸의 `None`은 `team` 태그가 없다는 뜻입니다.

비슷한 낭비가 몇 가지 더 있습니다. 공인 IPv4 주소에는 쓰든 쓰지 않든 [같은 시간당 요금](https://aws.amazon.com/vpc/pricing/)이 붙습니다. 그래서 연결하지 않은 탄력적 IP(고정 공인 IPv4 주소)는 하는 일 없이 요금만 냅니다. 지운 서버가 남긴 스냅숏에도 저장 요금이 붙습니다. 스냅숏을 오래 두면 생기는 문제는 [VM 스냅숏 글](/posts/snapshot-growth/)에 있습니다. CPU를 계속 적게 쓰는 인스턴스는 [Compute Optimizer](https://docs.aws.amazon.com/compute-optimizer/latest/ug/what-is-compute-optimizer.html)가 찾아 줍니다. 계정에서 먼저 켜야 하고, 기본으로 지난 14일의 지표를 봅니다.

## 지우기 전에 되돌릴 길을 남깁니다

`team` 태그가 있으면 그 팀에 먼저 묻습니다. 태그가 없으면 콘솔에서 다른 태그와 만든 시각을 보고 주인을 찾습니다. 주인이 지워도 된다고 하면 스냅숏(볼륨을 복사해 둔 백업)을 먼저 뜹니다.

같은 셸에서 실행합니다. `expires` 태그에는 스냅숏을 지울 날짜를 적습니다. 출력은 AWS CLI 문서의 예시 값을 텍스트 형식으로 옮긴 것입니다.

```console
$ aws ec2 create-snapshot --volume-id vol-1234567890abcdef0 \
    --tag-specifications 'ResourceType=snapshot,Tags=[{Key=expires,Value=2027-01-31}]' \
    --query '[SnapshotId,State]' --output text
snap-0abcdef1234567890	pending
```

스냅숏이 끝날 때까지 기다린 뒤 볼륨을 지웁니다. 두 명령은 성공하면 아무것도 출력하지 않습니다. `wait`는 15초마다 확인해 40번 안에 끝나지 않으면 실패합니다. 그러면 `&&` 뒤의 삭제는 실행되지 않으니 `wait`부터 다시 실행합니다.

```console
$ aws ec2 wait snapshot-completed --snapshot-ids snap-0abcdef1234567890 &&
  aws ec2 delete-volume --volume-id vol-1234567890abcdef0
```

같은 셸에서 처음의 조회를 다시 실행합니다. 남은 `available` 볼륨이 없으면 아무것도 출력하지 않습니다.

```console
$ aws ec2 describe-volumes --filters Name=status,Values=available \
    --query "$q" --output text
```

되돌릴 때는 스냅숏으로 같은 가용 영역에 볼륨을 새로 만듭니다. 종류를 적지 않으면 gp2로 만들어지므로 앞서 본 종류를 적습니다. 새 볼륨은 ID가 다릅니다.

```bash
aws ec2 create-volume --snapshot-id snap-0abcdef1234567890 \
  --availability-zone us-west-2a --volume-type gp2
```

스냅숏에도 저장 요금이 붙으니 `expires` 날짜가 지나면 `aws ec2 delete-snapshot --snapshot-id snap-0abcdef1234567890`으로 지웁니다. CPU가 낮다고 서버 크기를 줄일 때는 [한 대가 빠져도 남은 서버가 버티는지](/posts/capacity-loss/) 함께 계산합니다.
