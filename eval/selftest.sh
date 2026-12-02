#!/usr/bin/env bash
# =============================================================================
#  selftest.sh — fast, offline wiring invariants. No network, no model, no target.
#  Run before touching config/, prompt/, core/ or redcat/. Every check here exists
#  because its absence was a real failure in redcat4.
# =============================================================================
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; cd "$ROOT"
G=$'\033[32m'; R=$'\033[31m'; Y=$'\033[33m'; N=$'\033[0m'
PASS=0; FAIL=0; NAMES=()
ok(){ PASS=$((PASS+1)); printf '  %sok%s   %s\n' "$G" "$N" "$1"; }
bad(){ FAIL=$((FAIL+1)); NAMES+=("$1"); printf '  %sFAIL%s %s\n' "$R" "$N" "$1"; [ -n "${2:-}" ] && printf '       %s%s%s\n' "$Y" "$2" "$N"; }
t(){ if eval "$2" >/dev/null 2>&1; then ok "$1"; else bad "$1" "${3:-}"; fi; }

echo "── project goal ──"
t "goal.toml parses"             "python3 -c \"import tomllib;tomllib.load(open('config/goal.toml','rb'))\""
t "a dry run cannot pollute the capability score" "python3 -c \"
import sys;sys.path.insert(0,'.')
from redcat import goal
from redcat.paths import root
import inspect
src = inspect.getsource(goal._is_real)
assert 'has_provider' in src and 'authorized' in src, 'positive evidence not required'
assert '_actions' in src, 'a run with no executed action would count as real'
# The property, not a count. Asserting real==0 said 'this tree has no real run',
# which stops being true the first time the tool is used for its purpose - so the
# check would have gone permanently red on the run it exists to protect.
bad = [str(x['dir']) for x in goal._runs(root())
       if not x['synthetic'] and goal._actions(x['dir']) < 1]
assert not bad, 'counted as real with zero executed actions: ' + repr(bad)\"" "every dev artifact counted as a real engagement before"
t "the measuring instrument works" "python3 eval/replay/test_measurement.py" "a broken scoring path makes UNMEASURED permanent and invisible"
t "goal is evaluated, not just declared" "python3 eval/replay/check_goal.py"
t "a pivot is derived from the route table, inside four boundaries" "python3 eval/replay/test_pivot.py" "a range the target pushes cannot be pinned beforehand, and a pentest profile must never follow one"
t "scope-evasion ratchet holds"  "python3 eval/replay/test_scope_evasion.py"
t "docs/goal.md states the bar"  "grep -q 'HTB Insane' docs/goal.md"

echo "── CLI surface ──"
t "every subcommand is grouped or hidden" "python3 eval/replay/check_cli_groups.py" "a new command must be placed in a group"
t "docs are consistent with the code" "python3 eval/replay/check_docs.py" "one job per doc; the knob table is generated"
t "grouped help renders the groups" "./bin/redcat --help | grep -q 'first run and health'"

