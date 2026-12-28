---
title: "장애 훈련을 하다가 진짜 장애를 내지 않으려면"
description: "주 DB를 꺼 보는 훈련 전에 정상 상태 지표, 멈출 기준, 되돌리기 담당을 정하고, 경보가 울리면 실험이 저절로 멈추게 합니다."
category: sre
level: 2
date: 2026-12-28
checked: 2026-12-28
tldr:
  - "훈련은 정상 상태 지표를 정하고, 장애를 넣어도 그 값이 유지된다는 가설을 세운 뒤 차이를 보는 실험입니다."
  - "멈출 기준은 시작 전에 정합니다. 지표 경보로 자동으로 멈추는 장치, 누구나 외칠 수 있는 중지 구호, 이름이 적힌 되돌리기 담당을 함께 둡니다."
  - "시험 환경에서 대상 한 대, 짧은 시간으로 시작하고, 중단 조건이 실제로 울리는지 확인한 뒤에 운영으로 넓힙니다. 오류 예산이 남지 않았으면 운영 실험은 미룹니다."
tags: [게임 데이, 카오스 엔지니어링, AWS FIS, 중단 조건, 장애 훈련]
needs: [runbook-toil, slo-error-budget]
next: [dr-tiers, split-brain-fencing]
sources:
  - { t: "AWS Well-Architected REL12-BP05, 게임 데이를 정기적으로 하기", u: "https://docs.aws.amazon.com/wellarchitected/latest/framework/rel12-bp05.html" }
  - { t: "AWS Well-Architected REL12-BP04, 카오스 엔지니어링으로 복원력 시험하기", u: "https://docs.aws.amazon.com/wellarchitected/latest/framework/rel12-bp04.html" }
  - { t: "AWS FIS 사용 설명서, 중단 조건", u: "https://docs.aws.amazon.com/fis/latest/userguide/stop-conditions.html" }
  - { t: "AWS FIS 사용 설명서, 액션과 post action", u: "https://docs.aws.amazon.com/fis/latest/userguide/action-sequence.html" }
  - { t: "Principles of Chaos Engineering", u: "https://principlesofchaos.org/" }
---

오늘은 주문 서비스의 주 DB를 일부러 꺼 보는 훈련 날입니다. 복제본이 30초 안에 주 DB로 올라설 거라고 다들 믿었습니다. 그런데 승격이 4분 넘게 걸렸고, 그동안 운영 주문이 실패했습니다. 언제 멈출지 정한 사람이 없어서 아무도 훈련을 멈추지 못했습니다.

이 글을 읽으면 훈련 전에 무엇을 정해 두는지, 진행표에 무엇을 적는지, 경보가 울리면 실험이 저절로 멈추게 하는 법을 알 수 있습니다.

```spans
title: 그날의 10분
desc: 주 DB를 10분 동안 꺼 두기로 한 훈련에서 일어난 일입니다.
axis: { from: 0, to: 10, step: 2, unit: 분 }
rows:
  - t: 계획
    bars: [{ from: 0, to: 10, t: 주 DB 10분 끄기, tone: blue }]
  - t: 기대한 승격
    bars: [{ from: 0, to: 0.5, t: 30초, tone: green }]
  - t: 실제 승격
    bars: [{ from: 0, to: 4, t: 4분 넘게, tone: red }]
  - t: 운영 주문
    bars: [{ from: 0, to: 4, t: 실패, tone: red }]
```

## 훈련은 결과를 미리 적어 두는 실험입니다

