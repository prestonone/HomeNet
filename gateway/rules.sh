#!/usr/bin/env bash
# Prints the HomeNet firewall ruleset. Usage: rules.sh <lan-if> <wan-if> [portal-port]
set -euo pipefail

LAN="${1:?LAN interface required}"
WAN="${2:?WAN interface required}"
PORT="${3:-80}"

cat <<EOF
table inet homenet
delete table inet homenet

table inet homenet {
  # The portal keeps this set in step with who is signed in.
  set allowed {
    type ipv4_addr
  }

  chain prerouting {
    type nat hook prerouting priority dstnat; policy accept;
    iifname "$LAN" ip saddr @allowed return
    iifname "$LAN" udp dport 53 redirect to :53
    iifname "$LAN" tcp dport 53 redirect to :53
    iifname "$LAN" tcp dport 80 redirect to :$PORT
  }

  chain forward {
    type filter hook forward priority filter; policy accept;
    iifname "$LAN" ip saddr @allowed oifname "$WAN" accept
    oifname "$LAN" iifname "$WAN" ct state established,related accept
    iifname "$LAN" drop
  }

  chain postrouting {
    type nat hook postrouting priority srcnat; policy accept;
    oifname "$WAN" masquerade
  }
}
EOF
