<!-- translated-from: docs/developers.md@47690c9eccb7 -->

# 개발자 문서

아키텍처, 데이터 모델, 불변식. 운영자 문서는 [usage_full.md](usage_full.md),
기여 절차는 [docs/contribute.md](../docs/contribute.md)(영어)입니다.

## 테제

모델이 추론을 공급합니다. 이 폴더는 **증거, 메모리, 스코프 집행, 측정**을 공급합니다.
여기 있는 모든 것은 주장을 검증할 수 있게, 막힌 길과 테스트되지 않은 길을 구별할 수
있게, 런이 context window보다 오래 살 수 있게 하기 위해 존재합니다.

계보: redcat1은 고정된 8단계 파이프라인과 서비스별 playbook이었고 대본에서 벗어나면
멈췄습니다. redcat2–4가 그것을 epistemic 루프로 교체했습니다. redcat5는 redcat4의
엔진을 유지하고 데이터·설정 레이어를 교체합니다 — redcat4는 모든 것을 로깅하면서
그중 아무것도 질의할 수 없었기 때문입니다.

## 하중을 받는 세 가지 아이디어

### 1. 로그가 제품이다

```
core/hook.py ──► logs/events.jsonl   append-only 진실, 스키마 하나
             ──► blobs/<sha256>      content-addressed 출력, dedupe
                       │
                       ▼
                 logs/index.db       파생 sqlite. 자유롭게 지워도 된다.
                       │
     ┌─────────────────┼─────────────────┬──────────────┐
     ▼                 ▼                 ▼              ▼
  redcat gaps     critic digest     recall (FTS5)    report / cleanup
```

각 결과는 **쓰는 시점에 한 번** `conclusive_success | conclusive_failure |
inconclusive(reason) | noise`로 분류되어 컬럼으로 저장됩니다. 그것이
"effort가 아니라 conclusiveness가 멈출 시점을 결정한다"를 권고가 아니라 **집행 가능**
하게 만듭니다. 이전에는 `gaps.sh`, `analyze_run.sh`, `report.sh`, auditor 프롬프트가
각자 다른 정규식으로 그것을 재유도했고, 그래서 conclusive가 무엇인지에 대해 아무도
합의하지 못했습니다.

`events.jsonl`만 반드시 살아남아야 합니다. `index.db`는 `redcat reindex`가
재생성하며, 그 주장은 이제 사실입니다 — finding이 예전에는 테이블에 직접 쓰여서
재생성이 그것을 파괴했습니다. finding은 `finding` 이벤트로 append되고 테이블은
그것으로 재생성됩니다.

upsert는 `events.Log.append()`에 있어서 모든 writer가 쓰면서 색인합니다 — 예전에는
hook만 호출자였고, 그래서 critic이 자기 과거 평결을 볼 수 없었습니다.
`index.verify()`가 로그와 인덱스를 비교하고 `index.sync()`가 점진적으로 수선합니다.
어긋남은 `redcat status`와 `redcat doctor`가 드러내며, 조용히 진실로 읽히지 않습니다.

### 2. 브레이크는 둘, 실패 방향이 반대

모든 신호가 `logs/state.json`에 쓰는 것은 같습니다. 집행 지점이 둘입니다.
`redcat/decide.py`는 **권한**이고 fail CLOSED입니다(halt·승인·자기보호·파괴·스코프·
debate). `redcat/pacing.py`는 **회계**이고 fail OPEN입니다(실험 상한·가설 예산과 그
하드 스톱·반복·레이트·직렬 작업 넛지·journal stall). 스코프 버그는 패킷을 내보내면
안 되고, 예산 버그는 사냥을 멈추면 안 됩니다.

원래 한 함수였고, 그 함수가 상반된 두 정책을 들고 있었습니다 — 가설 예산이 110번
연속 경고하고 아무것도 멈추지 않은 원인이 그것입니다. 신호는 자유롭게 추가하되
세 번째 집행 지점은 만들지 말고, 규칙을 두 브레이크 사이로 옮기지 마십시오.
`redcat/verdicts.py`가 둘이 공유하는 어휘(판정 세 개, 어떤 브레이크도 막아서는 안 되는
툴 목록, 배너)를 가진 잎 모듈입니다.

순서는 다음과 같습니다:

```
halt → 승인 → 자기보호 → spoiler → 시크릿 → 호스트파괴
     → 타깃파괴 → 유출 → 스코프 → debate → anti-grind
```

안전 검사는 **fail closed**, anti-grind는 try/except 안에서 **fail open**입니다.
회계 버그가 정당한 engagement를 멈추면 안 되고, 스코프 버그가 패킷을 내보내면 안
됩니다.

**신호는 자유롭게 추가하세요. 집행 지점은 추가하지 마세요.**