[AWS Well-Architected](https://docs.aws.amazon.com/wellarchitected/latest/framework/rel12-bp05.html)는 게임 데이를 이렇게 정의합니다. 날짜를 정해 운영과 비슷한 환경에 장애를 흉내 내고, 실제 장애 때와 같은 사람과 절차로 대응하는 훈련입니다.

[Principles of Chaos Engineering](https://principlesofchaos.org/)은 이런 실험의 순서를 네 단계로 적습니다. 먼저 평소 상태를 보여 주는 측정값, 곧 정상 상태(steady state)를 정합니다. 장애를 넣어도 그 값이 유지된다는 가설을 세웁니다. 그다음 서버가 꺼지는 것 같은 실제 사건을 넣고, 정상 상태가 달라졌는지 찾아 가설을 반박해 봅니다.

주문 서비스라면 정상 상태는 “1분 동안의 주문 성공률 99.5% 이상”처럼 고객이 겪는 숫자로 정합니다. 가설은 “주 DB 한 대를 꺼도 복제본이 30초 안에 승격해, 주문 성공률이 99.5% 밑으로 1분 넘게 내려가지 않는다”입니다. 처음 장면에는 이 두 문장이 없었습니다. 그래서 몇 분째부터 실패로 볼지 아무도 몰랐습니다.

## 폭발 반경은 가장 작게 시작합니다

폭발 반경(blast radius)은 실험이 영향을 줄 수 있는 범위입니다. 대상 서버 수, 장애를 넣는 시간, 영향을 받는 고객으로 잽니다. Principles of Chaos는 이 범위를 줄이는 일을 실험하는 사람의 책임으로 둡니다. [REL12-BP04](https://docs.aws.amazon.com/wellarchitected/latest/framework/rel12-bp04.html)는 운영이 아닌 환경에서 먼저 중단 조건이 울리는지 확인하고, 처음 운영 실험은 사람이 적은 시간에 하라고 권합니다.

| 단계 | 환경 | 대상 | 시간 | 다음 단계로 가는 조건 |
| --- | --- | --- | --- | --- |
| 1 | 운영과 같게 만든 시험 환경 | 주 DB 1대 | 5분 | 가설이 맞고, 중단 조건이 실제로 실험을 멈춤 |
| 2 | 운영, 사람이 적은 시간 | 복제본 1대 | 5분 | 정상 상태가 유지되고, 알림과 런북이 맞게 동작함 |
| 3 | 운영, 사람이 적은 시간 | 주 DB 1대 | 1단계에서 잰 승격과 되돌리기 시간 | 더 넓히기 전에 회고에서 결과를 검토함 |

1단계에서는 승격 시간뿐 아니라 되돌리는 데 걸리는 시간도 잽니다. 운영에서 실험을 멈춘다고 고객 영향이 바로 끝나지는 않습니다. 되돌리기가 끝날 때까지가 폭발 반경입니다.

오류 예산이 이미 바닥났다면 2단계와 3단계는 미루기로 팀 규칙을 정해 둡니다. 예산이 남지 않았다는 것은 이번 집계 기간에 더 실패할 여유가 없다는 뜻입니다. 계산법은 [오류 예산 글](/posts/slo-error-budget/)에 있습니다.

## 멈출 기준과 담당자는 진행표에 적습니다

REL12-BP05는 날짜, 시각, 시나리오를 관련된 사람에게 미리 알리고, 기술 담당자뿐 아니라 사업 쪽 결정권자도 함께하라고 권합니다. 아래는 그 내용을 한 장에 모은 진행표 예시입니다. 시작 전에 모든 칸이 차지 않으면 시작하지 않습니다.

```text
게임 데이 진행표: 주문 DB 주 서버 정지 (1단계, 시험 환경)

일시        2027-01-12 14:00~14:30, 공지: 주문팀·고객지원·결정권자
정상 상태    1분 주문 성공률 99.5% 이상 (그래프 주소 기록)
가설        주 DB 정지 후 30초 안에 승격, 성공률 저하는 1분 이내
넣을 장애    주 DB 인스턴스 1대 정지, 5분 뒤 자동으로 다시 켬
자동 중단    경보 orders-success-low가 ALARM이면 FIS가 실험을 멈춤
사람 중단    누구든 채팅방에 "훈련 중지"라고 쓰면 진행자가 바로 멈춤
진행자       (이름)    관찰·기록  (이름)
되돌리기     (이름): 런북 "주문 DB 복구"대로 실행, 실패하면 2차 당직에게
기록할 것    정지 시각, 알림 시각, 승격 끝난 시각, 성공률 회복 시각
```

## 경보가 울리면 실험이 저절로 멈추게 합니다

AWS FIS(Fault Injection Service)는 AWS 자원에 장애를 넣는 서비스입니다. [중단 조건](https://docs.aws.amazon.com/fis/latest/userguide/stop-conditions.html)(stop condition)은 CloudWatch 경보로 정합니다. 실험 중에 경보가 울리면 FIS가 실험을 멈추고, 멈춘 실험은 다시 이어 갈 수 없습니다.

내 PC의 Bash에서 AWS CLI로 시험 환경 계정에 접속해 둡니다. 주문 앱이 1분마다 `Shop` 네임스페이스에 `OrderSuccessRate`(%)를 올린다고 가정합니다. 아래 경보는 1분 평균이 99.5% 미만인 구간이 두 번 이어지면 울립니다. 값이 아예 안 올라와도 울리게 `breaching`으로 둡니다. [CLI 문서](https://docs.aws.amazon.com/cli/latest/reference/cloudwatch/put-metric-alarm.html)에 따르면 같은 이름의 경보가 있으면 덮어쓰므로, 그 이름의 경보가 0개일 때만 만듭니다.

```bash
[ "$(aws cloudwatch describe-alarms --alarm-names orders-success-low \
    --query 'length(MetricAlarms)' --output text)" = 0 ] &&
aws cloudwatch put-metric-alarm --alarm-name orders-success-low \
  --namespace Shop --metric-name OrderSuccessRate --statistic Average \
  --period 60 --evaluation-periods 2 --threshold 99.5 \
  --comparison-operator LessThanThreshold --treat-missing-data breaching
```

같은 PC에서 빈 작업 폴더를 만들고 실험 템플릿을 저장합니다. 대상은 `role=orders-db-primary` 태그가 붙은 인스턴스 가운데 한 대(`COUNT(1)`)이고, 5분(`PT5M`) 뒤에 다시 켭니다. 계정 번호 `123456789012`는 AWS 문서의 예시 값입니다. 리전, 계정 번호, 역할 이름을 자기 것으로 바꿉니다. [FIS 액션 문서](https://docs.aws.amazon.com/fis/latest/userguide/fis-actions-reference.html#stop-instances)에 따르면 이 역할에는 `ec2:StopInstances`, `ec2:StartInstances`, `ec2:DescribeInstances` 권한이 필요합니다. 디스크가 KMS로 암호화돼 있으면 `kms:CreateGrant`도 줍니다.

```bash
work=$(mktemp -d) && cd "$work" &&
cat > template.json <<'EOF'
{
  "description": "game day 1: stop orders primary DB",
  "targets": {
    "primaryDb": {
      "resourceType": "aws:ec2:instance",
      "resourceTags": { "env": "test", "role": "orders-db-primary" },
      "selectionMode": "COUNT(1)"
    }
  },
  "actions": {
    "stopPrimary": {
      "actionId": "aws:ec2:stop-instances",
      "parameters": { "startInstancesAfterDuration": "PT5M" },
      "targets": { "Instances": "primaryDb" }
    }
  },
  "stopConditions": [
    {
      "source": "aws:cloudwatch:alarm",
      "value": "arn:aws:cloudwatch:us-east-1:123456789012:alarm:orders-success-low"
    }
  ],
  "roleArn": "arn:aws:iam::123456789012:role/fis-game-day"
}
EOF
```

`startInstancesAfterDuration`는 액션 매개변수 안에 두는 되돌리기 설정입니다. [FIS 문서](https://docs.aws.amazon.com/fis/latest/userguide/action-sequence.html)는 이런 설정을 post action이라고 부릅니다. [실험을 손으로 멈추면](https://docs.aws.amazon.com/fis/latest/userguide/stop-experiment.html) 끝나지 않은 post action을 마친 뒤에 멈춘다고 문서에 적혀 있습니다. 중단 조건으로 멈출 때도 그렇게 되는지는 FIS 문서에 적혀 있지 않습니다. 그래서 인스턴스가 다시 켜지는지 1단계에서 직접 확인하고, 켜지지 않으면 되돌리기 담당이 손으로 켭니다.

새 경보는 `INSUFFICIENT_DATA`로 시작합니다. 같은 폴더에서 경보가 `OK`로 바뀌었는지 보고, 템플릿을 만들어 실험을 시작합니다. 몇 분 뒤 다시 상태를 봅니다. 값은 CloudWatch와 FIS API 문서가 정한 상태 이름에서 고른 예시입니다.

```console
$ aws cloudwatch describe-alarms --alarm-names orders-success-low \
    --query 'MetricAlarms[0].StateValue' --output text
OK
$ tpl=$(aws fis create-experiment-template --cli-input-json file://template.json \
    --query experimentTemplate.id --output text)
$ exp=$(aws fis start-experiment --experiment-template-id "$tpl" \
    --query experiment.id --output text)
$ aws fis get-experiment --id "$exp" --query experiment.state.status --output text
running
```

1단계에서 꼭 볼 것은 중단 조건이 정말 실험을 멈추는지입니다. 승격이 늦어져 경보가 울렸다면 같은 명령의 결과가 `stopping`을 거쳐 `stopped`로 바뀌어야 합니다. [FIS 튜토리얼](https://docs.aws.amazon.com/fis/latest/userguide/fis-tutorial-run-cpu-stress.html)에 따르면 콘솔에는 “Experiment halted by stop condition”이 보입니다.

```console
$ aws fis get-experiment --id "$exp" --query experiment.state.status --output text
stopped
```

경보가 울렸는데도 `running`이 그대로면 진행표의 사람 중단으로 넘어갑니다. 진행자가 같은 PC에서 `aws fis stop-experiment --id "$exp"`를 실행합니다.

> [!WARNING]
> 복제본이 이미 승격한 뒤에 옛 주 DB가 다시 켜지면 주 DB가 두 대가 될 수 있습니다. 다시 켜진 서버가 복제본으로 돌아가는지 1단계에서 확인합니다. 막는 방법은 [스플릿 브레인 글](/posts/split-brain-fencing/)에서 다룹니다.

FIS를 쓰지 않는 환경이라면 정해진 시간이 지나면 저절로 풀리는 장애부터 고릅니다. 방화벽 규칙처럼 접속까지 끊을 수 있는 변경은 [원격 방화벽 글](/posts/remote-firewall-rollback/)처럼 자동 원복을 먼저 예약합니다.

## 끝나면 숫자를 남기고 런북을 고칩니다

진행표의 기록 칸을 채웁니다. 실험 전후의 주문 성공률 그래프를 나란히 놓고 가설과 견줍니다. 경보와 알림이 몇 분 만에 울렸는지, 되돌리기 담당이 런북만 보고 복구했는지도 적습니다.

REL12-BP05는 탓하지 않는 회고로 배운 점을 모으고, 그 결과를 복구 절차와 런북에 반영하라고 권합니다. 승격이 4분 걸렸다면 그 시간이 왜 걸렸는지가 다음 할 일입니다. 런북을 따라 할 수 있게 고치는 법은 [런북 글](/posts/runbook-toil/)에 있습니다.

시험 환경 실험이 끝나면 같은 PC의 작업 폴더에서 템플릿과 경보를 지우고 폴더를 정리합니다.

```bash
aws fis delete-experiment-template --id "$tpl" &&
aws cloudwatch delete-alarms --alarm-names orders-success-low &&
cd / && rm -r -- "$work"
```
