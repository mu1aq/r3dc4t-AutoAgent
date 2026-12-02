<!-- translated-from: docs/usage_full.md@1889c2ca899d -->

# 전체 사용법

모든 명령과 모든 옵션. 설정값은 [docs/knobs.md](../docs/knobs.md)(생성물, 영어)에
있고 여기서 반복하지 않습니다.

`redcat --help`는 명령을 여섯 그룹으로 보여줍니다: **setup**(init, doctor, fetch,
config), **goal**(eval), **engage**(new, run, target), **watch**(attach, status,
halt, resume), **results**(findings, report, cleanup, recall), **maintain**(learn,
prune, reindex). `critic`·`gaps`·`prompt`도 동작하지만 숨겨져 있습니다 — `gaps`는
`status --gaps`, `prompt`는 `config prompt`입니다.

`--profile`은 서브커맨드 **앞**에 옵니다:

```bash
redcat --profile pentest-internal run 10.0.0.15
```

기본 프로파일은 `htb-box`입니다.

---

## 설치와 건강검진

### `redcat init`
`.env.example`에서 `.env`를 0600으로 만들고, `claude setup-token` 실행을 제안하고,
붙여넣은 토큰을 저장하고, `var/state`·`var/har`·`var/vpn`·`var/engagements`를 만듭니다.
`.ovpn` 프로필은 `var/vpn/`에 두고 `engagement.toml`의 `[network].vpn`으로 이름을
지정합니다(`.env`의 `HTB_OVPN`이 폴백). `var/`는 통째로 gitignore이고 `*.ovpn`이
따로 한 번 더 걸려 있어, 거기 둔 프로필은 커밋될 수 없습니다.
`--yes`는 확인 질문을 건너뜁니다. 기존 `.env`는 절대 덮지 않습니다.

### `redcat doctor [--fix] [--quiet]`
`config/toolchain.toml`의 모든 항목을 **찾아보고** `OK | DEGRADED | BLOCKER`와 고치는
방법을 함께 보고합니다. 도구는 `find` 이름으로 `PATH`에서 해석되며 절대 실행되지
않으므로, 찾은 항목은 그 경로를 출력합니다. `.env` 권한, HTB 토큰, 설정 유효성, 기존 런의 절대경로 hook,
런별 인덱스 동기 상태, 그리고 **hook이 실제로 실행되는지**도 검사합니다 — 임시
디렉터리에서 hook을 두 번 돌려 스코프 안 명령은 0, 밖은 2를 반환하고 이벤트가 쓰였는지
단정합니다. blocker가 있으면 exit 1.

- `--fix`는 되돌릴 수 있는 수선만 합니다: 절대경로 hook을 상대경로로 재작성, 깨진
  symlink 제거, `chmod 600 .env`, 빠진 `var/` 디렉터리 생성. `.env` 내용이나
  engagement 스코프는 절대 건드리지 않습니다.
- `--quiet`는 OK 줄을 숨깁니다.

### `redcat fetch [names...]`
`config/toolchain.toml`의 `[data]`에 선언된 데이터셋을 핀된 ref로 `var/data/`에
clone합니다. 인자가 없으면 전부. 이미 있는 건 건너뜁니다. 커밋되지 않습니다.

### `redcat config [show|check|docs|prompt]`
- `show` — 해석된 설정 전체를 JSON으로
- `show --diff` — 기본값과 다른 것만 `section.key default -> effective`로
- `check` — 타입, 범위 규칙(`warn_at` < `ceiling`, `guard.mode`가 `off|warn|block`),
  필수 시크릿, replace 모드 게이트 검증. blocker 있으면 exit 1
- `docs` — `docs/knobs.md` 재생성
- `prompt` — 프롬프트 모드, core 파일, replace용 harness 보충, 핀된 CLI 버전

### `redcat eval [--fast]`
`config/goal.toml` 기준으로 프로젝트를 채점해 모든 기준을 **MET**/**NOT MET**/
**UNMEASURED**로, 단계별로 묶어 출력합니다. tier 0과 tier 1이 둘 다 MET이 아니면
exit 1. `--fast`는 오프라인 스위트 실행을 건너뜁니다. UNMEASURED는 NOT MET과
의도적으로 다릅니다 — 아무것도 실행되지 않았다는 뜻이고, 통과도 실패도 아닙니다.
[goal.md](goal.md) 참조.

