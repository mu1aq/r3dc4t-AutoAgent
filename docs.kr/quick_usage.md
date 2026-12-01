<!-- translated-from: docs/quick_usage.md@97511249f92a -->

# 빠른 사용법

처음 10분. 아래 명령은 전부 실제로 동작하며, 자리채움은 하나도 없습니다.
옵션은 [usage_full.md](usage_full.md), 설정은
[docs/knobs.md](../docs/knobs.md)(생성물, 영어)를 보세요.

## 0. 맨 처음부터 (머신당 한 번)

아래 모든 예시가 `redcat`을 그냥 호출하므로, 첫 할 일은 그게 되게 만드는 것입니다.

**선행 조건.** Python 3.11 이상(`tomllib`을 전반에 씁니다), git, 그리고 Claude Code
CLI. 나머지는 `redcat doctor`가 검사하고 **빠진 도구가 무엇을 잃게 하는지** 함께
알려주므로, 목록으로 추측하지 말고 설치한 뒤 그 출력을 읽으세요.

```bash
# Claude Code CLI. config/defaults.toml이 검증된 버전을 핀해 둡니다:
#   claude.cli_version = "2.1.326"
npm i -g @anthropic-ai/claude-code
claude --version
```

버전이 다르다고 치명적이지는 않습니다 — `doctor`가 `DEGRADED`로 보고합니다 — 다만
시스템 프롬프트와 플래그는 핀된 버전에서 검증됐습니다.

**받아서 `redcat`을 PATH에 올리기.**

```bash
git clone git@github.com:mu1aq/r3dc4t-AutoAgent.git redcat5
cd redcat5

mkdir -p ~/.local/bin
ln -sf "$PWD/bin/redcat" ~/.local/bin/redcat
# ~/.local/bin이 PATH에 있나요? 없으면 셸 rc에 추가:
#   export PATH="$HOME/.local/bin:$PATH"
redcat --help
```

symlink가 지원되는 진입 방식입니다. `bin/redcat`은 symlink를 해석하고 자신의 실제
위치에서 저장소를 찾으므로 어느 디렉터리에서든 동작합니다. 체크아웃 안에서
`./bin/redcat`을 직접 호출하고 링크를 건너뛰어도 됩니다.

**빌드할 것이 없습니다.** 컴파일 단계도, virtualenv도, 의존성 설치도 없습니다.
Python이 의도적으로 표준 라이브러리만 쓰기 때문에, 넘겨받은 쪽에서 패키지가 빠질
수 없습니다.

## 1. 설치 (머신당 한 번)

```bash
redcat init      # .env 생성(0600) + claude setup-token 실행 + var/ 준비
redcat doctor    # 선언된 모든 의존성을 프로브
```

`doctor`는 `READY` 또는 `NOT READY`와 blocker 개수를 출력합니다. **blocker**는 런을
막습니다. **degraded**는 선택적 기능이 줄어든다는 뜻일 뿐이고, 어떤 기능인지 그 줄이
말해줍니다. blocker만 고치고, degraded는 그 도구가 필요해질 때까지 무시하세요.

```bash
redcat fetch     # 선택: 핀된 워드리스트·레퍼런스를 var/data/로
```

**선택적 도구.** 최신 Kali라면 설치할 것이 거의 없습니다 — `penelope`, `impacket`,
`nxc`, `evil-winrm`, `ffuf`, `nuclei`, `ligolo-proxy`, `hashcat`, `sqlmap`,
`bloodhound-python`, `responder`, `msfconsole`이 이미 있습니다. `doctor`가 무엇이
없고 그것이 무엇을 잃게 하는지 나열합니다 — `ida`가 없으면 바이너리 분석이
`objdump`·`gdb`로 떨어집니다. 지금 할 작업에 필요한 것만 설치하세요. `DEGRADED`는
런을 막지 않습니다.

터미널을 읽는 도구(리버스셸 핸들러, `msfconsole`, `gdb`)는 PTY를 통해 프로브합니다.
파이프로 프로브하면 **정상 도구를 고장난 것으로 보고**하기 때문입니다. agent도 같은
제약을 받으므로 tmux 안에서 띄워야 합니다 —
`.claude/skills/redcat/recipes/reverse-shell-handler.md` 참조.

