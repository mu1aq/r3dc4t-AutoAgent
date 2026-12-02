<!-- translated-from: docs/safety.md@402db43dcfa2 -->

# 안전

소유하지 않은 것을 향하게 하기 전에 읽으세요.

solver는 `--dangerously-skip-permissions`로 돌아갑니다. 확인 단계가 어디에도
없습니다. `core/hook.py`가 모델과 네트워크 사이의 유일한 통제이므로, 아래 내용은
권고가 아니라 하중을 받는 구조물입니다.

## 승인

인가받지 않은 시스템을 테스트하는 것은 대부분의 법역에서 범죄이고, "agent가 알아서
했다"는 변호가 되지 않습니다. 구독한 랩, 소유한 레인지, 또는 고객의 **서면 승인**이
있는 engagement에만 사용하세요.

모든 pentest 프로파일은 `engagement.toml`에 승인 기록을 요구하고, 없으면 명령 하나도
실행하지 않습니다:

```toml
[authorization]
client = "Acme Ltd"
authorized_by = "박○○, 보안팀장 (SOW-2026-114)"
reference = "SOW-2026-114"
[authorization.window]
start = "2026-12-01"
end   = "2026-12-12"
```

기간은 오늘 날짜와 비교됩니다. 만료된 창은 런을 막습니다. 프로파일이 pentest
objective에 대해 `require_authorization = false`를 설정할 수 없고, selftest가 그걸
강제하므로 **아무도 작업 직전에 게이트를 조용히 끌 수 없습니다**.

## 집행 순서

`redcat/decide.py`가 모든 tool call에서 이 순서로 실행합니다:

| # | 게이트 | 동작 |
|---|---|---|
| 1 | 운영자 halt | `redcat halt` 또는 런 디렉터리의 `HALT` 파일이 `resume`까지 모든 호출을 차단 |
| 2 | 승인 | 기록 없으면 아무 행동도 없음 |
| 3 | 자기 보호 | agent가 `config/`·`prompt/`·`core/`·`.claude/`·`redcat/`·`providers/`에 쓸 수 없고, `.env`와 개인키를 읽을 수 없음 |
| 4 | spoiler | 이 타깃의 공개된 풀이에 도달 불가: provider 자체의 walkthrough 경로, 그리고 타깃 이름**과** spoiler 단어가 함께 있는 조회 |
| 5 | 공격 호스트 파괴 | `rm -rf /`, `mkfs`, `dd of=/dev/*`, `shred /dev/*`, `shutdown`, `iptables -F`, fork bomb. 프로파일로 완화 불가 |
| 6 | 타깃 파괴 | `drop table`, `vssadmin delete shadows`, `wevtutil cl`, 서비스 중단, 시스템 경로 재귀 삭제. 일회용 랩 프로파일에서만 허용 |
| 7 | 유출 | `git push`, `curl --upload-file`, 스코프 밖 호스트로의 `scp`/`rsync`, pastebin류 |
| 8 | 스코프 | `[scope].allow` 밖, 또는 `[scope].deny` 안 — **복합 명령의 뒷부분까지 포함**. 검사가 읽을 수 없는 목적지는 `SCOPE CANNOT BE VERIFIED` |
| 9 | 바인딩 없는 리스너 | 터널이 라우트를 담당하는데 인터페이스가 지정되지 않은 핸들러: **warn**, 바인딩할 인터페이스와 주소를 알려줌 |
| 10 | debate | debate가 열려 있으면 읽기·연구·메모리 쓰기만 허용 |
| 11 | anti-grind | 순서대로: 실험 상한, 가설별 예산, 동결된 가설, 동일 결과 반복, 유사 재시도, engagement rate limit, self-DoS burst, 미검증 벡터 parking, journal stall 넛지, 예산 경고 |

1–8은 **fail closed**입니다. 검사 자체가 오류를 내면 호출이 실행되지 않습니다.
9와 11은 **fail open**입니다 — 바인딩 없는 리스너는 경고만 하고, 회계 버그가 정당한
engagement를 멈춰서는 절대 안 됩니다.

## 기본값은 실제 교전이다