---

## engagement

### `redcat new <name> [--scope ...]`
프로파일의 objective 종류에 맞춰 `var/engagements/<name>/engagement.toml`을 만듭니다.
`--scope`가 `[scope].allow`를 초기화합니다. 이 파일은 당신 것이고 agent는 쓸 수
없습니다.

```toml
[engagement]
name = "acme-internal"
profile = "pentest-internal"

[authorization]
client = "Acme Ltd"
authorized_by = "박○○, 보안팀장 (SOW-2026-114)"
reference = "SOW-2026-114"

[authorization.window]
start = "2026-12-01"
end   = "2026-12-12"

[scope]
allow = ["10.0.0.0/24", "*.acme.local", "https://portal.acme.com"]
deny  = ["10.0.0.9", "10.0.0.250"]

[network]
# 이 engagement에 필요한 VPN 프로필. 절대경로 또는 ~. 추적되는 config가 아니라
# 여기 두는 이유는 프로젝트 기본값이 아니라 당신 것이기 때문입니다.
vpn = "~/vpn/acme-internal.ovpn"

[rules]
notes = "DoS 금지. 운영 데이터 변경 금지. 업무시간만."

[objective]
min_findings = 1
```

`allow`/`deny` 항목은 CIDR, 정확한 호스트, `*.와일드카드` 도메인, 또는 URL입니다.
`deny`가 항상 이깁니다. `[rules].notes`는 agent의 kickoff에 그대로 전달됩니다.

objective 형태는 프로파일의 `objective`가 고릅니다:

| objective | 완료 조건 | `[objective]` 키 |
|---|---|---|
| `flags` | 요구된 증명값을 각각 확보하고, provider가 있으면 수락까지 | `require = ["user","root"]` |
| `access` | 명명된 각 접근 수준이 `worldmodel.md`의 검증된 사실로 등장 | `require_access = [...]` |
| `coverage` | finding 개수 도달 | `min_findings = N` |
| `report` | 증거 기반 finding이 최소 1개 존재 | `min_findings = N` |

### 프로파일

| 프로파일 | objective | 승인 | 타깃 파괴 | guard | ceiling |
|---|---|---|---|---|---|
| `htb-box` | flags | 불필요 | 허용 (일회용 박스) | warn | 800 |
| `htb-insane` | flags | 불필요 | 허용 | warn | 2400 |
| `pentest-internal` | report | **필수** | 차단 | block | 4000 |
| `ctf` | flags | 불필요 | 허용 | warn | 400 |

`config/profiles/`의 것을 복사해 직접 만드세요. 프로파일은 `[model]`을 덮을 수 없고,
pentest 프로파일은 `require_authorization`을 끌 수 없습니다 — 둘 다 selftest가
강제합니다.

### `redcat target <action> [name]`
engagement 프로파일의 provider를 통한 플랫폼 동작.

| action | 효과 |
|---|---|
| `info <name>` | 그 타깃에 대한 플랫폼 기록 |
| `spawn <name>` | 시작하고 주소를 기다림 |
| `reset [name]` | 막힌 타깃 리셋. 이름이 없으면 가장 최근 런 |
| `stop [name]` | 중단 |
| `active` | 플랫폼에서 현재 돌고 있는 것 |
| `endpoints [har\|dir]` | DevTools 캡처에서 라이브 API를 발견하고, provider가 의존하는 엔드포인트와 교차 검증 |

`generic` provider에서는 행동하는 척하지 않고 플랫폼 채널이 없다고 보고합니다.

`endpoints`가 존재하는 이유: HTB는 쓸 만한 API 레퍼런스를 공개하지 않습니다. 경로가
토큰과 같은 HAR에서 나옵니다. 캡처에 무엇이 들어 있는지, 의존 중인 엔드포인트 중
어떤 것이 거기 나타나는지, 어떤 것이 아직 미검증인지 출력합니다. 마지막 감사 결과는
[docs/roadmap.md](../docs/roadmap.md)에 있습니다.