### 3. 폴더가 동작을 결정한다

`redcat/paths.py`가 `config/defaults.toml`까지 올라가며 루트를 발견합니다. 생성되는
hook 명령은 상대경로입니다. 런은 밀폐됩니다 — `--setting-sources project`와
`--strict-mcp-config`로, 운영자의 개인 skill·메모리 파일·MCP 서버가 agent 행동을
바꿀 수 없습니다.

redcat4는 모든 런의 `.claude/settings.json`에
`/home/kali/redcat4/lib/hook_log.sh`를 썼습니다. 홈 디렉터리가 바뀌자 모든 hook이
죽었고 — hook은 fail-open이라 **조용히** 죽으면서 로깅·guard·debate를 함께
데려갔습니다. `core/hook.py`는 이제 첫 호출에 `logs/.hook_alive`를 쓰고, 그것이
나타나지 않으면 런처가 중단합니다.

## 런의 제어 흐름

```
redcat run <target>
  │
  ├─ config.resolve(profile)            defaults → profile → env → CLI
  ├─ provider.resolve/start             htb.py 또는 generic.py
  ├─ engagement.scaffold_target         메모리 seed, 상대 hook, config.json
  ├─ state.reset_transient              손으로 쓴 rm 목록이 아니라 함수 하나
  ├─ journal 회전                        각 resume의 재수화를 경계
  ├─ rc_vpn_ensure                      터널 + 도달성 프로브 (sudo -A 배선은
  │                                     redcat/session.py로 이동)
  ├─ 사이드카 (tmux)
  │    rc_<t>_critic   redcat/critic.py   리뷰어 1개 + debate 드라이버
  │    rc_<t>_watch    redcat/watch.py    flag, health, status, recall
  │
  └─ 루프: claude -p --append-system-prompt prompt/system.md
              --dangerously-skip-permissions --output-format stream-json
           │
           ├─ PreToolUse  → hook.py pre  → decide() → allow / warn / exit 2
           └─ PostToolUse → hook.py post → classify → 이벤트 + blob + state + index
```

종료 시: reindex, objective 상태, 목표 미달이면 surrender 재감사, `report.md`,
learn 제안, 사이드카 teardown, 목표 달성 시 provider 중단.

## 데이터 모델

| 파일 | 소유자 | 의미 |
|---|---|---|
| `engagement.toml` | 운영자 | 스코프, 승인, 규칙, objective. agent는 쓸 수 없음 |
| `config.json` | 런처 | **모든** 프로세스가 읽는 동결된 해석 설정 |
| `worldmodel.md` | agent | 검증된 사실, 권한 지도, 깊이가 붙은 음성 결과 |
| `hypotheses.md` | **하네스** | `state["hypotheses"]`의 투영물. `redcat hypothesis`로만 바뀌고, 직접 편집하면 덮어쓰입니다 |
| `journal.md` | agent | append-only 결정 기록 |
| `logs/events.jsonl` | hook + 사이드카 | append-only 진실 |
| `logs/state.json` | hook + 사이드카 | 단일 조정 객체 |
| `logs/index.db` | 파생 | 질의 |
| `findings` 테이블 | agent (CLI 경유) | 증거 기반 주장. 리포트의 유일한 입력 |

**의도 대 회계.** agent가 산문(`worldmodel`·`hypotheses`·`journal`)을 소유하고,
하네스가 카운터(`state.json`)를 소유합니다. hook은 agent 자신의 숫자를 절대 신뢰하지
않습니다. 이 분리는 redcat4에서 온 것이고 보존할 가치가 있습니다.

## 런이 건드려도 되는 것과, 서술만 하는 것

모듈 셋, 각각 질문 하나. 따로 둔 이유는 같은 실패가 다른 모습으로 반복됐기
때문이다 — **호스트를 서술하는 텍스트가 호스트에 닿는 명령으로 읽히는 것**.

| 모듈 | 질문 |
|---|---|
| `redcat/scope.py` | 이 토큰이 **목적지**인가, 그 목적지가 허용되는가 |
| `redcat/describing.py` | 이 명령에서 어디까지가 행위가 아니라 산문인가 |
| `redcat/pivot.py` | 이 런 자신의 터널이 어떤 범위를 사정권에 넣었는가 |

`describing.strip()`은 추출 전에도, 스포일러 게이트 전에도 돈다. 면제 둘은
**명령어**를 기준으로 걸린다: 순수 writer에게 먹이는 heredoc 본문(그 heredoc을
**소유한 세그먼트** 기준이라 `ls … ; cat >> f.py <<PY`는 덮이고 `bash <<EOF`는
덮이지 않는다), 그리고 로컬 기록 명령의 산문 플래그. 명령 치환이 어디든 있거나
산문 **바깥**에 셸 연산자가 있으면 문자열 전체가 다시 검사 대상이다.

