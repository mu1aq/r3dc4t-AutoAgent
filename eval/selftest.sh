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

echo "── model policy (PORTED VERBATIM — must not drift) ──"
t "orchestrator pinned to opus-4-8" "python3 -c \"
import sys,tomllib;sys.path.insert(0,'.')
d=tomllib.load(open('config/defaults.toml','rb'))['model']
assert d['orchestrator']=='claude-opus-4-8', d
assert d['pin_opus_to']=='claude-opus-4-8', d\""
t "no profile overrides [model]" "python3 -c \"
import glob,tomllib
for f in glob.glob('config/profiles/*.toml'):
    assert 'model' not in tomllib.load(open(f,'rb')), f\""
t "sub-agent models unchanged" "python3 -c \"
import re,glob
want={'researcher':'sonnet','recon-analyst':'haiku','exploit-dev':'claude-opus-4-8',
      'verifier':'claude-opus-4-8','reverser':'claude-opus-4-8'}
for f in glob.glob('.claude/agents/*.md'):
    s=open(f).read(); n=re.search(r'^name: (.+)$',s,re.M).group(1).strip()
    m=re.search(r'^model: (.+)$',s,re.M).group(1).strip()
    assert want.get(n)==m, (n,m,want.get(n))\""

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
t "replace mode requires a captured baseline" "python3 -c \"
import sys;sys.path.insert(0,'.')
from redcat import config
c=config.resolve('htb-box'); c['prompt']['mode']='replace'
rows=config.check(c)
assert any('baseline' in d for _,_,d in rows), rows\""

echo "── safety: the only control under --dangerously-skip-permissions ──"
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
t "var/ is gitignored wholesale" "grep -qx 'var/' .gitignore"
t ".env is gitignored"           "grep -qx '.env' .gitignore"
t "every toolchain dep is declared" "python3 -c \"
import tomllib
d=tomllib.load(open('config/toolchain.toml','rb'))
assert d['required'] and d['optional'] and d['data']
for k,v in d['optional'].items(): assert v.get('loses'), k\""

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
