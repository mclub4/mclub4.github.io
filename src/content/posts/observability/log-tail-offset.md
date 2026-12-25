---
title: "로그 수집기를 다시 띄우면 왜 옛 로그가 또 들어올까"
description: "수집기가 파일마다 읽은 위치를 어디에 적는지, 그 파일이 언제 사라지는지 확인하고 위치 파일을 노드 디스크로 옮깁니다."
category: observability
level: 2
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "Alloy의 loki.source.file은 파일마다 읽은 바이트 위치를 `--storage.path` 아래 positions.yml에 적습니다. 저장된 위치가 없으면 기본값으로 파일을 처음부터 읽습니다."
  - "위치 파일을 컨테이너 안에 두면 컨테이너가 다시 시작할 때, emptyDir에 두면 파드를 다시 만들 때 사라집니다. 노드의 hostPath에 두면 같은 노드에 다시 뜬 파드가 이어 읽습니다."
  - "API로 로그를 받는 loki.source.kubernetes를 DaemonSet으로 띄우면서 대상을 자기 노드로 좁히지도, clustering을 켜지도 않으면 수집기마다 클러스터 전체의 파드 로그를 받습니다."
tags: [Grafana Alloy, Loki, 로그 수집, positions, hostPath, DaemonSet]
needs: [collector-queue, emptydir-memory, logrotate]
next: [cardinality, daemonset-rollout]
sources:
  - { t: "카카오페이 기술 블로그, 로그 수집기가 왜 자꾸 OOM으로 죽었나", u: "https://tech.kakaopay.com/post/no-more-oom-log-pipeline/" }
  - { t: "Grafana Alloy v1.23.0 문서, loki.source.file", u: "https://github.com/grafana/alloy/blob/v1.23.0/docs/sources/reference/components/loki/loki.source.file.md" }
  - { t: "Grafana Alloy v1.23.0 소스, 위치 파일 읽기와 쓰기", u: "https://github.com/grafana/alloy/blob/v1.23.0/internal/component/loki/source/internal/positions/positions.go" }
  - { t: "Fluent Bit 문서, tail 입력의 DB 옵션", u: "https://docs.fluentbit.io/manual/data-pipeline/inputs/tail" }
  - { t: "Loki v3.7.11 소스, entry too far behind를 판단하는 코드", u: "https://github.com/grafana/loki/blob/v3.7.11/pkg/ingester/stream.go#L442-L444" }
---

노드마다 하나씩 띄운 로그 수집기가 메모리 한도에 걸려 죽었다 살아나기를 되풀이합니다. 수집기 로그에는 Loki가 거절했다는 `entry too far behind`가 쌓입니다. 몇 달 전에 배포한 파드의 옛 로그가 지금 다시 들어오고 있습니다.