`pivot.networks()`는 `ip -j route`를 읽어 `ip_network` 객체를 돌려준다 — 주소에
대한 스코프 검사가 문자열 매칭이 아니라 **포함 검사**다. 인터페이스 기준선은
런처가 **VPN을 올리기 전에** 기록한다. "이 인터페이스를 이 런이 만들었는가"에
참인 답이 존재하는 유일한 시점이기 때문이다.

## 모든 브레이크는 같은 면제 목록을 공유한다

`redcat/verdicts.py`의 `clears_a_brake()`. 여기의 모든 차단은 **시키는 것을 해야**
풀리므로, 시키는 그 행동이 거부당하는 행동이 되어서는 안 된다 —
`redcat hypothesis --refute`를 막은 예산과 `cat >> journal.md`를 막은 MEMORY
STALL은 둘 다 실제 교착이었다. 목록은 셋이다: 메모리 안전 툴 집합, 보드 명령,
그리고 메모리 파일 네 개로의 셸 쓰기. 브레이크를 추가하면 이 목록을 물려받고,
브레이크가 요구하는 행동을 추가하면 이 목록에 넣는다.

## 가설 레이어 — 보드는 하네스의 것

`hypotheses.md`가 진실의 원천이던 때가 있었습니다. solver가 그 파일을 쓰고 hook이
`FOCUS:` 줄을 정규식으로 파싱했습니다. 한 번의 런에서 측정된 결과 셋:

* **서로 다른 두 카운터.** 파일에는 `H14 | spend: 6/14`, 하네스가 센 값은 146 — 24배
  차이였습니다. 그 파일이 곧 에이전트의 기억이므로, "계속할 가치가 있나"라는 판단이
  한 자릿수 틀린 숫자 위에서 내려졌고, H14는 런의 3분의 1을 먹었습니다.
* **이름을 바꾸면 사라지는 예산.** `spent`는 `FOCUS:`의 id로 키가 잡히고 그 문자열을
  모델이 소유합니다. 한 글자만 고치면 카운트가 다시 0입니다. 그 런에는 이미
  `H14-old`가 있었습니다.
* **늘어나는 파서.** FOCUS, 그다음 "무엇이 live인가"가 모두 산문 위의 정규식이었고,
  각각 조용히 실패합니다.

이제 solver는 전이를 **제안**하고 하네스가 상태를 소유합니다.
`redcat hypothesis --open|--focus|--refute|--confirm|--park|--reopen`이 전이마다
이벤트를 쓰고, `state["hypotheses"]`가 보드이며, `hypotheses.md`는 거기서 다시
생성되는 **투영물**로 가드가 실제로 집행하는 spend를 싣습니다. 열지 않은 id로의
전이는 생성이 아니라 거부입니다 — hook은 이 변경 이전에 시작된 런을 위해 떠도는
`FOCUS:`를 딱 한 번만 채택합니다.

우회는 힘으로 막지 않고 드러냅니다. 새 줄기를 여는 일은 싸야 하므로,
`pacing._escape`가 예산을 넘긴 채 열려 있는 가설의 이름을 대고 그것을 닫는 데 필요한
판정을 요구합니다. 예산 중간에 버려진 가설은 아무것도 사지 못한 지출이고, 다른 어떤
집계에도 나타나지 않았습니다.

hook은 모든 이벤트에 `hyp`를 찍고, `pacing`이 가설별 예산을 집행하며, 그 상한은 **관측 복잡도**(`index.complexity()`: 호스트·서브넷·
도메인·surface)로 스케일됩니다 — 난이도 라벨이 아닙니다. 그래야 하네스가
`prompt/system.md`가 요구하는 추론과 모순되지 않습니다.

critic이 두 개의 기계적 레버를 소유합니다: `FREEZE: H3 — 이유`는 가설을
동결하고(새 증거로 재개 가능), `GUARD: warn|block`은 라이브 등급을 올리는데 같은
focus에 대해 `guard.gate_n`회 연속 stuck 판정이 있어야 반영됩니다 — 한 번의 오독이
정당한 심층 작업을 조이지 못하게. `GUARD: off`는 즉시 반영됩니다. 완화는 항상
허용돼야 하기 때문입니다.

판단은 모델에 남습니다. 숫자는 심층 열거와 삽질을 구별할 수 없습니다. 하지만 결과는
기계적입니다. solver가 질문은 무시하고 지나갈 수 있기 때문입니다.

## 타깃까지의 링크

터널이 여러 개인 건 정상입니다 — Pro Lab과 machine VPN, 또는 랩과 고객 VPN이 동시에
떠 있을 수 있습니다. 그래서 `tun0`은 답이 아닙니다. 올바른 인터페이스는
**타깃별**입니다.