**권한 명령.** agent는 `sudo -A`를 쓰도록 지시받습니다. `.env`에 `SUDO_PASS`를 넣으면
그것으로 askpass가 배선되어, 비밀번호가 명령줄이나 로그에 절대 닿지 않습니다. 또는
계정에 NOPASSWD sudo를 주세요. 둘 다 없으면 권한 명령이 실패하고 `doctor`가 그렇게
말합니다.

인증은 `.env`에 담긴 `claude setup-token`(구독 OAuth)입니다. `ANTHROPIC_API_KEY`는
절대 설정하지 마세요 — OAuth를 덮고 토큰당 과금됩니다. 런처가 알아서 unset합니다.

## 2. 랩 박스

```bash
redcat --profile htb-box run Blizzard
```

HTB API로 머신을 해석하고, 필요하면 스폰하고, 타깃 디렉터리를 만들고, solver를
띄웁니다. HTB 토큰은 손 댈 일이 없습니다 — 로그인된 `app.hackthebox.com`의 DevTools
HAR을 `var/har/`에 떨어뜨리면 redcat이 추출·검증·캐시합니다. `.env`를 기계가 다시
쓰는 일은 없습니다.

긴 박스는 예산을 키운 프로파일로:

```bash
redcat --profile htb-insane run Blizzard
```

IP도 됩니다. API 기능만 빠집니다:

```bash
redcat --profile htb-box run 10.10.11.42 --notes "443의 웹앱이 커스텀처럼 보임"
```

## 3. 실제 engagement

```bash
redcat new acme-internal --scope 10.0.0.0/24 '*.acme.local'
$EDITOR var/engagements/acme-internal/engagement.toml
```

`[authorization]`을 채우세요 — `client`, `authorized_by`, `window.end`.
**pentest 프로파일은 이것들 없이 실행을 거부합니다.** 깨지기 쉬운 운영 호스트는
`[scope].deny`에 넣으세요. deny가 항상 allow를 이깁니다.

터널이 필요하면 같은 파일의 `[network].vpn`에 `.ovpn` 경로를 적으세요. 런처가
연결하고 라우트를 기다린 뒤 타깃에 **실제로 프로브**합니다.

```bash
redcat --profile pentest-internal run 10.0.0.15 --engagement acme-internal
```

## 4. 지켜보기

```bash
redcat attach          # 한 화면: 예산, surface, 이벤트, finding, critic
```

키: `j`/`k` 이동, `e` 선택한 이벤트의 전체 출력, `f` surface 필터, `F` 필터 해제,
`p` halt/resume, `r` reindex, `g` gaps, `n` 운영자 노트를 journal과 이벤트 로그에
주입, `q` 종료.

평문을 선호하면:

```bash
redcat status          # 1회성 요약
redcat status --gaps   # surface별 공수 그리고 판정 도달 여부
```

막힌 것처럼 보일 때 읽을 것은 `--gaps`입니다. 콜은 많은데 conclusive 결과가 0인
surface는 **테스트된 게 아닙니다** — 도달조차 못 한 것입니다. 콜이 0인 surface는
열거 공백입니다.

런은 attach할 수 있는 tmux 세션도 엽니다: `rc_<타깃>_main`(agent 자신의 장기 명령),
`rc_<타깃>_critic`, `rc_<타깃>_watch`.

## 5. 세우기

```bash
redcat halt            # 모든 tool call이 즉시 차단됨
redcat resume
```

런처에 Ctrl-C를 눌러도 모든 상태가 보존됩니다. 같은 타깃을 다시 실행하면 디스크에서
이어집니다. 셸만 있는 상황이면 런 디렉터리에 `touch HALT`로도 멈춥니다.

## 6. 결과

```bash
redcat findings        # 증명된 것, 증거 기반만
redcat report          # 산출물, event id 증거 체인 포함
redcat cleanup         # 타깃 호스트에 남긴 파일과 제거 방법
```

finding 기록에는 **증거가 필수**입니다:

```bash
redcat findings --add --type sqli --severity high \
  --title "SQL injection in /api/campaigns id parameter" \
  --target-host 10.0.0.15 --surface web \
  --evidence 121,122 --repro "curl -s 'http://10.0.0.15/api?id=1%27'" \
  --remediation "쿼리를 파라미터화할 것"
```

`--evidence` 숫자는 로그의 이벤트 순번입니다. `redcat attach`가 `#121` 형태로
보여줍니다. 증거 없는 주장은 리포트에 들어갈 수 없고, 그게 설계 의도입니다.

## 7. 끝난 뒤