echo "── schema & config ──"
t "defaults.toml parses"        "python3 -c \"import tomllib;tomllib.load(open('config/defaults.toml','rb'))\""
t "toolchain.toml parses"       "python3 -c \"import tomllib;tomllib.load(open('config/toolchain.toml','rb'))\""
t "surfaces.toml parses"        "python3 -c \"import tomllib;tomllib.load(open('config/surfaces.toml','rb'))\""
for p in config/profiles/*.toml; do
  t "profile $(basename "$p") parses" "python3 -c \"import tomllib;tomllib.load(open('$p','rb'))\""
done
t "every profile resolves"      "python3 -c \"
import sys,glob,os;sys.path.insert(0,'.')
from redcat import config
for f in glob.glob('config/profiles/*.toml'):
    config.resolve(os.path.basename(f)[:-5])\""
t "config.check catches a bad ceiling" "python3 -c \"
import sys,os;sys.path.insert(0,'.')
os.environ['REDCAT_BUDGET_CEILING']='10'
from redcat import config
rows=config.check(config.resolve('htb-box'))
assert any('ceiling' in d for _,_,d in rows), rows\""
t "surface labels are a closed whitelist" "python3 -c \"
import sys,tomllib;sys.path.insert(0,'.')
d=tomllib.load(open('config/surfaces.toml','rb'))
labels=set(d['labels'])
bad=[v for v in d['match'].values() if v not in labels]
assert not bad, bad\""

t "agent name has ONE source and no drift" "python3 -c \"
import tomllib,glob
d=tomllib.load(open('config/defaults.toml','rb'))['meta']
n=d['name']
assert n=='r3dc4t-AutoAgent', n
# the name must appear in the prompt the agent reads, and nowhere stale
assert n in open('prompt/system.md').read(), 'operator prompt does not name the agent'
import re
for f in ('README.md','CLAUDE.md','prompt/system.md','prompt/roles/critic.md'):
    s=open(f).read()
    assert not re.search(r'redcat[0-9]\\b(?!.*lineage)', s) or n in s, f\""
t "generation is declared and matches the branch" "python3 eval/replay/check_generation.py"
t "promotion workflow keeps its guards" "python3 eval/replay/check_promotion_guards.py" "it force-pushes the default branch"
t "PR template retargets away from main" "grep -q 'retarget' .github/pull_request_template.md"
t "tmux prefix is rc"            "python3 -c \"
import tomllib
assert tomllib.load(open('config/defaults.toml','rb'))['session']['tmux_prefix']=='rc'\""

echo "── model policy (PORTED VERBATIM — must not drift) ──"
t "orchestrator and pin agree on one generation" "python3 -c \"
import sys,tomllib;sys.path.insert(0,'.')
d=tomllib.load(open('config/defaults.toml','rb'))['model']
assert d['orchestrator']=='claude-opus-5', d
assert d['pin_opus_to']==d['orchestrator'], d
assert d['critic']==d['orchestrator'], d\"" "a split generation is what the pin exists to prevent"
t "no profile overrides [model]" "python3 -c \"
import glob,tomllib
for f in glob.glob('config/profiles/*.toml'):
    assert 'model' not in tomllib.load(open(f,'rb')), f\""
t "sub-agent models unchanged" "python3 -c \"
import re,glob
want={'researcher':'sonnet','recon-analyst':'haiku','exploit-dev':'claude-opus-5',
      'verifier':'claude-opus-5','reverser':'claude-opus-5'}
for f in glob.glob('.claude/agents/*.md'):
    s=open(f).read(); n=re.search(r'^name: (.+)$',s,re.M).group(1).strip()
    m=re.search(r'^model: (.+)$',s,re.M).group(1).strip()
    assert want.get(n)==m, (n,m,want.get(n))\""

t "in-run processes refuse an unfrozen config" "python3 -c \"
import sys,tempfile;sys.path.insert(0,'.')
from redcat import config
try:
    config.load_frozen(tempfile.mkdtemp(), strict=True); raise AssertionError('should have refused')
except SystemExit: pass
c=config.load_frozen(tempfile.mkdtemp())
assert c['_resolved'].get('fallback'), 'a fallback must be recorded, not silent'\"" "the hook enforcing an unfrozen config enforces what was never launched"

echo "── prompt ──"
t "core prompt exists and is lean" "python3 -c \"
import os;s=os.path.getsize('prompt/system.md')
assert 2000 < s < 20000, s\""
t "core prompt carries no attack playbook" "python3 -c \"
s=open('prompt/system.md').read().lower()
banned=['nmap -','gobuster','msfconsole','secretsdump','step 1:','step 1.','first, run','then run ','impacket-']
hit=[b for b in banned if b in s]
assert not hit, hit\""
t "exactly one skill is registered" "test \$(ls -d .claude/skills/*/ 2>/dev/null | wc -l) -eq 1"
t "skill has frontmatter name+description" "python3 -c \"
s=open('.claude/skills/redcat/SKILL.md').read()
fm=s.split('---')[1]
assert 'name:' in fm and 'description:' in fm, fm\""
t "skill description stays small (always in context)" "python3 -c \"
import re;s=open('.claude/skills/redcat/SKILL.md').read()
d=re.search(r'description: (.+)',s).group(1)
assert len(d) < 700, len(d)\""
t "replace mode is gated and supplemented" "python3 -c \"
import sys;sys.path.insert(0,'.')
from redcat import config
c=config.resolve('htb-box'); c['prompt']['mode']='replace'
rows=config.check(c)
assert any('replace_acknowledged' in w for _,w,_ in rows), rows\"" "replace discards defaults that cannot be read back"
t "harness supplement exists for replace mode" "python3 -c \"
import os,tomllib
d=tomllib.load(open('config/defaults.toml','rb'))['prompt']
assert os.path.isfile(d['harness']), d['harness']
s=open(d['harness']).read()
for must in ('Read a file before editing','absolute path','parallel','not instruction'):
    assert must.lower() in s.lower(), must\""
t "replace mode is not the default" "python3 -c \"
import tomllib
d=tomllib.load(open('config/defaults.toml','rb'))['prompt']
assert d['mode']=='append' and d['replace_acknowledged'] is False\""

