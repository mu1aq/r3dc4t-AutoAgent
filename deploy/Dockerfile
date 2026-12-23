# Containment: the gap between "runs on my Kali box" and "a firm can run it".
#
# Four properties, and each one is a thing that goes wrong without it:
#
#   A NON-ROOT WORKER. A run that is root can write anywhere, and the containment
#   check in decide() compares paths rather than enforcing permissions -- belt and
#   braces, because the check is code and the uid is the kernel.
#
#   A READ-ONLY FILESYSTEM. Everything a run writes belongs in the run directory,
#   which is enforced by decide(); this makes it true of processes decide() never
#   sees, which is every tool that writes a temp file its own way.
#
#   NO CAPABILITIES. A red-team toolchain asks for CAP_NET_RAW (a SYN scan) and
#   CAP_NET_BIND_SERVICE (a listener under 1024). Both are granted DELIBERATELY at
#   run time and neither is in the image, so the default posture is the quiet one.
#
#   A PER-TASK NETWORK. Two engagements on one machine must not share a route, and
#   compose gives each its own bridge.
FROM kalilinux/kali-rolling

# The toolchain, which the capability inventory reports on at run start. `nmap`
# without CAP_NET_RAW does a connect scan, which is what an unprivileged container
# should do anyway -- and what a proxy can carry.
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      ca-certificates curl git iproute2 iputils-ping nmap openssh-client \
      python3 python3-pip tmux smbclient ldap-utils dnsutils netcat-openbsd \
      proxychains4 jq ripgrep \
    && rm -rf /var/lib/apt/lists/*

# node, for pi and for this harness
RUN curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/*

# A non-root worker with a fixed uid, so a bind-mounted run directory has
# predictable ownership on the host.
RUN useradd --uid 10001 --create-home --shell /bin/bash operator
WORKDIR /opt/redcat
COPY --chown=operator:operator . /opt/redcat
RUN npm ci --omit=dev 2>/dev/null || npm install --omit=dev

USER operator
# Everything a run writes is under /run/engagement, which compose mounts. The
# image itself is read-only at run time.
ENV REDCAT_ROOT=/opt/redcat \
    TMPDIR=/run/engagement/tmp
ENTRYPOINT ["/opt/redcat/bin/redcat"]