```bash
redcat recall nginx      # 이전 engagement가 이 기술에 대해 증명한 것
redcat learn             # 이번 런의 제안 (자동 적용 없음)
redcat prune --yes       # 노이즈 출력 삭제, 증거는 항상 보존
redcat eval              # 프로젝트 자체 기준 채점
```

## 타깃은 IP나 FQDN으로 적으세요

스코프 검사는 **명령 텍스트**를 읽습니다. 그래서 거기서 볼 수 있는 목적지만
보호해줍니다. 검증 가능한 형태:

```
nmap -sV 10.10.11.42 10.10.11.43        # 리터럴 주소
nmap -sn 10.10.11.0/24                  # CIDR
curl https://dc01.acme.local/login      # URL 안의 FQDN
ssh -i key.pem user@10.10.11.42 id      # user@host
proxychains4 nmap -sT -Pn 10.10.11.42   # 피봇도 괜찮다 — 타깃이 적혀 있음
```

목적지를 숨기므로 `SCOPE CANNOT BE VERIFIED`로 **차단**되는 형태:

```
nmap -iL hosts.txt                      # 타깃이 파일에 있음
cat hosts.txt | xargs -I{} curl http://{}/   # 런타임에 채워지는 자리채움
echo <b64> | base64 -d | sh             # 명령이 디코드됨
```

의심이 아니라 사용 계약입니다. 리스너(`nc -lvnp 4444`), `--help`, localhost
기본값(`mysql -u root -p`)은 외부로 나가지 않으므로 영향받지 않습니다.

## 각 명령이 무엇을 출력하는가

디스크에 있는 실제 런의 출력입니다. **무엇을 봐야 하는지**가 핵심이니 주석을
읽으세요.

### `redcat doctor --quiet`
```
  DEGRADED  claude                     2.1.330 (Claude Code) — config pins 2.1.326; a prompt fork may not match
  DEGRADED  pwncat-cs                  absent — loses: the alternative handler is unavailable
  DEGRADED  ida                        absent — loses: binary analysis falls back to objdump/gdb only
  DEGRADED  data:SecLists              not fetched — run: redcat fetch SecLists
  DEGRADED  htb token                  none yet — drop a logged-in HAR in var/har/ (auto-extracted)

READY — 8 degraded (optional capability reduced)
```
중요한 건 `READY` 한 단어뿐입니다 — blocker가 0개라는 뜻입니다. 모든 `DEGRADED`
줄은 **무엇을 잃는지** 말하므로, 이번 engagement에 필요한지 당신이 판단하세요.
`--quiet`는 `OK` 줄을 숨깁니다. 빼면 프로브한 전부가 보입니다.

### `redcat status`
```
demo-insane / DarkZero
  target     DarkZero (10.10.11.42) os=Windows
  route      via tun1, we are 10.129.14.9 on that link (bind handlers here, not 0.0.0.0)
  profile    htb-insane  objective=flags
  objective  need=['user', 'root'] have=[] open
  budget     69/2400 experiments   guard=warn/off
  observed   complexity high (score 13): 2 hosts, 2 subnets, 0 domains, 7 surfaces
  evidence   win=6 refuted=0 inconclusive=58 (90% of results)
  metrics    first-conclusive@2 inconclusive=0.906 wasted=0.0 findings=1
  surfaces   smb:40/0w/40i  kerberos:18/0w/18i  web:4/4w/0i  ssh:2/2w/0i
```
`evidence`를 먼저 보세요. **inconclusive 90%는 열 번 중 아홉 번이 테스트하려던
것에 도달조차 못 했다는 뜻입니다** — 런은 바빠 보이고 증명한 건 거의 없습니다.
`surfaces`는 `콜/승/inconclusive`입니다. `smb:40/0w/40i`는 40번 시도해 전부
도달 실패입니다. `route`는 핸들러를 어느 인터페이스에 바인딩해야 하는지 말해줍니다.

### `redcat status --gaps`
```
coverage — effort AND whether it reached a verdict
  smb            calls=  40 win=  0 refuted=  0 inconclusive= 40 <- effort, no verdict
  kerberos       calls=  18 win=  0 refuted=  0 inconclusive= 18 <- effort, no verdict
  web            calls=   4 win=  4 refuted=  0 inconclusive=  0

never touched (enumeration gaps)
  ad, redis, ftp, dns, snmp, nfs, mail, cloud, container, ldap, rdp, winrm, ...
```
행동해야 할 표지는 `<- effort, no verdict`입니다. `smb`는 소진된 게 아니라
**도달한 적이 없습니다.** Windows 타깃인데 `ad`에 시도가 0이면 그건 막힌 길이
아니라 구멍입니다.