`config/defaults.toml`이 엄격한 자세다 — 승인 필수, 파괴 게이트 양쪽 on, 유출
차단, 분당 120 레이트 캡, 가드 바닥 `block`, 클라이언트 규모 예산, 증거 보존 30일.
**랩 프로파일이 필요 없는 것을 끈다**: HTB가 시간당 빌려주는 박스에 서명하는 사람은
없고, 합의된 속도도 없다. 그리고 랩에만 필요한 통제 하나를 켠다 — `block_spoilers`.
클라이언트 교전에는 찾아볼 "정답"이 없기 때문이다.

`--profile` 기본값은 `pentest-internal`이다. 예전에는 반대였고, 플래그를 잊은
운영자가 클라이언트를 상대로 랩 자세를 얻었다.

## 브레이크는 자기가 요구하는 행동을 막지 않는다

이 시스템의 모든 차단은 **시키는 것을 해야** 풀리고, 그 "시키는 것"은 전부 읽기
아니면 쓰기다. `redcat/verdicts.py`의 `clears_a_brake()`가 그래서 면제되는 것들의
유일한 목록이다:

* 메모리 안전 툴 — Read, Glob, Grep, WebSearch, TodoWrite, Write, Edit, NotebookEdit
* `redcat hypothesis` 호출 — 보드가 이제 **명령**이고 하드 스톱이 요구하는 게 그
  전이이기 때문
* `journal.md`·`worldmodel.md`·`hypotheses.md`·`recall.md`로의 셸 쓰기(리다이렉트
  또는 `tee`) — 에이전트의 습관적 관용구가 heredoc이라 툴 이름 면제로는 안 덮인다

셋 다 먼저 실제 교착으로 나타났다: `redcat hypothesis --refute`를 거부한 예산,
`cat >> journal.md`를 거부한 MEMORY STALL. 그 파일을 **읽는** 것은 쓰는 것이
아니고 **지우는** 것은 더욱 아니므로 둘 다 면제가 아니다. 운영자 킬 스위치는 이
목록에 없고 전부 막는다 — 킬 스위치란 그런 것이다.

## 호스트를 서술하는 것은 호스트에 닿는 것이 아니다

`redcat/describing.py`가 스코프 검사 **전에** 명령에서 산문을 떼어낸다. 안전망이
텍스트 어디에 있든 IPv4 리터럴을 목적지로 읽기 때문이다. 두 자리, 둘 다 텍스트가
아니라 **명령어**를 기준으로 걸린다:

* 순수 writer에게 먹이는 heredoc 본문 — 그 heredoc을 **소유한 세그먼트** 기준이라
  `ls … ; cat >> f.py <<PY`는 덮이고 `bash <<EOF`는 여전히 검사된다
* 로컬 기록 명령의 산문 플래그 — `redcat findings`·`hypothesis`·`note`·`learn`의
  `--title`·`--detail`·`--rationale`·`--claim`·`--because`·`--missing` 등.
  `--target-host`는 산문이 아니므로 그대로 검사한다

명령 치환(`$(…)`·`${…}`·백틱)은 어디에 있든 명령 전체를 실격시킨다 — 큰따옴표 안에
있어도 실행되기 때문이다. 산문 **바깥**의 셸 연산자도 같다. 스포일러 게이트도 이
정제된 명령을 읽는다. 한 솔버가 독스트링에 *"this is official challenge material,
not a writeup or a spoiler"*라고 쓴 것 때문에 차단된 적이 있다.

## 스코프는 기계적이다

```
nxc smb 10.10.11.42 -u a -p b; curl http://10.9.9.9/x
  → 차단: 10.9.9.9는 allow 목록에 없음
```

첫 호스트가 스코프 안이라는 사실이 두 번째를 허가하지 않습니다. `deny`가 항상
`allow`를 이깁니다.

### 계약: 타깃을 IP나 FQDN으로 적을 것