어느 회사의 사고 보고서([카카오페이 기술 블로그](https://tech.kakaopay.com/post/no-more-oom-log-pipeline/))에 나온 장면입니다. 이 글에서는 수집기가 읽은 위치를 어디에 적는지, 그 기록이 언제 사라지는지 확인하고, 기록을 노드 디스크로 옮깁니다.

## 수집기는 파일마다 읽은 위치를 적어 둡니다

컨테이너가 표준 출력에 쓴 로그는 노드의 `/var/log/pods/<네임스페이스>_<파드>_<UID>/<컨테이너>/0.log` 같은 파일에 쌓입니다. 파일 끝에 붙는 줄을 이어 읽는 방식을 tail이라고 합니다.

Grafana Alloy에서 이 일을 하는 컴포넌트가 `loki.source.file`입니다. Alloy는 파일마다 몇 바이트까지 읽었는지를 위치 파일 `positions.yml`에 적습니다. [v1.23.0 문서](https://github.com/grafana/alloy/blob/v1.23.0/docs/sources/reference/components/loki/loki.source.file.md#component-behavior)에 따르면 이 파일은 `--storage.path` 아래, 컴포넌트 이름으로 된 폴더에 있습니다.

Helm 차트로 `alloy` 네임스페이스에 설치한 수집기입니다. kubectl과 jq가 있는 내 PC에서 빈 작업 폴더를 만들고 지금의 DaemonSet을 저장합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
kubectl -n alloy get ds alloy -o json > ds-before.json
```

같은 폴더에서 `alloy` 컨테이너의 실행 인자와 마운트한 경로를 읽습니다. 출력은 Alloy v1.23.0 저장소에 든 차트의 기본값과 템플릿을 따른 예시입니다.

```console
$ c='.spec.template.spec.containers[] | select(.name == "alloy")'
$ jq -r "$c | .args[]" ds-before.json | grep storage
--storage.path=/tmp/alloy
$ jq -r "$c | .volumeMounts[].mountPath" ds-before.json
/etc/alloy
```

차트의 기본 저장 경로 `/tmp/alloy`는 마운트 목록에 없으니 컨테이너 자신의 파일 시스템에 있습니다.

## 위치 파일을 둔 곳마다 사라지는 때가 다릅니다

쿠버네티스는 컨테이너가 죽으면 [빈 파일 시스템으로](https://kubernetes.io/docs/concepts/storage/volumes/#why-volumes-are-important) 다시 시작합니다. [emptyDir](/posts/emptydir-memory/)은 파드에 묶인 임시 볼륨이라 컨테이너가 다시 시작해도 남고, 파드를 지우면 사라집니다.

```compare
title: 위치 파일을 둔 곳과 사라지는 때
panels:
  - t: 컨테이너 안
    tone: red
    sub: "차트 기본값 `/tmp/alloy`"
    list:
      - OOM으로 컨테이너가 다시 시작할 때
      - 파드를 다시 만들 때
  - t: emptyDir
    tone: orange
    sub: 파드에 묶인 볼륨
    list:
      - 배포, 축출, 삭제로 파드를 다시 만들 때
  - t: hostPath
    tone: green
    sub: 노드 디스크의 폴더
    list:
      - 노드를 교체할 때
    note: 이때는 그 노드의 로그 파일도 함께 사라집니다.
```

`loki.source.file`은 저장된 위치가 없으면 `tail_from_end`의 기본값 `false`에 따라 파일을 처음부터 읽습니다. 몇 달째 떠 있는 파드도 지금 쓰는 로그 파일 안의 줄을 다시 보냅니다. 위치는 경로와 레이블을 함께 열쇠로 삼아 레이블이 바뀌어도 처음부터 읽습니다.

위치 파일이 남아도 조금은 다시 보냅니다. Alloy는 위치를 [10초마다](https://github.com/grafana/alloy/blob/v1.23.0/internal/component/loki/source/internal/positions/positions.go#L17) 쓰므로, 강제 종료되면 마지막 저장 뒤에 보낸 줄이 다시 나갑니다.

Fluent Bit의 tail 입력은 [`DB` 옵션](https://docs.fluentbit.io/manual/data-pipeline/inputs/tail#database-file)에 적은 SQLite 파일에 inode와 위치를 저장합니다. 저장된 위치가 없으면 시작할 때 있던 파일은 `read_from_head`의 기본값 `false`에 따라 끝부터 읽습니다. 다시 보내지는 않지만 멈춘 동안 쌓인 줄을 놓칩니다. 시작 뒤 새로 찾은 파일은 v5.2.2 기본값으로 처음부터 읽습니다. 아래는 Fluent Bit 문서에 나온 조회 결과입니다.

```text
sqlite> SELECT * FROM in_tail_files;
id     name                              offset        inode         created
-----  --------------------------------  ------------  ------------  ----------
1      /var/log/syslog                   73453145      23462108      1480371857
```

## Loki는 너무 늦게 온 줄을 거절합니다

Loki에서 레이블 조합이 같은 로그의 묶음을 스트림이라고 합니다. Loki v3.7.11은 [스트림에 들어온 가장 늦은 시각](https://github.com/grafana/loki/blob/v3.7.11/pkg/ingester/stream.go#L442-L444)에서 `max_chunk_age`의 절반을 뺀 시각보다 오래된 줄을 거절합니다. 이때 응답에 `entry too far behind`가 담깁니다. `max_chunk_age`가 기본값 2시간이면 가장 늦은 줄보다 1시간 넘게 앞선 줄이 거절됩니다.

다시 읽은 줄 가운데 이 기준보다 오래된 줄은 거절되고, 수집기는 이를 버린 줄로 셉니다. 보고서는 드롭 8.9억 건에 중복이 있을 수 있다고 합니다.

## API로 읽으면 같은 로그를 노드 수만큼 받을 수 있습니다

보고서의 수집기는 쿠버네티스 API로 파드 로그를 받는 `loki.source.kubernetes`를 썼습니다. 대상은 클러스터의 모든 파드였고 [clustering](https://github.com/grafana/alloy/blob/v1.23.0/docs/sources/reference/components/loki/loki.source.kubernetes.md#clustering)은 꺼져 있었습니다. clustering을 켜면 수집기들이 대상을 나눠 맡습니다.

```map
title: 노드 세 대에서 clustering을 끄고 API로 읽을 때
size: [12, 5]
nodes:
  - { id: api, x: 0, y: 1.6, w: 3, h: 1.8, t: API 서버, d: 파드 로그 스트림, tone: ink }
  - { id: a, x: 7, y: 0, w: 5, h: 1.3, t: node-01 수집기, d: 모든 파드 로그, tone: red }
  - { id: b, x: 7, y: 1.85, w: 5, h: 1.3, t: node-02 수집기, d: 모든 파드 로그, tone: red }
  - { id: c, x: 7, y: 3.7, w: 5, h: 1.3, t: node-03 수집기, d: 모든 파드 로그, tone: red }
edges:
  - { from: api, to: a, tone: red }
  - { from: api, to: b, tone: red }
  - { from: api, to: c, tone: red }
foot: 같은 로그 한 줄을 세 수집기가 각자 받아 Loki에 보냅니다.
```

노드가 20대면 같은 로그를 20번 받아 보냅니다. 보고서는 각 수집기가 자기 노드의 `/var/log/pods`만 읽게 바꿨습니다. API 방식을 계속 쓴다면 대상을 자기 노드의 파드로 좁히거나 clustering을 켭니다.

## 파일 이름이 바뀌면 inode로 알아챕니다

kubelet은 로그 파일이 `containerLogMaxSize`(기본 10Mi)를 넘으면 [이름을 바꿉니다](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/logs/container_log_manager.go#L425-L444). `0.log`는 `0.log.20261226-093000`처럼 시각이 붙은 이름이 되고, 컨테이너 런타임이 새 `0.log`를 엽니다. 이름만 바뀌고 inode는 그대로입니다([logrotate 글](/posts/logrotate/)).

Alloy는 실행 중에 경로가 가리키는 파일과 열어 둔 파일의 장치와 inode 번호를 [비교합니다](https://github.com/grafana/alloy/blob/v1.23.0/internal/component/loki/source/file/internal/tail/block.go#L76-L78). 다르면 옛 파일의 남은 줄을 마저 읽고 새 파일을 처음부터 읽습니다. 경로 패턴이 `*.log`라서 이름이 바뀐 파일을 새 대상으로 다시 읽지도 않습니다.

## 위치 파일을 노드 디스크로 옮깁니다

보고서는 clustering 켜기, 노드의 파일 직접 읽기, 위치 파일을 hostPath에 두기를 함께 배포했습니다. 운영 클러스터의 수집기 평균 RSS는 1,172Mi에서 564Mi로 줄었지만, 같은 기간에 레이블과 청크 설정도 바꿔 변경별 효과는 나눠 재지 못했습니다.

hostPath는 노드의 폴더를 파드에 붙이는 볼륨입니다. Pod Security의 baseline 기준은 hostPath를 막으므로 수집기 네임스페이스가 이를 허용해야 합니다.

내 PC의 같은 작업 폴더에 지금 값을 저장하고 되돌아갈 판 번호를 확인합니다.

```bash
helm -n alloy get values alloy -o yaml > values-before.yaml &&
helm -n alloy history alloy --max 3
```

같은 폴더에 `alloy-values.yaml`을 씁니다. 설정은 [Alloy 문서의 쿠버네티스 로그 예제](https://github.com/grafana/alloy/blob/v1.23.0/docs/sources/collect/logs-in-kubernetes.md)를 파일 수집으로 바꾼 것입니다. 차트가 `HOSTNAME`에 넣어 주는 노드 이름으로 자기 노드의 파드만 고릅니다. Loki 주소는 자기 환경에 맞게 바꿉니다.

```yaml
alloy:
  storagePath: /var/lib/alloy/data
  mounts:
    varlog: true
    extra:
      - name: alloy-data
        mountPath: /var/lib/alloy/data
  configMap:
    content: |
      discovery.kubernetes "pods" {
        role = "pod"
        selectors {
          role  = "pod"
          field = "spec.nodeName=" + sys.env("HOSTNAME")
        }
      }
      discovery.relabel "pod_logs" {
        targets = discovery.kubernetes.pods.targets
        rule {
          source_labels = ["__meta_kubernetes_namespace"]
          target_label  = "namespace"
        }
        rule {
          source_labels = ["__meta_kubernetes_pod_container_name"]
          target_label  = "container"
        }
        rule {
          source_labels = ["__meta_kubernetes_pod_uid", "__meta_kubernetes_pod_container_name"]
          separator     = "/"
          target_label  = "__path__"
          replacement   = "/var/log/pods/*$1/*.log"
        }
      }
      loki.source.file "pod_logs" {
        targets    = discovery.relabel.pod_logs.output
        forward_to = [loki.write.default.receiver]
        file_match {
          enabled = true
        }
      }
      loki.write "default" {
        endpoint {
          url = "http://loki-gateway.loki.svc/loki/api/v1/push"
        }
      }
controller:
  updateStrategy:
    type: OnDelete
  volumes:
    extra:
      - name: alloy-data
        hostPath:
          path: /var/lib/alloy-data
          type: DirectoryOrCreate
```

`OnDelete`로 두면 파드를 지운 노드만 새 인자와 볼륨으로 뜹니다. 다만 Alloy 설정은 모든 파드가 함께 쓰는 ConfigMap이라 config-reloader가 옛 파드에도 곧 적용합니다. `/var/log`가 없는 옛 파드는 옮길 때까지 로그를 모으지 못합니다. 이미 `loki.source.file`을 쓰면 values에서 `configMap`을 뺍니다. 같은 폴더에서 지금 설치된 차트 판(`helm -n alloy list`의 CHART 열)을 `--version`에 적어 올립니다. 1.17.0은 Alloy v1.23.0 저장소에 든 차트의 판입니다.

```bash
helm -n alloy upgrade alloy grafana/alloy --version 1.17.0 \
  --reuse-values -f alloy-values.yaml
```

`node-01`의 수집기 파드만 지우고 새 파드가 뜨면 위치 파일을 읽습니다. 출력의 형식은 [Alloy의 위치 파일 시험 코드](https://github.com/grafana/alloy/blob/v1.23.0/internal/component/loki/source/internal/positions/positions_test.go#L20-L25)를 따랐습니다. 경로와 레이블은 예시입니다.

```console
$ sel='app.kubernetes.io/name=alloy'; on='--field-selector=spec.nodeName=node-01'
$ kubectl -n alloy delete pod -l "$sel" "$on"
$ sleep 5
$ kubectl -n alloy wait pod -l "$sel" "$on" --for=condition=Ready --timeout=120s
$ pod=$(kubectl -n alloy get pod -l "$sel" "$on" -o name)
$ p=/var/lib/alloy/data/loki.source.file.pod_logs/positions.yml
$ kubectl -n alloy exec "$pod" -c alloy -- cat "$p"
positions:
  ? path: /var/log/pods/shop_web-0_.../web/0.log
    labels: '{container="web", namespace="shop"}'
  : "17623"
```

처음 옮긴 직후에는 저장된 위치가 없어 지금 파일을 한 번 처음부터 읽습니다. 20초쯤 뒤 위의 명령을 다시 실행해 파드를 한 번 더 지웁니다. 이번에는 위치 값이 0으로 돌아가지 않고 앞서 본 값 이상이어야 합니다. 같은 셸에서 새 파드의 로그에 거절 응답이 없는지도 셉니다.

```console
$ kubectl -n alloy logs "$pod" -c alloy | grep -c 'entry too far behind'
0
```

나머지 노드도 파드를 한 대씩 지워 옮깁니다. 다 옮긴 뒤 values의 `type`을 `RollingUpdate`로 바꿔 다시 올리면 원래 방식으로 돌아갑니다. 되돌릴 때는 `helm -n alloy rollback alloy`로 바로 앞 판으로 돌리고, 파드가 바뀌지 않으면 한 대씩 지웁니다. 끝나면 `cd / && rm -r -- "$work"`로 작업 폴더를 지웁니다.

> [!WARNING]
> DaemonSet의 `maxSurge`를 1 이상으로 두면 한 노드에 새 파드와 옛 파드가 잠시 함께 떠서 같은 위치 파일을 씁니다. 기본값은 0입니다. `tail_from_end = true`로 처음 한 번의 재전송을 피할 수도 있지만, 새로 생긴 파드의 로그도 끝부터 읽어 앞줄을 놓칠 수 있습니다.