`redcat/route.py`가 `ip route get <타깃>`으로 해석합니다. 권위 있고, 두 가지를 한
번에 답합니다:

```
10.10.11.42 via 10.129.0.1 dev tun1 src 10.129.14.9
                               ^^^^     ^^^^^^^^^^^
                               여기 바인딩   콜백 주소
```

런처가 `tun_dev`·`tun_ip`·`tun_gw`를 `target.env`에 쓰고 kickoff에 명시합니다. health
watcher는 라우트가 바뀌면(터널이 올라오거나 다른 것이 라우트를 가져가면) 다시
해석하고 `target_health.md`를 `ROUTE CHANGED`로 씁니다. 옛 인터페이스에 바인딩된
핸들러는 이제 트래픽이 지나지 않는 링크에서 리스닝하고 있기 때문입니다. 파서는 한
곳이라 런처와 watcher가 어긋날 수 없습니다.

`decide()`는 터널이 라우트를 담당하는데 리스너에 인터페이스가 없으면 경고합니다.
차단이 아닌 경고입니다 — 터널이 하나면 무해하고, 내부 네트워크에서는 도달 가능한 모든
세그먼트에 리스닝하게 됩니다.

그 규칙이 스코프 코드를 만질 때 기억할 거짓 양성을 드러냈습니다: **그 링크의 자기
주소는 원격 타깃이 아닙니다.** IP 안전망이 `nc -lvnp 4444 -s 10.129.14.9`를 호스트
접촉으로 읽어, 경고가 방금 권한 바로 그것을 차단했습니다. `ctx.tun_ip`는 이제 스코프
검사에서 면제되고, `eval/replay/test_decide.py`가 그 면제가 다른 곳에 도달하는 허가증이
되지 않음을 단정합니다.

## 제어 터미널이 없다

solver는 헤드리스라, 시작 시 터미널을 읽는 도구는 import에서 죽습니다:

```
termios.error: (25, 'Inappropriate ioctl for device')
```

음성 결과가 아니라 `inconclusive / no-pty`로 분류합니다. 타깃에 대해 아무것도 말하지
않고 고치는 방법이 특정적이기 때문입니다 — tmux에서 띄우기. generic `tooling`은 그걸
말해주지 않습니다.

예전에는 `doctor`도 같은 벽에 부딪혔습니다. 모든 항목에 `<도구> --version`을 실행했으니
정상인 `penelope`를 없는 것으로 보고했습니다. 지금은 아무것도 실행하지 않습니다 —
`config/toolchain.toml` 항목이 `find` 이름을 선언하고, `doctor`가 `shutil.which`로
`PATH`에서 해석해 찾은 위치를 출력합니다. 재고 조사가 남의 코드를 실행하지 않고, 위
제약은 agent만의 것으로 남습니다.

## 프롬프트

`prompt/system.md`(~10 KB)는 **절차가 아니라 추론 의무**를 담습니다: 권한 격차를
유도하라, 난이도 라벨을 믿지 말고 관측 복잡도를 측정하라, 테스트 전에 반증 조건을
말하라, 메커니즘이 답했는지 물어라, 음성 결과를 깊이와 함께 기록하라.

조회는 등록된 skill **하나**(`.claude/skills/redcat/`)를 거치며, 라우팅 키는 "앞에
있는 서비스가 무엇인가"가 아니라 **"내가 무엇을 모르는가"**입니다:

| 폴더 | 내용 | 금지 |
|---|---|---|
| `reference/` | 사실: 에러·프로토콜 의미론, 산출물의 함의 | 순서, 다음 단계 |
| `probes/` | 불확실성을 줄이는 질문과 각 결과가 배제하는 것 | 공격 체인 |
| `recipes/` | 기계적인 것만: 서명, ticket 처리, PTY 업그레이드, 인코딩 | 판단 |

skill의 frontmatter description(~98토큰)만 상시 로드됩니다. redcat4는 doctrine 파일
일곱 개 — 83,570 바이트 — 를 매 런치·매 relaunch·매 사이드카 틱에 연결했습니다.

**승격 규칙.** `redcat/learn.py`는 명령의 분류된 실패 이유가 *기계적*이고 같은 도구가
나중에 성공했을 때만 recipe를 제안합니다. refute된 가설은 절대 승격되지 않습니다.
recipe가 agent가 행사해야 할 판단을 대체하기 때문입니다.

### 타깃까지의 링크

터널이 여러 개인 건 정상입니다 — Pro Lab과 machine VPN, 또는 랩과 고객 VPN이 동시에
떠 있을 수 있습니다. 그래서 `tun0`은 답이 아닙니다. 올바른 인터페이스는
**타깃별**입니다.

