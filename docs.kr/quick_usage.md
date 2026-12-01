<!-- source: docs/quick_usage.md · translated-from: 7fea9c2 -->

# 빠른 사용법

처음 10분. 아래 명령은 전부 실제로 동작하며, 자리채움은 하나도 없습니다.
옵션은 [usage_full.md](usage_full.md), 설정은
[docs/knobs.md](../docs/knobs.md)(생성물, 영어)를 보세요.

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

## 다음에 읽을 것

- 불명확한 점이나 특이한 플래그: [usage_full.md](usage_full.md)
- 실제 고객 engagement 전: [safety.md](safety.md) — 선택이 아닙니다
- 코드를 고칠 때: [developers.md](developers.md)
- 아직 안 되는 것: [docs/known_gaps.md](../docs/known_gaps.md) (영어)
