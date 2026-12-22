/** What counts as reaching the network.
 *
 * Its own module because scope and describing both need it and Python broke the
 * cycle with a lazy import inside a function. A static import in two directions
 * is a cycle in ESM too, so the shared fact lives here instead.
 *
 * A command naming one of these is asserted to touch a host. If it does so and no
 * target can be resolved, the result is `unverifiable`, not `untargeted`.
 */
export const NET_TOOLS = new Set([
  "nmap", "masscan", "rustscan", "zmap", "ping", "ping6", "fping", "hping3",
  "traceroute", "curl", "wget", "httpie", "http", "nikto", "whatweb", "wpscan",
  "gobuster", "ffuf", "feroxbuster", "dirb", "dirsearch", "wfuzz", "nuclei",
  "ssh", "scp", "sftp", "sshpass", "rsync", "telnet", "ftp", "lftp", "tftp",
  "nc", "ncat", "netcat", "socat", "websocat", "openssl",
  "smbclient", "smbmap", "rpcclient", "enum4linux", "nxc", "netexec",
  "crackmapexec", "evil-winrm", "psexec.py", "wmiexec.py", "smbexec.py",
  "secretsdump.py", "getuserspns.py", "getnpusers.py", "getst.py", "getadusers.py",
  "ldapsearch", "ldapdomaindump", "bloodhound-python", "kerbrute", "kinit",
  "mysql", "psql", "mariadb", "mssqlclient.py", "sqlcmd", "redis-cli", "mongo",
  "sqlmap", "hydra", "medusa", "patator", "snmpwalk", "snmp-check", "onesixtyone",
  "showmount", "mount", "dig", "nslookup", "host", "dnsenum", "dnsrecon", "fierce",
  "swaks", "sendemail", "xfreerdp", "rdesktop", "impacket-smbclient",
  "chisel", "ligolo-ng", "ligolo-proxy", "ligolo-agent", "proxychains",
  "proxychains4", "proxytunnel", "iodine", "dnscat2",
  // The names a Kali box actually installs. The list above carries `psexec.py`
  // and the package installs `impacket-psexec`, so 30 of the net tools present
  // on the machine that found this were absent from here. A missing name no
  // longer loses a dotted destination -- a positional that is already an address
  // or an FQDN counts whatever the tool is called -- but it still loses a
  // single-label host that only a scope pattern would recognise.
  "impacket-psexec", "impacket-wmiexec", "impacket-smbexec", "impacket-atexec",
  "impacket-dcomexec", "impacket-secretsdump", "impacket-getuserspns",
  "impacket-getnpusers", "impacket-getadusers", "impacket-getst",
  "impacket-mssqlclient", "impacket-rpcdump", "impacket-samrdump",
  "impacket-lookupsid", "impacket-ntlmrelayx", "impacket-ticketer",
  "impacket-goldenpac", "impacket-addcomputer",
  "certipy", "certipy-ad", "pywhisker", "targetedkerberoast", "bloodyad",
  "responder", "mitm6", "penelope", "cewl",
  "enum4linux-ng", "bloodhound-ce-python", "rusthound", "sharphound",
  // ProjectDiscovery, and the web surface in general
  "httpx", "subfinder", "naabu", "katana", "dnsx", "gau", "waybackurls",
  "amass", "wafw00f", "whatweb", "testssl.sh", "sslscan", "sslyze",
  // service-specific probes
  "smtp-user-enum", "odat", "oscanner", "tnscmd10g", "ike-scan", "nbtscan",
  "arp-scan", "netdiscover", "ldapsearch-ad", "adidnsdump", "pth-winexe",
  "winexe", "smbpasswd", "rpcinfo", "nmblookup",
]);