---

## 실행

### `redcat run <target> [options]`
프로파일의 provider로 타깃을 해석하고, 가능하면 스폰하고, 타깃 디렉터리를 만들고,
설정을 동결하고, hook을 상대경로로 등록하고, critic과 watcher 사이드카를 띄우고,
solver를 실행합니다.

| 옵션 | 효과 |
|---|---|
| `--engagement <name>` | 어느 engagement 하에서 실행할지 (기본 `<provider>-<target>`) |
| `--notes "<텍스트>"` | kickoff 프롬프트에 그대로 덧붙임 |
| `--fresh` | 기존 타깃 디렉터리를 `<name>.bak.<epoch>`으로 보관 후 시작 |
| `--dry-run` | 해석된 실행 내용(모델, 프롬프트 모드, argv 형태, sudo, VPN, kickoff)을 출력하고 모델 호출 없이 종료 |

resume은 암묵적입니다. 같은 타깃을 다시 실행하면 세 메모리 파일에서 이어집니다.
런 안에서 크래시나 context overflow는 `run.max_restarts`까지 자동 재실행되고, usage
limit은 백오프 후 재개하며 **restart를 소모하지 않습니다**. tool call을 하나도 내지
못한 attempt는 `run.dead_attempts_stop`에 계산되고, `run.hang_kill_s`만큼 출력이
없으면 그 attempt를 죽입니다.

hook이 발사되지 않으면 런처가 **중단**합니다. 아무것도 기록되지 않고 아무것도
집행되지 않았을 것이기 때문입니다.

### `redcat attach [target]`
라이브 보드: 예산, surface, finding, critic, 그리고 런 자체를 흘리는 가운데 칸 —
모델의 발화, 인자를 포함한 모든 툴 호출, 모든 결과, 모든 guard 판정. 위가 오래된
것, 아래가 최신이다. `t`가 그 칸을 분류된 이벤트 행으로 바꾸고, 거기서는 `j/k`가
선택, `e`가 그 이벤트의 전체 출력을 연다. 스트림에서는 `j/k`가 과거로 스크롤한다.
나머지 키는 그대로.

터미널이 없으면 — 또는 `--follow`를 주면 — 같은 스트림이 평문으로 찍힌다. 그래서
`redcat attach | grep`이 동작한다. `--brief`는 필드당 160자로 자르고 얼마나 버렸는지
밝히며, `--no-thinking`은 모델의 thinking을 뺀다.