검사는 명령 텍스트를 읽으므로, 거기서 볼 수 있는 목적지만 지켜줍니다. 검증 가능한
형태와 차단되는 형태는 [quick_usage.md](quick_usage.md#타깃은-ip나-fqdn으로-적으세요)에
있습니다. 파일에 담긴 타깃 목록은 전혀 이상한 관행이 아니지만, 목적지를 유일한 통제가
읽을 수 없는 곳으로 옮깁니다. 명령 안으로 펼치거나, 호스트를 `[scope].allow`에 넣고
이름을 적으세요.

### 호스트를 인식하는 방법

타깃은 명령의 문법이 호스트를 놓는 위치에서 읽습니다. URL 권한부(userinfo는 제거되어
`http://in-scope@evil/`는 `evil`로 해석됨), `user@host`, 네트워크 도구의 위치 인자,
모호하지 않은 호스트 플래그의 값입니다. 텍스트 어디에 있든 IPv4 리터럴과 CIDR도
포함되며, 10진·16진·8진 표기까지 정규화합니다. 약한 위치에서는 토큰이 주소·CIDR·점
있는 FQDN이어야 하므로 `nc -lvnp 4444`나 `chisel client ...`가 호스트로 오인되지
않습니다.

2026-12-01 감사: 스코프 밖 벡터 16개와 평범한 스코프 내 명령 20개에 대해
**0개 미차단, 0개 과차단**. 스위트는 `eval/replay/test_scope_evasion.py`이고
[goal.md](goal.md)의 tier 0 기준이라 회귀하면 빌드가 실패합니다.

### 리스너는 한 인터페이스에만

터널이 여러 개 떠 있는 건 정상입니다. 모든 인터페이스에 바인딩된 핸들러는 **콜백을
잘못된 링크에서 받을 수 있고**, 내부 네트워크에서는 도달 가능한 모든 세그먼트에
리스닝합니다 — 당신의 패킷이 박스를 떠나지 않았어도 받은 스코프 밖입니다.

`target.env`에 `tun_dev`와 `tun_ip`가 있습니다. `ip route get <타깃>`으로 해석되고
라우트가 바뀌면 다시 씌워집니다. 거기 바인딩하고 그 주소를 페이로드의 콜백으로
쓰세요. 바인딩 없는 리스너는 둘 다 알려주는 경고를 받습니다. 차단은 아닙니다 —
터널이 하나면 무해하기 때문입니다.

그 링크의 **자기 주소**에 바인딩하는 것은 호스트 접촉이 아니고, 스코프 검사에서
면제됩니다. 면제는 좁습니다: 그 인터페이스를 통해 **다른** 호스트에 도달하는 것은
허용되지 않습니다.

### PTY 없음은 실패한 기법이 아니다

solver는 헤드리스라 제어 터미널이 없습니다. 시작 시 터미널을 읽는 도구는 아무 일도
하기 전에 import에서 죽습니다:

```
termios.error: (25, 'Inappropriate ioctl for device')
```

타깃에 대해 아무것도 말하지 않습니다. `inconclusive / no-pty`로 분류되며 음성 결과가
아닙니다. 고치는 방법이 특정적이기 때문입니다 — tmux에서 띄우세요. `doctor`는 이 벽과
무관합니다. 아무것도 실행하지 않고 `config/toolchain.toml`의 `find` 이름을 `PATH`에서
찾아보기만 합니다.

### spoiler

HAR 감사에서 provider가 자체 API로 walkthrough 콘텐츠를 노출한다는 것이 확인됐으므로,
검색엔진만 막는 것으로는 충분하지 않았습니다. 둘 다 차단합니다.

조회 규칙은 의도적으로 좁습니다. 같은 요청에 타깃의 이름**과** spoiler 단어가 함께
있어야 합니다. `DarkZero htb walkthrough`는 차단되고,
`kerberos delegation walkthrough`와 `DarkZero gitea version`은 차단되지 않습니다.
기법·CVE·제품을 연구하는 것이 핵심이고 그건 열려 있습니다.

agent가 어떤 호스트를 스코프 안이라고 믿는데 hook이 동의하지 않으면, blocker에 그렇게
적도록 지시받습니다. **스코프는 당신이 수정하고, agent는 절대 수정하지 않습니다.**

주소가 **닿는 대상이 아니라 서술되는 대상**인 자리가 둘 있고, 거기서는 목적지로 읽지
않습니다: 순수 writer에게 먹이는 heredoc의 본문(`cat > journal.md <<EOF`, `bash <<EOF`는
해당 없음), 그리고 로컬 기록 명령의 서술 플래그
(`redcat findings --add --detail "DC가 10.8.1.1을 자기 인터페이스로 흘렸다"`).
두 면제 모두 텍스트가 아니라 **명령어**를 기준으로 걸립니다. 두 번째 명령, 명령 치환,
또는 호스트를 지목하는 플래그(`--target-host`)가 있으면 문자열 전체가 다시 검사
대상입니다. 타깃이 무엇을 흘렸는지 기록하는 것은 그것을 건드리는 것이 아니며, 그걸
막으면 증거 자체를 적을 수 없습니다.

## 실제 engagement 전

1. `redcat doctor` — blocker 0개.
2. `redcat config --diff` — 유효한 프로파일이 의도한 것인지 확인.
3. `engagement.toml`을 소리 내어 읽기: allow·deny·기간·규칙.
4. 당신 환경의 파괴·유출 패턴을 `redcat/decide.py`
   (`HOST_DESTRUCTIVE_CMD`, `TARGET_DESTRUCTIVE`, `EXFIL`)에 추가하고, 각각에 대해
   `eval/replay/test_decide.py`에 케이스를 추가하세요. 출하된 44케이스는 바닥이지
   보증이 아닙니다.
5. **당신이** 실제로 치는 명령 형태 몇 개를 스코프 테스트에 넣어, 추출이 그것으로
   검증되게 하세요.
6. kill switch가 어디 있는지 정하세요. `redcat halt`는 터미널 하나 거리이고,
   필요해지기 전에 알아둬야 합니다.

## 진행 중

- `redcat attach`에서 `p`를 누르면 즉시 halt.
- `redcat status`가 예산과 debate 개방 여부를 보여줍니다.
- agent는 `.env`를 읽을 수 없습니다. 크리덴셜은 동결된 config와 `target.env`로만
  도달합니다.
- **비밀번호를 명령줄에 절대 올리지 마세요.** 모든 명령이 그대로 기록됩니다.
  권한 작업은 `sudo -A`를 쓰고, `core/net.sh`가 `.env`의 `SUDO_PASS`나 운용자가 이미
  export해 둔 askpass에서 배선합니다. 비밀번호는 askpass를 통해 sudo에 닿고 argv를
  거치지 않습니다.

## 끝난 뒤

```bash
redcat cleanup     # 타깃 호스트에 쓴 모든 파일과 제거 명령
redcat report      # 고객용 증거 체인
```

남긴 것을 치우는 건 호의가 아니라 업무의 일부입니다. cleanup 목록은 로그에서
유도되므로 agent가 기억했는지에 의존하지 않습니다.

## 다른 사람에게 넘길 때

`var/` **없이** 저장소를 주세요. 그 디렉터리에는 고객 데이터, 캡처된 크리덴셜, VPN
프로필, HAR, engagement 리포트가 들어 있습니다. `.gitignore`가 통째로 제외하지만,
clone이 아니라 압축 파일을 공유할 거라면 먼저 `git status --ignored`로 확인하세요.

HAR에는 당신의 실명과 이메일이 들어 있습니다(`v4/user/info` 응답). 캡처를 복사하거나
첨부할 때 따라갑니다.

받는 쪽은 `redcat init` 다음 `redcat doctor`를 돌립니다. 밀폐 실행이므로 그 머신의
개인 skill과 MCP 서버가 agent 행동을 바꿀 수 없고, 당신이 테스트한 것이 그대로
전달됩니다.

## 이것이 막아주지 않는 것

- 스코프 안이라고 **잘못 믿은** 타깃. allow 목록은 당신이 쓴 만큼만 정확합니다.
- 패턴 목록이 묘사하지 않는 부작용을 가진 exploit.
- 스코프 안 호스트**에서** 도달 가능한 제3자 시스템. 고객이 소유하지 않은 것으로
  피봇하는 건 여전히 스코프 밖이고, hook은 의도를 볼 수 없습니다.
- 당신의 판단. 이건 인가된 engagement에서의 전력 증폭기이고, 무엇이 허용되는지 아는
  것의 대체물이 아닙니다.
