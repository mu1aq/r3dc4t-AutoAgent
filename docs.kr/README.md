<!-- translated-from: README.md@cbf0606868fc -->

# r3dc4t-AutoAgent — 한글 문서

`redcat5` — redcat 계보의 다섯 번째 세대.

자율 red-team 작전 하네스입니다. 엔진은 Claude Code headless이고, 이 폴더는 그
모델의 결론을 **검증할 수 있게** 만드는 증거·메모리·스코프 집행·측정을 공급합니다.

**인가된 engagement와 랩에서만 사용하세요.** solver는
`--dangerously-skip-permissions`로 돌아갑니다. 확인 단계가 어디에도 없고,
`core/hook.py`가 모델과 네트워크 사이에 선 유일한 통제입니다. 무엇을 향하게 하든
그 전에 [safety.md](safety.md)를 읽으세요.

## 문서

| 문서 | 내용 |
|---|---|
| [goal.md](goal.md) | **이 프로젝트가 무엇을 위한 것이고, 성공을 어떻게 판정하는가** |
| [quick_usage.md](quick_usage.md) | 처음 10분 |
| [usage_full.md](usage_full.md) | 모든 명령과 옵션 |
| [safety.md](safety.md) | 집행 모델 — 실전 engagement 전 필독 |
| [developers.md](developers.md) | 아키텍처, 데이터 모델, 불변식 |

## 번역하지 않은 것, 그리고 그 이유

번역본은 진실의 원천을 둘로 만듭니다. redcat4는 knob 표를 세 곳에 두어 결과적으로
**어느 것도 신뢰할 수 없게** 됐고, 이 프로젝트가 가장 경계하는 실패입니다. 그래서
번역 대상을 의도적으로 좁혔습니다.

| 영어 원본만 있는 문서 | 이유 |
|---|---|
| [docs/knobs.md](../docs/knobs.md) | **생성물**입니다. `config/defaults.toml`의 주석에서 `redcat config docs`가 만듭니다. 손으로 번역하면 생성기가 다음에 덮어씁니다 |
| [docs/known_gaps.md](../docs/known_gaps.md) | 수정할 때마다 바뀝니다. 번역본은 거의 항상 낡습니다 |
| [docs/roadmap.md](../docs/roadmap.md) | 미결 설계 질문이라 논의와 함께 움직입니다 |
| [docs/contribute.md](../docs/contribute.md) | 기여 절차는 커밋 메시지·테스트 명령처럼 원문이 그대로 쓰여야 하는 내용이 많습니다 |

## 용어

영어를 그대로 둔 것들입니다. 번역하면 코드·로그·에러 메시지와 어긋나기 때문입니다.

| 원문 | 뜻 |
|---|---|
| surface | 공격 표면. 한 타깃에서 건드릴 수 있는 한 종류의 면(web, smb, kerberos …) |
| conclusive / inconclusive | 결과가 메커니즘의 판정에 **도달했는가**. 성공/실패와 다른 축 |
| blocker | agent가 막혔을 때 쓰는 기록. "무엇이 미증명이고 어떤 능력이 없는가" |
| finding | 증거 event id를 인용한, 리포트에 들어갈 수 있는 주장 |
| engagement | 작업 단위. 스코프·승인·기간·objective를 가진 하나의 건 |
| objective | 완료 조건. `flags` / `access` / `coverage` / `report` |
| guard / debate | anti-grind 집행 / critic이 여는 동기 차단 대화 |
| MET / NOT MET / UNMEASURED | 기준 충족 / 미충족 / **아직 측정 안 됨**(통과도 실패도 아님) |

## 드리프트 관리

각 한글 문서 첫 줄에 **원본 파일과 그 내용 해시**가 HTML 주석으로 박혀 있습니다.
`eval/replay/retag_docs_kr.py`가 재번역 후 그 해시를 갱신합니다.

전에는 `eval/replay/check_docs_kr.py`가 원본이 그 뒤로 바뀌었는지 검사해 selftest를
실패시켰습니다. 그 검사는 제거됐습니다. 헤더는 남아 있지만 **강제하지 않습니다** —
"이 번역이 어느 버전에서 나왔나"라는 기록일 뿐이고, 한글 문서는 조용히 낡을 수
있습니다.

영어 원본과 한글본이 어긋나 보이면 **영어 원본이 정답입니다.** 코드와 함께 바뀌는
쪽이 그쪽이기 때문입니다.