`redcat/route.py`가 `ip route get <타깃>`으로 해석합니다. 권위 있고, 두 가지를 한
번에 답합니다:

```
10.10.11.42 via 10.129.0.1 dev tun1 src 10.129.14.9
                               ^^^^     ^^^^^^^^^^^
                               여기 바인딩   콜백 주소
```

런처가 `tun_dev`·`tun_ip`·`tun_gw`를 `target.env`에 쓰고 kickoff에 명시합니다. health
watcher는 라우트가 바뀌면(터널이 올라오거나 다른 것이 라우트를 가져가면) 다시
해석하고 `target_health.md`를 `ROUTE CHANGED`로 씁니다. 옛 인터페이스에 바인딩된
핸들러는 이제 트래픽이 지나지 않는 링크에서 리스닝하고 있기 때문입니다. 파서는 한
곳이라 런처와 watcher가 어긋날 수 없습니다.

`decide()`는 터널이 라우트를 담당하는데 리스너에 인터페이스가 없으면 경고합니다.
차단이 아닌 경고입니다 — 터널이 하나면 무해하고, 내부 네트워크에서는 도달 가능한 모든
세그먼트에 리스닝하게 됩니다.

그 규칙이 스코프 코드를 만질 때 기억할 거짓 양성을 드러냈습니다: **그 링크의 자기
주소는 원격 타깃이 아닙니다.** IP 안전망이 `nc -lvnp 4444 -s 10.129.14.9`를 호스트
접촉으로 읽어, 경고가 방금 권한 바로 그것을 차단했습니다. `ctx.tun_ip`는 이제 스코프
검사에서 면제되고, `eval/replay/test_decide.py`가 그 면제가 다른 곳에 도달하는 허가증이
되지 않음을 단정합니다.

## 제어 터미널이 없다

solver는 헤드리스라, 시작 시 터미널을 읽는 도구는 import에서 죽습니다:

```
termios.error: (25, 'Inappropriate ioctl for device')
```

음성 결과가 아니라 `inconclusive / no-pty`로 분류합니다. 타깃에 대해 아무것도 말하지
않고 고치는 방법이 특정적이기 때문입니다 — tmux에서 띄우기. generic `tooling`은 그걸
말해주지 않습니다.

예전에는 `doctor`도 같은 벽에 부딪혔습니다. 모든 항목에 `<도구> --version`을 실행했으니
정상인 `penelope`를 없는 것으로 보고했습니다. 지금은 아무것도 실행하지 않습니다 —
`config/toolchain.toml` 항목이 `find` 이름을 선언하고, `doctor`가 `shutil.which`로
`PATH`에서 해석해 찾은 위치를 출력합니다. 재고 조사가 남의 코드를 실행하지 않고, 위
제약은 agent만의 것으로 남습니다.

## 프롬프트 모드

`append`(기본)는 Claude Code 기본 프롬프트에 core를 덧붙입니다. `replace`는 그것을
버립니다.

Claude Code의 기본 시스템 프롬프트는 **로컬에서 읽을 수 없습니다** — CLI 2.1.326에서
실측: `--output-format stream-json`에 없고, `--debug`에 없고, 세션 transcript에 없고,
`--system-prompt-snapshot on`은 서버측에만 기록합니다. 따라서 교체본은 원본을 포크할
수 없고, 버리는 것을 다시 써야 합니다 — 그게 `prompt/harness.md`(도구 규약, 결과
의미론, hook 메시지)입니다. replace 모드는 그 파일과 명시적인
`prompt.replace_acknowledged` 없이는 시작하지 않습니다.

## critic

리뷰어 하나가 redcat4의 모델 사이드카 다섯 개를 대체합니다. 인덱스에서 만든 ~5 KB
다이제스트를 읽습니다 — surface별 공수 *그리고* conclusiveness, 게이팅 지표, 최근
행동, 메모리, 그리고 **자기가 이미 물은 질문** — 그래서 "전략"과 "증거 품질"이 두
프로세스가 아니라 한 데이터셋 위의 두 질문이 됩니다.

**질문으로만** 말합니다(`prompt/roles/critic.md`). redcat4의 리뷰어들은
`STOP / DO NEXT`를 냈고, 지고 있는 solver는 그 쪽지를 그냥 통과했습니다.

stuck 프리필터는 손으로 관리하는 카운터가 아니라 인덱스 질의입니다. 걸리면 critic이
판단하고 `DEBATE: PASS`로 거절할 수 있습니다. 열리면 debate는 유일한 동기 채널입니다:
원자적 소유권 주장, 턴 기반, 라운드 상한, 그리고 죽은 critic이 solver를 고착시키지
못하게 하는 hang release. **solver는 증거로 반박할 수 있고 옳을 수 있습니다.**

