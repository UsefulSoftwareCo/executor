#!/usr/bin/env bash
# Builds the loopback-only network namespace the suites run in, on a machine where this script may
# use root (a boat.dev machine through scripts/remote/vm.sh, a CI runner). Workstations without
# root get the same namespace from scripts/no-network.ts through an unprivileged user namespace.
#
#   sudo netns.sh up           make the namespace (again)
#   sudo -E env "PATH=$PATH" netns.sh exec -- COMMAND...
#                              run COMMAND in it as the user who called sudo, with the caller's
#                              environment
#
# Inside: loopback; a default route into loopback, so a packet for any outside address is dropped
# there and its connection waits rather than failing at once (scripts/no-network.ts watches for
# such connections and names the process); port 53 open to an unprivileged listener, and
# resolv.conf naming 127.0.0.1, so a name lookup reaches the watcher; and one veth whose only route
# is Docker's private range, so the suite reaches containers it starts and nothing else. Docker's
# daemon stays outside, so image builds run there; the images they start from must already be on
# the machine (bun run images:pull).
set -euo pipefail

NETNS=${NO_NETWORK_NAMESPACE:-xn}
HOST_IF=${NETNS}0
HOST_ADDR=10.231.0.1
JOB_ADDR=10.231.0.2
DOCKER_RANGE=172.16.0.0/12

up() {
  ip netns del "$NETNS" 2>/dev/null || true
  ip link del "$HOST_IF" 2>/dev/null || true
  ip netns add "$NETNS"
  ip -n "$NETNS" link set lo up
  ip -n "$NETNS" route add default dev lo
  ip -n "$NETNS" -6 route add default dev lo
  ip netns exec "$NETNS" sysctl -q -w net.ipv4.ip_unprivileged_port_start=0
  ip link add "$HOST_IF" type veth peer name eth0 netns "$NETNS"
  ip addr add "$HOST_ADDR/30" dev "$HOST_IF"
  ip link set "$HOST_IF" up
  ip -n "$NETNS" addr add "$JOB_ADDR/30" dev eth0
  ip -n "$NETNS" link set eth0 up
  ip -n "$NETNS" route add "$DOCKER_RANGE" via "$HOST_ADDR"
  mkdir -p "/etc/netns/$NETNS"
  printf 'nameserver 127.0.0.1\n' > "/etc/netns/$NETNS/resolv.conf"
  # The machine's own name resolves inside, as it does outside, so sudo and anything else that
  # looks it up does not ask the watcher's resolver for it.
  { cat /etc/hosts; printf '127.0.1.1 %s\n' "$(hostname)"; } > "/etc/netns/$NETNS/hosts"
  iptables -N XN-JOB 2>/dev/null || iptables -F XN-JOB
  iptables -A XN-JOB -i "$HOST_IF" -d "$DOCKER_RANGE" -o 'br-+' -j ACCEPT
  iptables -A XN-JOB -i "$HOST_IF" -d "$DOCKER_RANGE" -o docker0 -j ACCEPT
  iptables -A XN-JOB -o "$HOST_IF" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
  iptables -A XN-JOB -i "$HOST_IF" -j DROP
  iptables -A XN-JOB -o "$HOST_IF" -j DROP
  # Docker creates DOCKER-USER when its daemon first starts, and keeps one that already exists.
  iptables -N DOCKER-USER 2>/dev/null || true
  iptables -C DOCKER-USER -j XN-JOB 2>/dev/null || iptables -I DOCKER-USER 1 -j XN-JOB
  iptables -C FORWARD -j XN-JOB 2>/dev/null || iptables -I FORWARD 1 -j XN-JOB
  iptables -C INPUT -i "$HOST_IF" -j DROP 2>/dev/null || iptables -I INPUT 1 -i "$HOST_IF" -j DROP
  iptables -t raw -C PREROUTING -i "$HOST_IF" -d "$DOCKER_RANGE" -j ACCEPT 2>/dev/null \
    || iptables -t raw -I PREROUTING 1 -i "$HOST_IF" -d "$DOCKER_RANGE" -j ACCEPT
  iptables -t nat -C POSTROUTING -s "$JOB_ADDR" -d "$DOCKER_RANGE" -j MASQUERADE 2>/dev/null \
    || iptables -t nat -I POSTROUTING 1 -s "$JOB_ADDR" -d "$DOCKER_RANGE" -j MASQUERADE
  sysctl -q -w net.ipv4.ip_forward=1
}

run() {
  [[ ${1:-} == -- ]] && shift
  local uid=${SUDO_UID:?run through sudo, so the command runs as the caller} gid=${SUDO_GID:?}
  exec ip netns exec "$NETNS" setpriv --reuid="$uid" --regid="$gid" --init-groups -- "$@"
}

mode=${1:?usage: netns.sh up | exec -- COMMAND...}
shift
case $mode in
  up) up ;;
  exec) run "$@" ;;
  *) echo "netns.sh: unknown mode $mode" >&2; exit 2 ;;
esac
