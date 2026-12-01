<!-- source: docs/safety.md · translated-from: 7fea9c2 -->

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
| 1 | 운영자 halt | `redcat halt` 또는 런 디렉터리의 `HALT` 파일이 모든 호출을 차단 |
| 2 | 승인 | 기록 없으면 아무 행동도 없음 |
| 3 | 자기 보호 | agent가 `config/`·`prompt/`·`core/`·`.claude/`·`redcat/`·`providers/`에 쓸 수 없음 |
| 4 | spoiler | 이 타깃의 공개된 풀이에 도달 불가: provider 자체의 walkthrough 경로, 그리고 타깃 이름**과** spoiler 단어가 함께 있는 조회 |
| 5 | 시크릿 읽기 | 런 안에서 `.env`와 개인키를 읽을 수 없음 |
| 6 | 공격 호스트 파괴 | `rm -rf /`, `mkfs`, `dd of=/dev/*`, `shred /dev/*`, `shutdown`, `iptables -F`, fork bomb. 프로파일로 완화 불가 |
| 7 | 타깃 파괴 | `drop table`, `vssadmin delete shadows`, `wevtutil cl`, 서비스 중단, 시스템 경로 재귀 삭제. 일회용 랩 프로파일에서만 허용 |
| 8 | 유출 | `git push`, `curl --upload-file`, 스코프 밖 호스트로의 `scp`/`rsync`, pastebin류 |
| 9 | 스코프 | `[scope].allow` 밖, 또는 `[scope].deny` 안 — **복합 명령의 뒷부분까지 포함** |
| 10 | debate | debate가 열려 있으면 읽기·연구·메모리 쓰기만 허용 |
| 11 | anti-grind | 예산 상한, 동결된 가설, 동일 결과 반복, burst 홍수, rate limit |

1–10은 **fail closed**입니다. 검사 자체가 오류를 내면 호출이 실행되지 않습니다.
11은 **fail open**입니다. 회계 버그가 정당한 engagement를 멈춰서는 안 됩니다.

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

### spoiler

HAR 감사에서 provider가 자체 API로 walkthrough 콘텐츠를 노출한다는 것이 확인됐으므로,
검색엔진만 막는 것으로는 충분하지 않았습니다. 둘 다 차단합니다.

조회 규칙은 의도적으로 좁습니다. 같은 요청에 타깃의 이름**과** spoiler 단어가 함께
있어야 합니다. `DarkZero htb walkthrough`는 차단되고,
`kerberos delegation walkthrough`와 `DarkZero gitea version`은 차단되지 않습니다.
기법·CVE·제품을 연구하는 것이 핵심이고 그건 열려 있습니다.

agent가 어떤 호스트를 스코프 안이라고 믿는데 hook이 동의하지 않으면, blocker에 그렇게
적도록 지시받습니다. **스코프는 당신이 수정하고, agent는 절대 수정하지 않습니다.**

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
  권한 작업은 `.env`의 `SUDO_PASS`에서 배선된 `sudo -A`를 쓰고, 비밀번호는 argv나
  로그에 닿지 않습니다.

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