## 포기도 감사받는다

목표를 달성하지 못한 깨끗한 종료는 solver의 말만으로 수용되지 않습니다.
`critic.surrender_audit()`가 원시 증거를 읽고, 테스트가 도달하지 못했음을 보여주는
이벤트와 함께 `REOPEN`을 답하거나 `STAND`를 답합니다. `REOPEN`은 재실행하고,
`critic.surrender_max`로 제한되어 진짜 끝난 런이 영원히 재실행되지 않습니다. 막으려는
실패는 얕은 기각입니다 — 도달한 적 없는 테스트로 죽었다고 판정된 surface가 blocker로
적히고 믿어지는 것.

런처는 그 종료 코드를 파이프가 아니라 **직접** 받습니다. 파이프를 거치면
`set -o pipefail`에 의존해 전달되는데, 둘 중 하나를 빼면 판정이 조용히 반전되어 모든
blocker가 `MAX_RESTARTS`까지 재실행됩니다.

## 번역 문서

`docs.kr/`은 의도적으로 부분적입니다. 생성물과 자주 바뀌는 문서는 영어만 둡니다 —
번역본은 진실의 원천을 둘로 만들고, 그게 이 프로젝트가 전임자를 비판하는 실패이기
때문입니다. 각 번역 파일은 `translated-from:` 헤더에 원본과 그 **내용 해시**를 기록하고,
`eval/replay/retag_docs_kr.py`가 재번역 후 그 해시를 갱신합니다. 커밋 기준 표시를
먼저 시도했지만 착지하는 순간 낡았습니다 — 번역 커밋이 자기 원본을 건드리기 때문입니다.

**그 해시를 강제하는 것은 이제 없습니다.** 원본이 번역보다 앞서 나가면
`check_docs_kr.py`가 selftest를 실패시켰지만 제거됐습니다. 헤더는 게이트가 아니라
"이 번역이 어느 버전에서 나왔나"라는 기록입니다. 따라서 한글 문서는 조용히 낡을 수
있고, 알아차리는 것은 읽는 사람뿐입니다.

## 불변식

1. 생성되는 상태에 절대경로를 넣지 않는다.
2. 모든 프로세스가 동결된 `config.json`을 읽고, 환경변수를 읽지 않는다.
3. 집행 지점은 하나. 안전은 fail closed, 회계는 fail open.
4. 결과는 쓰는 시점에 한 번 분류한다.
5. agent는 `config/`·`prompt/`·`core/`·`.claude/`·`redcat/`·`providers/`에 쓸 수 없다.
6. `events.jsonl`은 append-only. 나머지는 모두 파생 가능하다.
7. `[model]`은 그대로 이식되며 selftest가 단정한다.
8. knob 레퍼런스는 생성물이고 손으로 쓰지 않는다.
9. 선언된 knob은 코드가 읽어야 한다 (`check_knobs_read.py`).

## 코드 맵

