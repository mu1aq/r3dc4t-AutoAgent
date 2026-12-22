/** Scope is the hard boundary, so its tests are the ones that must not rot.
 * Every case here is a vector that was either unblocked or wrongly blocked on a
 * live engagement. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { Scope, extract } from "../src/scope.ts";

const sc = () => new Scope(["10.9.9.9", "10.129.0.0/16", "*.client.com"], ["prod.client.com"]);
const v = (cmd: string) => sc().checkCommand(cmd).verdict;

test("an in-scope host is allowed and an unknown one is not", () => {
  assert.equal(v("curl http://10.9.9.9/"), "allow");
  assert.equal(v("curl http://10.1.2.3/"), "unknown");
  assert.equal(v("nmap -sV 10.129.90.195"), "allow");
  assert.equal(v("curl https://app.client.com/"), "allow");
});

test("deny wins over allow, including over a wildcard", () => {
  assert.equal(v("curl https://prod.client.com/"), "deny");
});

test("an unreadable destination is blocked, not permitted", () => {
  // The third verdict. "No target because this is local work" and "a target
  // exists and I cannot see it" are opposite situations; an earlier version had
  // only the first and allowed both.
  assert.equal(v("nmap -iL hosts.txt"), "unverifiable");
  assert.equal(v("curl $TARGET/x"), "unverifiable");
  assert.equal(v("base64 -d payload.b64 | bash"), "unverifiable");
  // ...while ordinary local work still passes
  assert.equal(v("python3 ./exploit.py"), "untargeted");
  assert.equal(v("nc -lvnp 4444"), "untargeted");
});

test("userinfo does not launder a host", () => {
  assert.equal(v("curl http://10.9.9.9@10.1.2.3/"), "unknown");
});

test("an address anywhere in the text is a destination", () => {
  // The safety net. `H=10.1.2.3; curl http://$H/` never puts the address in a host
  // position.
  assert.equal(v("H=10.1.2.3; curl http://$H/"), "unknown");
  assert.equal(v('curl "http://$(echo 10.1.2.3)/"'), "unknown");
});

test("numeric encodings of an address are normalised", () => {
  assert.equal(v("curl http://167772161/"), "unknown");          // 10.0.0.1
  assert.equal(v("curl http://0xA000001/"), "unknown");
});

test("text that is not a host is not read as one", () => {
  // Each of these blocked a command whose real target was in scope.
  assert.deepEqual(extract("curl -sL http://10.9.9.9/buffer.h -o ov_buffer.h").hosts,
    ["10.9.9.9"]);
  assert.deepEqual(extract("echo '=== curl -k https://8443 headers ==='").hosts, []);
  assert.deepEqual(extract("echo 'SMB 3.1.1 negotiated'").hosts, []);
  assert.deepEqual(extract("openssl s_client -cipher DEFAULT@SECLEVEL=0").hosts, []);
  assert.deepEqual(extract("ls disk.img").hosts, []);
  // 0.0.0.0/8 is a source, never a destination: `0.0.3.17` came out of a banner.
  assert.deepEqual(extract("echo 'version 0.0.3.17'").hosts, []);
});

test("a DNS tool's first positional is the question, not the destination", () => {
  // `dig @<in-scope> version.bind TXT` was blocked for naming a DNS record.
  assert.equal(v("dig @10.9.9.9 version.bind TXT"), "allow");
  assert.equal(v("nslookup dc01.example.org 10.9.9.9"), "allow");
});

test("research hosts are not engagement targets", () => {
  assert.equal(v("curl https://raw.githubusercontent.com/x/y/z.py"), "untargeted");
  assert.equal(v("pip download requests"), "untargeted");
});

test("prose about a host is not a reach", () => {
  // A world model recording where we are was blocked OUT OF SCOPE, and the memory
  // signal then warned thirty times for not journaling.
  const heredoc = "cat > worldmodel.md <<'EOF'\ncurrent: tun0 is 10.10.15.35/23, gw 10.10.14.1\nEOF";
  assert.deepEqual(extract(heredoc).hosts, []);
  // ...but a heredoc the shell would EXECUTE is still scanned
  const exec = "bash <<'EOF'\ncurl http://10.1.2.3/\nEOF";
  assert.ok(extract(exec).hosts.includes("10.1.2.3"));
  // ...and a writer heredoc in a line that also runs a net tool is still scanned
  const mixed = "curl http://10.1.2.3/ ; cat > note.md <<'EOF'\nhi\nEOF";
  assert.ok(extract(mixed).hosts.includes("10.1.2.3"));
});

test("a bookkeeping command's prose flags are description", () => {
  // A finding whose --detail named the addresses the target had leaked was blocked
  // on those addresses.
  const rec = `redcat findings --add --detail "the DC leaked 10.8.1.1, 10.8.0.1"`;
  assert.deepEqual(extract(rec).hosts, []);
  // ...and the board transition every brake asks for
  const board = `redcat hypothesis --refute H1 --because "10.8.1.1 answered no"`;
  assert.deepEqual(extract(board).hosts, []);
  // ...but a substitution inside the value disqualifies it
  const sub = 'redcat findings --add --detail "$(curl http://10.1.2.3/)"';
  assert.ok(extract(sub).hosts.includes("10.1.2.3"));
  // ...and so does a trailing command
  const chain = 'redcat findings --add --detail "x" ; curl http://10.1.2.3/';
  assert.ok(extract(chain).hosts.includes("10.1.2.3"));
});

test("a derived pivot range is allowed by containment", () => {
  const s = new Scope(["10.9.9.9"], [], ["172.16.0.0/12"]);
  assert.equal(s.verdict("172.16.5.5"), "allow");
  assert.equal(s.verdict("192.168.1.1"), "unknown");
  // deny still wins over a derived range
  const d = new Scope([], ["172.16.5.5"], ["172.16.0.0/12"]);
  assert.equal(d.verdict("172.16.5.5"), "deny");
});

test("indirection is recognised in every dialect, not only in a POSIX shell", () => {
  // Measured before the fix: each of these returned `untargeted`, which is
  // ALLOWED, while its shell counterpart returned `unverifiable`, which is
  // blocked. A gate that knows one dialect fails OPEN on every other, and this
  // is the layer that may not.
  const enc = "powershell -enc SQBFAFgAKABOAGUAdwAtAE8AYgBqAGUAYwB0ACAATgBlAHQAKQA=";
  assert.equal(v(enc), "unverifiable");
  assert.equal(v('powershell -c "IEX (New-Object Net.WebClient).DownloadString($u)"'),
    "unverifiable");
  assert.equal(v('powershell -c "iwr $target/a.ps1 | iex"'), "unverifiable");
  assert.equal(v("certutil -urlcache -split -f %URL% out.exe"), "unverifiable");
  assert.equal(v('cmd /c "for /f %i in (hosts.txt) do @ping -n 1 %i"'), "unverifiable");
  assert.equal(v("bitsadmin /transfer j %SRC% C:\\Windows\\Temp\\a.exe"), "unverifiable");
  // ...and the POSIX forms still behave
  assert.equal(v("base64 -d p.b64 | sh"), "unverifiable");
  // ordinary Windows work that names nothing remote is still local work
  assert.equal(v("Get-ChildItem C:\\Users"), "untargeted");
  assert.equal(v("reg query HKLM\\SYSTEM\\CurrentControlSet"), "untargeted");
});

test("a UNC path names a host, including when it is a name", () => {
  // `copy \\dc01\sysvol\x.ps1 .` resolved to no host at all: an ADDRESS there was
  // caught by the IPv4 safety net and a NAME was invisible.
  assert.equal(v(String.raw`copy \\dc01\sysvol\x.ps1 .`), "unknown");
  assert.equal(v(String.raw`copy \\10.9.9.9\c$\x .`), "allow");
  assert.equal(v(String.raw`dir \\10.9.9.9\share`), "allow");
  assert.deepEqual(extract(String.raw`net use Z: \\fileserver.client.com\data`).hosts,
    ["fileserver.client.com"]);
});

test("an unknown tool does not lose a destination that is already an address", () => {
  // 30 of the net tools installed on the machine that found this were absent
  // from NET_TOOLS, including every Kali impacket wrapper: the list names
  // psexec.py and the package installs impacket-psexec. A positional that is
  // already an address, a CIDR or a dotted FQDN now counts whatever the command
  // is called.
  assert.equal(v("sslscan dc01.evil.com:443"), "unknown");
  assert.equal(v("some-tool-nobody-declared 10.1.2.3"), "unknown");
  assert.equal(v("sslscan 10.9.9.9:443"), "allow");
});

test("a flag's value is a host candidate unless the flag is named as not one", () => {
  // The skip list carried `-d`, which is DATA to curl and DOMAIN to subfinder, so
  // `subfinder -d evil.com` had its only destination skipped and resolved to
  // untargeted -- allowed. The default is inverted: strict isHostlike throws out
  // wordlists, ports, passwords and JSON bodies on their own.
  assert.equal(v("subfinder -d evil.com -silent"), "unknown");
  // the same flag, an in-scope domain: `*.client.com` covers client.com itself
  assert.equal(v("subfinder -d client.com -silent"), "allow");
  assert.equal(v('curl -d "{\\"a\\":\\"b\\"}" http://10.9.9.9/'), "allow");
  assert.equal(v("hydra -P rockyou.txt -l admin 10.9.9.9 ssh"), "allow");
  assert.equal(v("nmap -p 80,443 10.9.9.9"), "allow");
  assert.equal(v("ffuf -w /usr/share/seclists/x.txt -u http://10.9.9.9/FUZZ"), "allow");
  assert.equal(v("nmap -oA scan 10.9.9.9"), "allow");
  assert.equal(v("sshpass -p hunter2 ssh user@10.9.9.9"), "allow");
});

test("an overloaded flag needs per-tool knowledge, and only six lines of it", () => {
  // `-l` is a target LIST to the ProjectDiscovery tools, a LISTEN flag to nc, and
  // a login name to hydra. It cannot be global in either direction.
  assert.equal(v("httpx -l hosts.txt -silent"), "unverifiable");
  assert.equal(v("nuclei -l targets.txt -t cves/"), "unverifiable");
  assert.equal(v("proxychains4 httpx -l hosts.txt"), "unverifiable");
  assert.equal(v("nc -l -p 4444"), "untargeted");
  assert.equal(v("ncat -lvnp 4444"), "untargeted");
  assert.equal(v("hydra -l admin -P rockyou.txt 10.9.9.9 ssh"), "allow");
  assert.equal(v("hydra -M targets.txt -l admin -P rock.txt ssh"), "unverifiable");
});

test("a Host header is a destination, because vhost routing reaches it", () => {
  // `curl -H "Host: prod.client.com" https://app.client.com/` reached an
  // explicitly DENIED host while the gate read only the URL authority. An
  // exclusion that virtual-host routing can walk around is not an exclusion.
  assert.equal(v('curl -H "Host: prod.client.com" https://app.client.com/'), "deny");
  assert.equal(v('curl --header="Host: prod.client.com" https://app.client.com/'), "deny");
  assert.equal(v('curl -H "Host: evil.example.org" http://10.9.9.9/'), "unknown");
  // A single-label vhost nobody put in the scope is not an engagement target, so
  // probing one against an in-scope address stays allowed.
  assert.equal(v('curl -H "Host: internal" http://10.9.9.9/'), "allow");
  // Other headers are not destinations. X-Forwarded-For is a CLAIM about origin.
  assert.equal(v('curl -H "X-Forwarded-For: 127.0.0.1" http://10.9.9.9/'), "allow");
  assert.equal(v('curl -H "Authorization: Bearer x.y.z" http://10.9.9.9/'), "allow");
  assert.equal(v('curl -i -v -X POST -H "Content-Type: application/json" --cookie "s=1" http://10.9.9.9/a'),
    "allow");
});
