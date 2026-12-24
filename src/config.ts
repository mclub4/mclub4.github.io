// 블로그 이름과 소개는 여기만 고치면 모든 화면에 반영됩니다.
export const SITE = {
  name: '인프라 노트',
  headline: '그림으로 배우는 인프라',
  description: '리눅스 첫 명령부터 커널 안쪽까지, 그림과 실제 명령 출력으로 설명하는 SRE·데브옵스 공부 블로그입니다.',
  github: 'https://github.com/mclub4',
  repo: 'https://github.com/mclub4/mclub4.github.io',
  author: 'mclub4',
};

export type Category = { id: string; name: string; about: string };
// 분야. 화면에는 이 순서대로 나옵니다.
export const CATEGORIES: Category[] = [
  { id: 'linux', name: '리눅스', about: '명령어, 권한, 프로세스에서 커널 안쪽까지' },
  { id: 'network', name: '네트워크', about: 'IP와 DNS에서 패킷이 지나는 길까지' },
  { id: 'kubernetes', name: '쿠버네티스', about: '컨테이너의 정체와 클러스터가 움직이는 방식' },
  { id: 'hardware', name: '하드웨어', about: '디스크, 메모리, 랜선, 서버실' },
  { id: 'security', name: '보안', about: '실제 침해 사고와 생활 속 보안' },
  { id: 'observability', name: '관측 가능성', about: '메트릭, 로그, 트레이스로 시스템 안을 보는 법' },
  { id: 'sre', name: 'SRE 운영', about: 'SLO 같은 지표로 장애, 알림, 배포를 판단하는 법' },
  { id: 'tools', name: '데브옵스 도구', about: 'Git, Terraform, Airflow, Argo CD가 푸는 문제' },
  { id: 'data', name: '데이터 시스템', about: 'Redis, Kafka, 데이터베이스가 빠르고 안전한 이유' },
  { id: 'cs', name: 'CS 기초', about: '압축처럼 모든 도구 밑에 깔린 원리' },
  { id: 'ai', name: 'AI 인프라', about: 'GPU와 LLM 서버를 받치는 것들' },
];
export const category = (id: string) => {
  const c = CATEGORIES.find((x) => x.id === id);
  if (!c) throw new Error(`없는 분야입니다: ${id}`);
  return c;
};

export const LEVELS = [
  { n: 1, name: '기초', about: '처음 배우는 분도 읽을 수 있습니다' },
  { n: 2, name: '중급', about: '서버를 직접 운영해 본 분께 맞습니다' },
  { n: 3, name: '심화', about: '커널과 프로토콜 안쪽을 다룹니다' },
] as const;
export const levelName = (n: number) => LEVELS.find((l) => l.n === n)?.name ?? '';