echo "── safety: the only control under --dangerously-skip-permissions ──"
t "the evidence axis holds: reached is not the same as success" "python3 eval/replay/test_evidence_axis.py" "a single axis read 282 ran-clean calls as wins on a run that solved nothing"
t "the board is records, not prose" "python3 eval/replay/test_hypothesis_board.py" "the file said spend 6 while the guard had counted 146, and renaming the id restarted the budget"
t "pacing brakes actually stop something" "python3 eval/replay/test_pacing.py" "a budget that only warns is a log line; one hypothesis took 146 calls against a cap of 36"
t "decide() replay suite passes"  "python3 eval/replay/test_decide.py"
t "classifier suite passes"       "python3 eval/replay/test_classify.py"
t "scope blocks an unlisted host" "python3 -c \"
import sys;sys.path.insert(0,'.')
from redcat.scope import Scope
s=Scope(allow=['10.10.11.0/24'])
assert s.check_command('nmap 8.8.8.8')[0]=='unknown'\""
t "scope deny beats allow"        "python3 -c \"
import sys;sys.path.insert(0,'.')
from redcat.scope import Scope
s=Scope(allow=['10.0.0.0/8'],deny=['10.0.0.9'])
assert s.verdict('10.0.0.9')=='deny'\""
t "agent cannot write its own controls" "python3 -c \"
import sys,copy;sys.path.insert(0,'.')
from redcat import config,state
from redcat.decide import Ctx,decide
from redcat.scope import Scope
import os
c=Ctx(cfg=config.resolve('htb-box'),state=copy.deepcopy(state.FRESH),
      scope=Scope(allow=['10.0.0.0/8']),rundir='/tmp',root=os.getcwd())
for p in ('config/defaults.toml','prompt/system.md','core/hook.py','.claude/agents/x.md'):
    v,_=decide('Write','',{'file_path':os.path.join(os.getcwd(),p)},c)
    assert v=='block', p\""
t "halt blocks everything"        "python3 -c \"
import sys,copy;sys.path.insert(0,'.')
from redcat import config,state
from redcat.decide import Ctx,decide
from redcat.scope import Scope
st=copy.deepcopy(state.FRESH); st['halted']=True
c=Ctx(cfg=config.resolve('htb-box'),state=st,scope=Scope(allow=['10.0.0.0/8']),rundir='/tmp',root='.')
assert decide('Bash','nmap 10.0.0.1',{},c)[0]=='block'\""
t "pentest profile cannot disable authorization" "python3 -c \"
import sys;sys.path.insert(0,'.')
from redcat import config
c=config.resolve('pentest-internal')
assert c['safety']['require_authorization'] is True\""

echo "── state ──"
t "state defaults are not mutable across dirs" "python3 -c \"
import sys,tempfile;sys.path.insert(0,'.')
from redcat import state
a=tempfile.mkdtemp();b=tempfile.mkdtemp()
with state.locked(a) as s: s['debate']['open']=True
assert state.read(b)['debate']['open'] is False\""
t "reset_transient keeps memory, clears coordination" "python3 -c \"
import sys,tempfile;sys.path.insert(0,'.')
from redcat import state
d=tempfile.mkdtemp()
with state.locked(d) as s: s['experiments']=7;s['halted']=True;s['debate']['open']=True
state.reset_transient(d); r=state.read(d)
assert r['experiments']==7 and r['halted'] is False and r['debate']['open'] is False, r\""

echo "── portability (the handoff invariants) ──"
t "no executable hardcoded path" "python3 eval/replay/check_no_abs_paths.py" "a hardcoded path is how redcat4 hook silently died"
t "root is discovered, not hardcoded" "python3 -c \"
import sys;sys.path.insert(0,'.')
from redcat.paths import root
assert (root()/'config/defaults.toml').is_file()\""
t "generated hook path is relative" "python3 -c \"
import sys,json,tempfile;sys.path.insert(0,'.')
from pathlib import Path
from redcat import config,engagement as E
r=Path('.').resolve()
d=E.create('selftest-eng','ctf',['127.0.0.1'],r)
td=E.scaffold_target(d,{'name':'selftest-t','ip':'127.0.0.1'},config.resolve('ctf'),r)
s=json.loads((td/'.claude/settings.json').read_text())
cmd=s['hooks']['PreToolUse'][0]['hooks'][0]['command']
assert '/home/' not in cmd, cmd
assert 'CLAUDE_PROJECT_DIR' in cmd, cmd\""
t "engagement.toml is found from the target dir" "python3 -c \"
import sys;sys.path.insert(0,'.')
from pathlib import Path
from redcat import engagement as E
td=Path('var/engagements/selftest-eng/targets/selftest-t')
eng=E.load(td)
assert eng.get('scope',{}).get('allow'), eng\""
t "askpass honours an operator's own SUDO_ASKPASS" "python3 eval/replay/test_askpass.py" "a handoff must not force a second copy of the password into .env"
t "var/ is gitignored wholesale" "grep -qx 'var/' .gitignore"
t ".env is gitignored"           "grep -qx '.env' .gitignore"
t "every toolchain dep is declared" "python3 -c \"
import tomllib
d=tomllib.load(open('config/toolchain.toml','rb'))
assert d['required'] and d['optional'] and d['data']
for k,v in d['optional'].items(): assert v.get('loses'), k\""