트랜스크립트는 `logs/session_*.log`(런처의 stream-json), 판정은 `logs/events.jsonl`에서
온다. 재기동하면 다음 attempt의 로그를 따라간다. 전체 키는
[quick_usage.md](quick_usage.md#4-지켜보기) 참조.

### `redcat hypothesis [target] [--open|--focus|--refute|--confirm|--park|--reopen ID]`
보드. 전이를 주지 않으면 모든 가설을 상태와 **가드가 집행하는 spend**와 함께
나열합니다. 호출당 전이는 하나입니다:

```bash
redcat hypothesis --open H9 --claim "8443은 tls-crypt 모드 OpenVPN 서버다"
redcat hypothesis --focus H9
redcat hypothesis --refute H9 --because "키가 걸린 서버는 평문 hard-reset을 버린다"
redcat hypothesis --park H9 --missing "10.8.0.0/24 쪽 크리덴셜"
redcat hypothesis --confirm H9 --evidence 412,418
redcat hypothesis --reopen H9 --because "두 번째 인스턴스가 UDP로 응답한다"
```

여는 데는 `--claim`이 필요하고, 닫는 전이는 각각 그 이유를 요구합니다. 반증은 결과가
무엇을 보여줬는지, park는 지금 없는 역량, confirm은 증거 이벤트 번호입니다. 열지 않은
id로의 전이는 거부됩니다 — 예산이 그 id로 키가 잡히므로, 지어낼 수 있는 id는 예산이
아닙니다. `hypotheses.md`는 여기서 다시 생성되며 덮어쓰입니다.

### `redcat status [target] [--gaps]`
1회성: 타깃, **타깃에 닿는 인터페이스와 그 링크 위의 우리 주소**, 프로파일, objective
진행, 예산, 관측 복잡도, 증거 품질, debate 상태, 게이팅 지표, surface 요약. `--gaps`는 surface별 콜 / conclusive 승 / refute /
inconclusive와 공수는 있었지만 판정에 도달하지 못한 surface, 한 번도 건드리지 않은
라벨을 보여줍니다. (`redcat gaps`로도 됩니다.)

### `redcat halt [target]` / `redcat resume [target]`
운영자 kill switch. 다음 tool call에서 hook이 집행합니다. 런 디렉터리에
`touch HALT`로도 됩니다.

### `redcat critic [target] [--once] [--surrender-audit]`
critic 루프를 포그라운드로 실행합니다. 보통은 사이드카입니다. `--once`는 1회 리뷰,
`--surrender-audit`는 목표 미달 상태의 깨끗한 종료를 재감사합니다.

`target`이 없으면 위 명령 모두 가장 최근 수정된 타깃 디렉터리를 씁니다. 이름은 타깃
이름·engagement 이름·경로 중 아무거나 되고, 여러 개가 맞으면 가장 최근 것을 쓰면서
나머지를 보고합니다.

---

## 결과

### `redcat findings [target] [--add ...]`
`--add` 없이는 목록. `--add`와 함께:

| 옵션 | 비고 |
|---|---|
| `--type` | 자유 텍스트, 예: `sqli`, `credential-reuse` |
| `--title` | 한 줄 |
| `--detail` | 본문 |
| `--target-host`, `--surface` | 어디에 있는지 |
| `--severity` | `info\|low\|medium\|high\|critical` |
| `--confidence` | `suspected\|likely\|confirmed` |
| `--evidence` | **필수** — 쉼표로 구분한 이벤트 순번 |
| `--repro` | 재현 명령 |
| `--verified-by` | 누가/무엇이 확인했는지 |
| `--remediation` | 조치 |
| `--id` | 생성된 id 대신 지정 |

### `redcat report [target] [--out path]`
`report.md`를 렌더합니다: 승인, 스코프, objective 대비 결과, 각 finding과 그 증거
이벤트를 타임스탬프·명령으로 해석한 것, 타깃 호스트에 남은 산출물, 로그에서 재현하는
방법.

### `redcat cleanup [target]`
agent가 타깃 호스트에 쓴 모든 파일과 제거 명령 제안을 나열합니다. `artifact.written`
이벤트에서 유도되므로 추가 계측이 필요 없습니다.

### `redcat recall <query...> [--limit N]`
**모든** 과거 engagement의 인덱스된 증거를 전문 검색합니다. conclusive 결과를 먼저,
그것을 만든 정확한 명령과 함께 반환합니다. surface 라벨은 메타데이터라 메타데이터로
조회합니다 — `getuserspns.py ...`에는 "kerberos"라는 단어가 없습니다.

### `redcat learn [target]`
`var/proposals/<engagement>-<target>-<stamp>.{md,json}`에 제안을 씁니다: recipe 후보
(기계적으로 실패한 명령이 나중에 성공한 경우에만), surface 라벨 공백, 다음으로 이어갈
finding. 자동 적용은 없습니다.

### `redcat prune [target] [--keep-days N] [--yes]`
얼마나 많은 저장 출력을 버릴 수 있는지 보고합니다. `--yes` 없이는 dry run입니다.
finding이 참조하는 것, conclusive로 분류된 것은 절대 제거되지 않습니다.

### `redcat reindex [target]`
`logs/events.jsonl`에서 `logs/index.db`를 재생성합니다. 인덱스는 파생물이라 지워도
잃는 것이 없습니다.

---

## 타깃 디렉터리

```
var/engagements/<engagement>/
  engagement.toml        스코프, 승인, 규칙, objective  (운영자 소유)
  targets/<target>/
    config.json          이 런이 쓰는 동결된 설정
    target.env           해석된 타깃 사실 + tun_dev / tun_ip / tun_gw
                         (어느 인터페이스가 타깃에 닿는지, 타깃이 보는 우리 주소 —
                          핸들러는 0.0.0.0이 아니라 거기 바인딩)
    worldmodel.md        검증된 사실 + 권한 지도
    hypotheses.md        보드. `redcat hypothesis`가 생성 (직접 편집 금지)
    journal.md           append-only 결정 기록
    recall.md            이전 engagement의 전례
    status.md            주기적 스냅샷
    critic.md            critic의 최신 질문
    target_health.md     UP / DOWN / MOVED
    report.md            산출물
    flags.txt            확보한 증명값
    logs/
      events.jsonl       append-only 진실: 모든 액션과 그 결과 분류
      index.db           파생 sqlite 인덱스 (재생성 가능)
      state.json         단일 조정 객체
      debate.md          debate 기록
      kickoff.txt        실제로 쓴 launch 프롬프트
      system_prompt.txt  실제로 쓴 operator core
      session_*.log      attempt별 raw solver 출력
    blobs/               content-addressed 도구 출력, dedupe됨
    recon/ enum/ loot/ exploit/ research/ reversing/ notes/ tools/ bin/ tmp/
```

## 트러블슈팅

| 증상 | 원인과 해결 |
|---|---|
| `NOT READY — n blocker(s)` | `redcat doctor`가 각각을 고치는 방법과 함께 알려줍니다 |
| "the hook never executed"로 중단 | `redcat doctor --fix` 후 재실행. 아무것도 기록·집행되지 않았으므로 중단이 옳습니다 |
| `[hook] WARNING: no frozen config.json` | 그 프로세스가 `redcat run`이 만든 타깃 디렉터리 안이 아닙니다 |
| 모든 명령이 스코프 밖으로 차단 | `engagement.toml`의 `[scope].allow`가 비었거나 틀렸습니다 |
| `SCOPE CANNOT BE VERIFIED` | 목적지가 명령 텍스트에 없습니다. `-iL file`·자리채움·디코드 대신 리터럴 IP나 FQDN으로 적으세요 — [safety.md](safety.md) |
| `NO AUTHORIZATION RECORD` | `client`, `authorized_by`, `window.end`를 채우세요 |
| HTB 이름이 해석되지 않음 | 로그인된 새 HAR을 `var/har/`에 떨어뜨리세요. `redcat doctor`가 토큰 상태를 보여줍니다 |
| 올바로 바인딩한 리스너에 `SCOPE CANNOT BE VERIFIED` | 수정됨 — 링크의 자기 주소는 면제입니다. 재발하면 명령의 주소가 `target.env`의 것과 다릅니다. `redcat status`로 확인 |
| 핸들러는 떠 있는데 아무도 붙지 않음 | 어느 인터페이스에 바인딩됐는지 확인. `ss -lntp`는 포트만이 아니라 **주소**를 보여줍니다. 터널 두 개에 `0.0.0.0:4444`면 콜백이 잘못된 링크로 갈 수 있습니다 |
| `termios.error: Inappropriate ioctl for device` | 제어 터미널 없음. 도구는 정상입니다 — tmux에서 띄우세요. `inconclusive / no-pty`로 분류되며 절대 refuted 벡터가 아닙니다 |
| 권한 명령이 멈춤 | `.env`에 `SUDO_PASS`를 넣거나, 실행 전에 직접 `SUDO_ASKPASS`를 export하세요 — 어느 쪽이든 askpass를 거치므로 비밀번호가 argv나 로그에 닿지 않습니다. 또는 계정에 NOPASSWD sudo |
| 타깃 도달 불가 | `engagement.toml`의 `[network].vpn`(또는 `.env`의 `HTB_OVPN`)을 설정하세요. 런처가 연결하고 타깃에 프로브합니다. `net.vpn_autofix = true`는 다른 프로필이 떠 있거나 게이트웨이가 host-unreachable을 반환할 때(잘못된 리전) 재연결도 합니다 |
| solver가 critic을 무시 | 무시할 수 없습니다 — debate가 타깃 행동을 차단합니다. `redcat status`에서 debate 상태를 확인하세요 |
| 런 디렉터리가 너무 큼 | `redcat prune --yes` |
| Pro Lab 지원 | 미구현. 미결 질문은 [docs/roadmap.md](../docs/roadmap.md) |
