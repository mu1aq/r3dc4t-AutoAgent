#!/usr/bin/env python3
"""The transcript view: what the model said, what it ran, what came back.

events.jsonl cannot answer "why did it do that" -- the hook fires on tool calls, so
the model's prose never reaches it. This renders logs/session_*.log instead, and the
properties that matter are that nothing in the chain is silently dropped and that one
record never explodes into a stream nobody can read.
"""
import json
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from redcat import transcript as T  # noqa: E402

PASS = FAIL = 0


def chk(label, got, want):
    global PASS, FAIL
    if got == want:
        PASS += 1
    else:
        FAIL += 1
        print(f"  FAIL {label}: want {want!r}, got {got!r}")


def A(*blocks, ts="2026-12-02T12:00:00Z"):
    return {"type": "assistant", "timestamp": ts, "message": {"content": list(blocks)}}


# the model's own prose -- the whole reason this view exists
chk("text rendered", "ranking the surfaces" in
    " ".join(T.render(A({"type": "text", "text": "ranking the surfaces"}))), True)
chk("thinking rendered", "weighing" in
    " ".join(T.render(A({"type": "thinking", "thinking": "weighing"}))), True)
chk("thinking can be left out",
    T.render(A({"type": "thinking", "thinking": "weighing"}), show_thinking=False), [])
chk("empty text is not a line", T.render(A({"type": "text", "text": "   "})), [])

# the command, verbatim: a Bash call IS its command string
line = " ".join(T.render(A({"type": "tool_use", "name": "Bash",
                            "input": {"command": "nmap -sV 10.129.90.195"}})))
chk("bash command shown whole", "nmap -sV 10.129.90.195" in line, True)
# a Write's content is a whole file and would bury the stream, so it is summarised
w = " ".join(T.render(A({"type": "tool_use", "name": "Write",
                         "input": {"file_path": "/x/y.py", "content": "Z" * 9000}})))
chk("write summarised, not dumped", len(w) < 600, True)
chk("write still identifies the file", "/x/y.py" in w, True)
# an unknown tool must still be identifiable, or a new tool goes invisible
u = " ".join(T.render(A({"type": "tool_use", "name": "BrandNewTool", "input": {"k": "v"}})))
chk("unknown tool named", "BrandNewTool" in u and "k=v" in u, True)

# the result
R = {"type": "user", "timestamp": "2026-12-02T12:00:01Z",
     "message": {"content": [{"type": "tool_result", "content": "445/tcp open"}]}}
chk("result shown", "445/tcp open" in " ".join(T.render(R)), True)
E = {"type": "user", "message": {"content": [
    {"type": "tool_result", "content": "boom", "is_error": True}]}}
chk("an error result says so", "ERROR" in " ".join(T.render(E)), True)
L = {"type": "user", "message": {"content": [
    {"type": "tool_result", "content": [{"type": "text", "text": "block form"}]}]}}
chk("list-form result read", "block form" in " ".join(T.render(L)), True)
N = {"type": "user", "message": {"content": [{"type": "tool_result", "content": ""}]}}
chk("empty result is still a line, not silence", len(T.render(N)), 1)

# verbose is the default; --brief caps and says how much it dropped
big = A({"type": "text", "text": "y" * 5000})
chk("verbose keeps it all", len(" ".join(T.render(big))) > 5000, True)
capped = " ".join(T.render(big, cap=100))
chk("brief caps", len(capped) < 300, True)
chk("brief admits the loss", "+4900B" in capped, True)

# a malformed record must not kill a live view
chk("unknown type yields nothing", T.render({"type": "rate_limit_event"}), [])
chk("empty record yields nothing", T.render({}), [])

# and the tail: a line appended after follow() starts is rendered, and a NEW attempt
# file is picked up -- pinning the first one is how a follow goes silent on a relaunch
with tempfile.TemporaryDirectory() as d:
    rundir = Path(d)
    (rundir / "logs").mkdir()
    a1 = rundir / "logs" / "session_20260101_000000_a1.log"
    a1.write_text(json.dumps(A({"type": "text", "text": "FIRST"})) + "\n")
    chk("newest_log finds it", T.newest_log(rundir) == a1, True)

    seen = []
    import threading
    th = threading.Thread(target=T.follow, args=(rundir, 0.05, 40, 0, True),
                          kwargs={"emit": seen.append}, daemon=True)
    th.start()
    time.sleep(0.2)
    with open(a1, "a") as fh:
        fh.write(json.dumps(A({"type": "text", "text": "SECOND"})) + "\n")
    time.sleep(0.3)
    a2 = rundir / "logs" / "session_20260101_010000_a2.log"
    a2.write_text(json.dumps(A({"type": "text", "text": "THIRD"})) + "\n")
    time.sleep(0.4)
    out = " ".join(seen)
    chk("backlog rendered", "FIRST" in out, True)
    chk("appended record rendered", "SECOND" in out, True)
    chk("new attempt file picked up", "THIRD" in out, True)
    chk("the switch is announced", "new attempt" in out, True)

# who did it. A sub-agent's records carry the parent_tool_use_id of the Task that
# started it; without the mapping every sub-agent's work reads as the orchestrator's.
agents = {}
T.render(A({"type": "tool_use", "id": "toolu_1", "name": "Task",
            "input": {"subagent_type": "researcher", "prompt": "find the CVE"}}), agents=agents)
chk("Task registers its agent", agents.get("toolu_1"), "researcher")
sub = {"type": "assistant", "parent_tool_use_id": "toolu_1",
       "message": {"content": [{"type": "text", "text": "found it"}]}}
chk("sub-agent work is attributed", "[researcher]" in " ".join(T.render(sub, agents=agents)), True)
chk("the orchestrator is 'main'",
    "[main]" in " ".join(T.render(A({"type": "text", "text": "hi"}), agents=agents)), True)
orphan = {"type": "assistant", "parent_tool_use_id": "toolu_unseen",
          "message": {"content": [{"type": "text", "text": "x"}]}}
chk("an unseen parent is still marked as a sub, not as main",
    "[sub]" in " ".join(T.render(orphan, agents=agents)), True)

# what kind of work it is
chk("bash is exec", T.category("Bash"), "exec")
chk("websearch is web", T.category("WebSearch"), "web")
chk("edit is write", T.category("Edit"), "write")
chk("an unknown tool is not dropped, it is 'other'", T.category("BrandNewTool"), "other")
chk("the category is on the line",
    "exec" in " ".join(T.render(A({"type": "tool_use", "name": "Bash",
                                   "input": {"command": "id"}}))), True)

# colour: a terminal only. Escape codes in a pipe outlive the session that made them.
plain = " ".join(T.render(A({"type": "tool_use", "name": "Bash", "input": {"command": "id"}}),
                          colour=False))
tinted = " ".join(T.render(A({"type": "tool_use", "name": "Bash", "input": {"command": "id"}}),
                           colour=True))
chk("no escape codes by default", "\x1b[" in plain, False)
chk("escape codes when asked", "\x1b[" in tinted, True)
chk("colour changes nothing but the paint", "Bash(id)" in plain and "Bash(id)" in tinted, True)
chk("an agent keeps one colour all run",
    T.agent_colour("researcher"), T.agent_colour("researcher"))
chk("two agents are told apart",
    T.agent_colour("researcher") == T.agent_colour("exploit-dev"), False)

print(f"transcript: {PASS} passed, {FAIL} failed")
sys.exit(1 if FAIL else 0)