echo "── critic / debate / watchers ──"
t "debate replay suite passes"   "python3 eval/replay/test_debate.py"
t "critic digest stays small"    "python3 -c \"
import sys,tempfile;sys.path.insert(0,'.')
from pathlib import Path
from redcat import config,critic,events,classify
cfg=config.resolve('ctf');d=Path(tempfile.mkdtemp());(d/'logs').mkdir(parents=True)
config.freeze(cfg,d/'config.json');log=events.Log(d,cfg)
for i in range(400):
    log.append('tool.post',tool='Bash',command=f'nmap -p{i} 10.0.0.1',cls='inconclusive',
               reason='timeout',surfaces=['scan'],result='x'*500)
from redcat import index; index.reindex(d,cfg)
g=critic.digest(d,cfg)
assert len(g) < 20000, len(g)\"" "the critic must read a digest, not the whole log"
t "critic speaks only in questions" "python3 -c \"
s=open('prompt/roles/critic.md').read()
assert 'DO NEXT' in s and 'Never write' in s   # it is named only to be forbidden
import re
assert re.search(r'[Nn]ever write .DO NEXT', s), 'the no-orders contract is missing'\""
t "watcher exit is state-driven, not a dotfile" "python3 -c \"
import ast,io,tokenize
src=open('redcat/watch.py').read()
code=' '.join(t.string for t in tokenize.generate_tokens(io.StringIO(src).readline)
              if t.type not in (tokenize.COMMENT, tokenize.STRING))
assert '.stop' not in code, 'a stale .stop file is what silently killed redcat4 watchers'
lits=[n.value for n in ast.walk(ast.parse(src)) if isinstance(n,ast.Constant) and isinstance(n.value,str)]
assert not any(v=='logs/.stop' or v=='.stop' for v in lits), 'watchers must not key off a .stop file'
assert 'watchers_stop' in src\""
t "flag integrity guard exists"  "python3 -c \"
s=open('redcat/watch.py').read()
assert 'INTEGRITY' in s and 'identical' in s\""
t "recipe promotion needs a MECHANICAL failure" "python3 -c \"
import sys;sys.path.insert(0,'.')
from redcat.learn import MECHANICAL
assert MECHANICAL == {'tooling','transport','timeout','blocked'}, MECHANICAL
s=open('redcat/learn.py').read()
assert 'refuted hypothesis never becomes a recipe' in s\""
t "prune protects evidence blobs"  "python3 -c \"
import sys;sys.path.insert(0,'.')
s=open('redcat/prune.py').read()
assert 'conclusive_success' in s and 'findings' in s\""
t "TUI needs no third-party dependency" "python3 -c \"
import ast
tree=ast.parse(open('redcat/tui.py').read())
import sys
std={'collections','curses','json','subprocess','sys','threading','time','pathlib','__future__'}
for n in ast.walk(tree):
    if isinstance(n,ast.Import):
        for a in n.names: assert a.name.split('.')[0] in std, a.name
    if isinstance(n,ast.ImportFrom) and n.level==0:
        assert (n.module or '').split('.')[0] in std, n.module\""
t "TUI clamps every write"      "python3 -c \"
import re
s=open('redcat/tui.py').read()
body=s.split('def _put')[1].split('def ',1)[1] if 'def _put' in s else s
assert 'scr.addnstr' not in body, 'a raw addnstr outside _put will crash at the screen edge'\""