| 모듈 | 역할 |
|---|---|
| `redcat/config.py` | defaults → profile → env → CLI 해석, `config.json`으로 동결, 검증 |
| `redcat/paths.py` | 저장소 루트 발견. 하드코딩 경로 없음 |
| `redcat/events.py` | append-only 로그와 content-addressed blob 저장소. 색인도 여기서 |
| `redcat/index.py` | 파생 sqlite 뷰: 커버리지, 지표, 복잡도, FTS, verify/sync |
| `redcat/classify.py` | surface 라벨과 결과 분류. 쓰는 시점에 한 번 |
| `redcat/scope.py` | 명령이 무엇을 건드리는지, 그리고 허용되는지 |
| `redcat/decide.py` | fail CLOSED 브레이크: halt, 승인, 자기보호, 파괴, 스코프, debate |
| `redcat/pacing.py` | fail OPEN 브레이크: 실험 상한, 가설 예산과 하드 스톱, 반복, 레이트, 직렬 넛지, journal stall |
| `redcat/verdicts.py` | 판정 셋, 어떤 브레이크도 막을 수 없는 행동(`clears_a_brake`), 배너 — 두 브레이크가 서로를 import하지 않고 어휘를 공유하는 잎 모듈 |
| `redcat/describing.py` | 호스트를 **서술**하는 텍스트는 호스트에 **닿는** 명령이 아니다: heredoc 본문과 기록 명령의 산문 플래그 |
| `redcat/pivot.py` | 라우트 테이블에서 **파생**한 스코프: 이 런이 만든 인터페이스가 라우팅하는 사설 범위 |
| `redcat/revive.py` | 죽은 critic·watcher를 되살리고, 매번 그 사실을 말한다 |
| `redcat/hypothesis.py` | 하네스가 소유하는 보드: 전이, 파생 상태, `hypotheses.md` 투영 |
| `redcat/board.py` | `redcat hypothesis` — 호출당 전이 하나, 각각이 이벤트 |
| `redcat/state.py` | 단일 조정 객체와 transient 리셋 |
| `redcat/route.py` | 어느 인터페이스가 타깃에 닿는지, 그 위의 우리 주소 |
| `redcat/engagement.py` | engagement·타깃 scaffold, 승인 |
| `redcat/objective.py` | "완료"의 의미 |
| `redcat/critic.py` | 유일한 리뷰어, 레버, debate 드라이버, surrender 재감사 |
| `redcat/watch.py` | flag 제출, 타깃 health, status·recall 틱 |
| `redcat/recall.py` | 크로스 engagement 전례. surface는 메타데이터로, 나머지는 전문 검색 |
| `redcat/report.py` | 증거 체인이 해석된 산출물 |
| `redcat/cleanup.py` | 타깃 호스트에 남은 것. 로그에 대한 질의 |
| `redcat/learn.py` | 제안. 절대 자동 적용 없음 |
| `redcat/prune.py` | blob 보존정책. 증거는 절대 제거 안 됨 |
| `redcat/doctor.py` | 핸드오프 게이트: 선언된 모든 의존성 프로브 |
| `redcat/goal.py` | `config/goal.toml` 기준 프로젝트 채점 |
| `redcat/tui.py` | 라이브 보드 (curses, 표준 라이브러리만). 가운데 칸이 런 자체를 흘린다 |
| `redcat/transcript.py` | `logs/session_*.log`(stream-json)를 읽는다: 모델의 발화, 각 호출, 각 결과 |
| `redcat/stream.py` | `redcat attach`의 파이프 안전한 줄 단위 출력: 트랜스크립트 + 하네스 자신의 판정 |
| `redcat/cli.py` | 단일 진입점. 로직이 아니라 디스패치 표 |
| `core/hook.py` | 강제 로깅과 유일한 집행 호출 지점 |
| `core/run_loop.sh` | 5줄 shim. `redcat/launch.py`를 exec하는 것 외에 아무것도 하지 않습니다 |
| `redcat/launch.py` | 복원력 있는 런치 루프: 재기동, usage 백오프, dead-attempt 중단, 워치독 |
| `redcat/kickoff.py` | solver가 기동 시 받는 내용과, 재개 때 다시 읽는 저널 분량 |
| `redcat/session.py` | OS 동작: tmux 세션, TTY 없는 `sudo -A`, VPN과 route |
| `core/critic.sh`·`net.sh` | critic 사이드카 진입점, VPN 프리플라이트 |
| `providers/htb.py`·`generic.py` | 플랫폼 메커니즘, HAR 기반 엔드포인트 발견 |

## 뷰가 둘인 이유

`logs/events.jsonl`은 분류된 진실이다: 모든 툴 호출과 그 결과, 그리고 그렇게 분류한
이유. 하지만 agent가 **왜** 그렇게 했는지는 답하지 못한다 — 훅은 툴 호출에만 걸리므로
모델 자신의 산문은 거기 닿지 않는다. 런처는 처음부터 stream-json 대화 전문을
`logs/session_*.log`에 써 왔고, 그 파일을 읽는 코드가 없었을 뿐이다.

`redcat attach`는 둘을 함께 읽어 **일어난 순서대로** 찍는다.

| 출처 | 모듈 | 담는 것 |
|---|---|---|
| `logs/session_*.log` | `redcat/transcript.py` | 모델의 발화와 thinking, 인자를 포함한 모든 툴 호출, 모든 결과 |
| `logs/events.jsonl` | `redcat/stream.py` | guard 판정, flag, finding, critic 판정, 운영자 노트 |

뷰 레이어가 결정하는 것 넷. 전부 먼저 관측된 결함이다.

* **귀속.** 서브에이전트의 레코드는 자신을 띄운 `Task` 호출의 `parent_tool_use_id`를
  들고 있고, 그 호출이 `subagent_type`을 선언했다. 매핑은 파일을 읽으며 만들어지므로,
  첫 화면에서는 모든 레코드를 **파싱**하되 마지막 `backlog`개만 **출력**한다 —
  agent 이름을 선언하는 `Task` 호출은 보통 창 위쪽에 있어서, 그냥 건너뛰면 그 작업이
  전부 `[sub]`로 찍혔다.
* **호출의 종류.** `transcript.py`의 `CATEGORY`가 툴을 `exec`·`read`·`write`·`web`·
  `agent`·`plan`으로 묶는다. 목록에 없는 툴은 `other`로 떨어지되 여전히 보인다:
  새 툴이 보이지 않게 되어서는 안 된다.