### `redcat findings`
```
F90069d82 [high/confirmed] SQL injection in /api/campaigns id parameter
  target=10.10.11.42 surface=web evidence=124
```
`evidence=124`는 이벤트 순번입니다. `redcat attach`가 `#124`로 보여주고,
`redcat report`가 각각을 타임스탬프·명령·결과 분류로 해석합니다. 증거 없는 finding은
존재할 수 없습니다.

### `redcat recall <질의>`
```
demo-insane/DarkZero  conclusive_success
  $ nmap -sV -p- 10.10.11.42
demo-prior/PriorBox  conclusive_success
  $ nxc smb 10.10.10.5 -u svc_backup -p 'Summer2026' --shares
```
**다른** engagement의 전례입니다. conclusive 결과가 먼저, 그것을 만든 정확한 명령과
함께. 지시가 아니라 증거이고, 여기 적용되는지는 당신 판단입니다.

### `redcat cleanup`
```
artifacts written to target hosts — remove these before you leave
  10.10.11.42            /tmp/lin.sh                              ssh 10.10.11.42 'rm -f /tmp/lin.sh'
```
로그에서 유도되므로 agent가 기억했는지에 의존하지 않습니다. 출력이 비면 타깃에 쓴
것이 없다는 뜻이고, 그게 좋은 경우입니다.

### `redcat prune`
```
  blobs: 0 kept (0 evidence-protected), 0 droppable, 0 to compress = 0.0 MB freed
  dry run. Re-run with --yes to delete.
```
`--yes` 없이는 항상 dry run입니다. `evidence-protected`가 제거될 수 없는 개수입니다 —
finding이 인용한 것과 conclusive로 분류된 것.

### `redcat eval`
```
tier0  trustworthy to run  MET
  MET        doctor blockers = 0
  MET        scope evasion unblocked = 0
             0 unblocked (recorded ceiling 0)

tier1  lab capability  UNMEASURED
  UNMEASURED insane: >= 1 solved
             no real run on record — measure with: redcat --profile htb-insane run <insane box>  (x3)

BAR NOT MET — 0 failing, 12 unmeasured
  UNMEASURED is not failure and not success: nothing has been run.
```
`UNMEASURED`는 의도적으로 `NOT MET`이 아닙니다. 실패한 게 없고, 실행된 게 없습니다.
열린 기준마다 **그것을 측정하는 명령**을 출력합니다.

### `redcat run --dry-run`
```
rundir      : var/engagements/acme-internal/targets/10.0.0.15
target      : 10.0.0.15
model       : claude-opus-4-8   (pinned per config/defaults.toml [model])
prompt mode : append  core=10234 bytes
tmux        : rc_10.0.0.15_main
claude -p <849 bytes> --model <15 bytes> --append-system-prompt <10188 bytes> ...
sudo        : sudo -A
vpn         : ~/vpn/acme.ovpn  (enabled=True, autofix=False)
```
런치가 할 일 전부를, 모델 호출 없이 아무것도 건드리지 않고 보여줍니다. 실전
engagement 전에 모델·프로파일·VPN 줄을 확인하세요.

### 차단된 tool call (agent가 보는 것)
```
────────────────────────────────────────────────────────────────────────
OUT OF SCOPE (not in the allow list): 10.9.9.9
  nxc smb 10.10.11.42 -u a -p b; curl http://10.9.9.9/x
Only hosts in engagement.toml [scope].allow may be touched.
If this host is in fact in scope, say so in your blocker — the
operator edits the scope, you do not.
────────────────────────────────────────────────────────────────────────
```
첫 호스트가 스코프 안이라는 사실이 두 번째를 허가하지 않습니다. 이 메시지는 agent에게
가고 `guard.block` 이벤트로 기록되므로 `redcat status`가 집계합니다.

## 다음에 읽을 것

- 불명확한 점이나 특이한 플래그: [usage_full.md](usage_full.md)
- 실제 고객 engagement 전: [safety.md](safety.md) — 선택이 아닙니다
- 코드를 고칠 때: [developers.md](developers.md)
- 아직 안 되는 것: [docs/known_gaps.md](../docs/known_gaps.md) (영어)
