// 공부 순서. slug를 읽을 차례대로 적는다. 아직 없는 글은 화면에서 저절로 빠진다.
export type Path = { id: string; name: string; about: string; posts: string[] };
export const PATHS: Path[] = [
  { id: 'first-steps', name: '리눅스 첫걸음', about: '서버에 처음 접속한 날부터 내 프로그램을 서비스로 띄우기까지', posts: ['first-commands', 'directories', 'permissions', 'pipes-redirect', 'exit-256', 'crlf-ssh-key', 'signals', 'systemd-service', 'deleted-but-full'] },
  { id: 'connect', name: '접속이 안 될 때', about: 'IP 주소 읽기에서 시작해 끊기는 지점을 스스로 찾기까지', posts: ['subnet-cidr', 'url-to-page', 'refused-vs-timeout', 'tcp-handshake', 'dns-ttl', 'certificate-chain', 'time-wait', 'l4-l7', 'mtu-black-hole'] },
  { id: 'kubernetes', name: '쿠버네티스 처음부터', about: '컨테이너 하나에서 시작해 배포, 장애, 클러스터 안쪽까지', posts: ['container-is-a-process', 'reconcile-loop', 'pod-deployment-service', 'pod-status', 'requests-limits', 'probes', 'graceful-shutdown-502', 'gateway-api', 'cluster-ip', 'etcd-quorum', 'k8s-2027-stack'] },
  { id: 'server-room', name: '서버실에서 GPU까지', about: '랜선과 디스크부터 액체로 식히는 AI 서버까지', posts: ['lan-cable', 'server-anatomy', 'latency-numbers', 'raid-not-backup', 'ssd-lifespan', 'bmc', 'pcie-lanes', 'numa', 'gpu-sharing', 'llm-serving', 'liquid-cooling'] },
  { id: 'intruder', name: '해커는 어떻게 들어올까', about: '실제 침해 사고를 따라가며 막는 방법 배우기', posts: ['tmp-first', 'exposed-db', 'kubeflow-miner', 'miner-proxy', 'npm-whitespace', 'fake-recruiter', 'xz-backdoor', 'hypervisor-attack', 'use-after-free'] },
  { id: 'deploy', name: '배포 자동화', about: '커밋 하나가 서버에 닿기까지 사람이 하던 일을 도구에 맡기기', posts: ['git-is-snapshots', 'github-actions', 'ansible-idempotent', 'terraform-state', 'image-layers', 'argo-cd-gitops', 'deploy-strategies', 'vault-dynamic-secrets'] },
  { id: 'on-call', name: '장애 당번이 되었다면', about: '무엇을 재고, 언제 알리고, 알림을 받은 뒤에 무엇을 할지', posts: ['slo-error-budget', 'logs-metrics-traces', 'prometheus-rate', 'p99', 'alert-design', 'first-15-minutes', 'retry-storm', 'postmortem', 'backup-restore'] },
  { id: 'kernel', name: '커널 안쪽 들여다보기', about: '파일 디스크립터에서 스케줄러, 패킷 경로, eBPF까지', posts: ['everything-is-a-file', 'free-memory', 'load-average', 'nice-value', 'red-black-tree', 'epoll', 'ring-buffer', 'nic-rx-path', 'page-cache-fsync', 'ebpf', 'vm-create-button'] },
  { id: 'measure', name: '숫자로 서비스 재기', about: 'SLO를 정하고, 가용성과 대기열을 계산하고, 장애 지표를 바르게 읽기', posts: ['slo-error-budget', 'sli-where', 'nines-math', 'p99', 'littles-law', 'utilization-latency', 'mttr-trap', 'dora-metrics'] },
  { id: 'observability', name: '관측 도구 깊이 보기', about: '지표의 종류부터 PromQL의 함정, 분산 추적, 플레임 그래프까지', posts: ['logs-metrics-traces', 'metric-types', 'pull-vs-push', 'prometheus-rate', 'staleness', 'cardinality', 'histogram-quantile-error', 'trace-context', 'tail-sampling', 'flame-graph'] },
  { id: 'compression', name: '압축은 어떻게 줄일까', about: '줄어드는 데이터와 안 줄어드는 데이터부터 gzip, zstd, 시계열 압축까지', posts: ['entropy', 'deflate', 'compression-tradeoff', 'zstd-dictionary', 'http-compression', 'zram', 'gorilla-tsdb'] },
  { id: 'memory', name: '메모리가 모자랄 때', about: 'free와 RSS 읽기부터 overcommit, fork, 큰 페이지, cgroup 한도까지', posts: ['free-memory', 'rss-pss', 'overcommit', 'fork-cow', 'thp', 'zram', 'cgroup-memory'] },
  { id: 'container-inside', name: '컨테이너를 손으로 만들기', about: 'capability, namespace, cgroup으로 컨테이너를 만들고 kubelet이 띄우는 과정까지', posts: ['container-is-a-process', 'capabilities', 'namespaces', 'cgroup-memory', 'cpu-throttling', 'cri-runtime'] },
  { id: 'tracing', name: '프로그램이 하는 일 엿보기', about: 'strace와 동적 링커에서 시작해 eBPF와 XDP까지', posts: ['strace', 'dynamic-linking', 'flame-graph', 'ebpf', 'ebpf-hooks', 'ebpf-verifier', 'xdp'] },
  { id: 'k8s-internals', name: '쿠버네티스 안쪽', about: 'etcd, watch, 리더 선출, 웹훅, 스케줄러, DNS, Cilium이 하는 일', posts: ['etcd-quorum', 'etcd-mvcc', 'etcd-watch', 'clocks', 'lease-election', 'admission-webhook', 'scheduler-filter-score', 'hpa-algorithm', 'coredns-ndots', 'cilium-kpr', 'cilium-identity', 'hubble-drops'] },
];
export const nextInPath = (id: string): string[] => PATHS.map((p) => p.posts[p.posts.indexOf(id) + 1 || Infinity]).filter(Boolean) as string[];

// 날짜가 같은 글이 여럿일 때 첫 화면에 먼저 보일 순서
export const START = ['sli-where', 'etcd-mvcc', 'entropy', 'ebpf-hooks', 'metric-types', 'namespaces', 'cilium-kpr', 'littles-law', 'tmp-first', 'everything-is-a-file', 'exit-256', 'photo-exif', 'time-wait', 'container-is-a-process', 'xz-backdoor', 'raid-not-backup', 'epoll', 'first-15-minutes', 'airflow', 'agent-terminal', 'totp-airplane', 'red-black-tree'];

// 첫 화면에 한 문제씩 보일 문제 번호. 짧고 배경 설명 없이 풀 수 있는 것만 골랐다.
export const HOME_QUIZ = [1, 4, 106, 118, 161, 165, 257, 289, 389, 391, 539, 548, 563, 609, 624, 742, 791, 805, 865, 912, 920, 949, 951, 996, 1045, 1074];