* **색, 그리고 터미널에서만.** `sys.stdout.isatty()`가 가른다. 파이프에 찍힌 이스케이프
  코드는 그걸 만든 세션보다 오래 살아남으므로 로그와 `grep`에는 평문만 간다. curses는
  SGR을 못 그리므로 보드는 무색 피드를 받아 줄 선두 기호로 색을 고른다(`stream_attr`).
* **stdout 하나, 생산자 둘.** 트랜스크립트와 이벤트 피드는 별도 스레드로 돈다.
  `print()`는 여러 줄 문자열에 대해 원자적이지 않아서, `stream.follow`의 락이 없으면
  툴 결과가 guard 판정 한가운데로 끼어든다.

기본은 전부 verbose다 — 결과 전문, 블롭 해석 포함. `--brief`는 필드당 160자로 자르되
**얼마나 버렸는지 함께 찍는다**. 잘린 크기를 숨기는 절단은 분류를 "믿어야만 하는 것"으로
만든다.

## 확장 지점

| 바꿀 것 | 수정할 곳 |
|---|---|
| agent가 추론하는 방식 | `prompt/system.md` |
| critic이 묻는 것 | `prompt/roles/critic.md` |
| 안전을 위해 차단되는 것 | `redcat/decide.py` + `eval/replay/test_decide.py`에 케이스 |
| 속도를 위해 제동되는 것 | `redcat/pacing.py` + `eval/replay/test_pacing.py`에 케이스 |
| conclusive의 정의 | `config/surfaces.toml` `[[classify]]` |
| surface 라벨 | `config/surfaces.toml` `[match]` (닫힌 화이트리스트) |
| knob | `config/defaults.toml`만, 그 후 `redcat config docs` |
| 랩이나 플랫폼 | `providers/<name>.py` — `resolve`, `start`, `stop`, `submit_proof` (+ 선택적 `info`/`active`/`reset_target`) |
| "완료"의 의미 | `redcat/objective.py` |
| 의존성 | `config/toolchain.toml`, 선택적이면 `loses:` 포함 |
| 라이브 보드 | `redcat/tui.py` (curses, 표준 라이브러리만) |
| `redcat attach`가 찍는 것 | `redcat/transcript.py`(트랜스크립트) + `redcat/stream.py`(판정, 그리고 무엇이 찍을 값어치가 있는지) |
| 어느 인터페이스가 타깃에 닿는지 | `redcat/route.py` |
| 도구 부재의 대가, 도구를 찾는 이름 | `config/toolchain.toml` (`loses:`, `find`) |

## 함정

- `redcat/state.py`의 기본값은 **깊은 복사**해야 합니다. 얕은 복사는 첫 쓰기가 모듈
  상수를 오염시켜 이후 모든 reset이 조용히 아무 일도 하지 않게 만들었습니다.
- `[[classify]]` 규칙은 **첫 매치 승리**라 순서가 우선순위입니다. 성공 표지가
  inconclusive보다 먼저 와야 합니다. 한 결과가 둘 다 포함할 수 있기 때문입니다.
- classify 정규식에 `^\s*$`를 절대 넣지 마세요. `re.M`에서 빈 줄 어디에나 매칭되어
  멀쩡한 여러 줄 스캔을 "empty"로 읽습니다.
- 성공 규칙에 맨 `[0-9a-f]{32}`를 넣지 마세요. 아무 해시에나 발화합니다.
- `engagement.toml`은 타깃 디렉터리보다 **두 단계** 위입니다. 고정된 부모가 아니라
  `engagement.find_file`을 쓰세요.
- TUI의 모든 쓰기는 `_put`을 거쳐야 합니다. 맨 `addnstr`은 우하단 셀에서 ERR을
  반환해 보드 전체를 떨어뜨립니다.
- watcher는 `state["watchers_stop"]`으로 종료하고, `.stop` 파일로는 하지 않습니다.
  낡은 `.stop` 하나가 resume 때 redcat4의 모든 watcher를 t=0에 죽인 원인입니다.
- 현재 데이터를 읽어야 하는 것은 먼저 `index.sync()`를 부릅니다. 인덱스는 설계상
  최종 일관성이고, `verify()`가 그렇지 않다는 것을 알아내는 수단입니다.
- 런 안에서 동작하는 것은 `load_frozen(strict=True)`를 씁니다. 조용한 fallback은
  hook이 런치가 동결하지 않은 설정을 집행하게 만듭니다.
- hook은 tool call당 두 번 돕니다(각 ~65 ms, redcat4의 bash hook은 47 ms). 표준
  라이브러리만 쓰고 import를 가볍게 유지하세요.
- 서브커맨드를 추가하면 `redcat/cli.py`의 `GROUPS`에 배치해야 합니다.
  `check_cli_groups.py`가 미분류를 FAIL 냅니다.