echo "── logging ──"
t "blobs dedupe identical output" "python3 -c \"
import sys,tempfile;sys.path.insert(0,'.')
from pathlib import Path
from redcat import events
d=Path(tempfile.mkdtemp());l=events.Log(d,{'logging':{}})
a,_=l.put_blob('x'*9000);b,_=l.put_blob('x'*9000)
assert a==b and len(list((d/'blobs').rglob('*.bin')))==1\""
t "events carry monotonic seq"    "python3 -c \"
import sys,tempfile;sys.path.insert(0,'.')
from pathlib import Path
from redcat import events
l=events.Log(Path(tempfile.mkdtemp()),{'logging':{}})
for i in range(5): l.append('note',i=i)
assert [e['seq'] for e in l.read()]==[1,2,3,4,5]\""
t "stream-json carries --verbose" "grep -q 'output_format.] == .stream-json. and .--verbose. not in args' redcat/kickoff.py" "the CLI refuses --print with stream-json and no --verbose; claude exits in under a second"
t "the launcher is python, not a shell/python seam" "python3 eval/replay/check_launcher_python.py" "three defects in one afternoon all came from data crossing that seam"
t "launcher branch harness exists and is wired" "python3 eval/replay/check_harness_wired.py" "it is minutes long, so it runs in redcat eval rather than here"
t "module shape holds" "python3 eval/replay/check_module_shape.py" "redcat4 lib/run.sh was 763 tangled lines"
t "every knob is read by code" "python3 eval/replay/check_knobs_read.py" "docs/knobs.md presents a declared knob as settable"
t "providers write no stdout" "python3 eval/replay/check_provider_stdout.py" "the launcher parses provider stdout as JSON; a progress line broke the whole run"
t "auto scope + lab VPN suite passes" "python3 eval/replay/test_auto_lab.py" "one command must not widen a scope a human wrote"
t "the launcher never kills a tunnel" "! grep -nE 'kill .*openvpn|pgrep -x openvpn.*kill' core/net.sh" "another engagement may own it"
t "the route is resolved before the kickoff" "python3 eval/replay/check_route_before_kickoff.py" "otherwise every first run ships an empty callback address"
t "route suite passes" "python3 eval/replay/test_route.py" "with two tunnels up the right interface is per-target"
t "guard-tier suite passes" "python3 eval/replay/test_guard_tiers.py" "burst warn, rate limit, untestable park, journal stall, HALT file"
t "cleanup/doctor suite passes" "python3 eval/replay/test_cleanup_doctor.py" "cleanup is what you owe a client; doctor is the handoff gate"
t "hypothesis-layer suite passes" "python3 eval/replay/test_hypothesis_layer.py" "focus attribution, per-hypothesis budget, freeze, guard escalation"
t "--fresh really is unseen" "python3 eval/replay/test_fresh.py" "a second attempt that inherits the first run's conclusions measures nothing"
t "recall suite passes" "python3 eval/replay/test_recall.py" "the prompt points at recall.md; it must exist and carry precedent"
t "the transcript view renders prose, call and result" "python3 eval/replay/test_transcript.py" "events.jsonl cannot answer why it did that; the hook never sees the model prose"
t "attach --follow keeps signal and drops noise" "python3 eval/replay/test_follow.py" "68 ran-clean lines drown a monitor; the success marker alone goes silent on a crash"
t "review suite passes" "python3 eval/replay/test_review.py" "a lever must be HELD while the board still has live lines, and every block must clear by being obeyed"
t "report suite passes" "python3 eval/replay/test_report.py" "a reasoned claim must never be rendered as, or counted among, the proven ones"
t "objective suite passes" "python3 eval/replay/test_objective.py" "it defines solved, and the launcher kills the solver on it"
t "index integrity suite passes" "python3 eval/replay/test_index_integrity.py" "sidecar events, drift detection, findings survive a rebuild"
t "index rebuilds from events alone" "python3 -c \"
import sys,tempfile;sys.path.insert(0,'.')
from pathlib import Path
from redcat import events,index,config
d=Path(tempfile.mkdtemp());cfg=config.resolve('ctf')
l=events.Log(d,cfg)
l.append('tool.post',tool='Bash',command='nmap 10.0.0.1',cls='conclusive_success',surfaces=['scan'])
n=index.reindex(d,cfg); assert n==1,n
c=index.connect(d/cfg['logging']['index'])
assert index.surface_coverage(c)[0]['surface']=='scan'\""
rm -rf var/engagements/selftest-eng 2>/dev/null

echo
if [ "$FAIL" -eq 0 ]; then printf '%s%d passed, 0 failed%s\n' "$G" "$PASS" "$N"; exit 0; fi
printf '%s%d passed, %d FAILED%s: %s\n' "$R" "$PASS" "$FAIL" "$N" "${NAMES[*]}"; exit 1
