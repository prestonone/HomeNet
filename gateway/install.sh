#!/usr/bin/env bash
# Turns a Linux router into a real HomeNet gateway. Run as root:
#   sudo gateway/install.sh <lan-if> <wan-if> <portal-ip>
#   sudo gateway/install.sh wlan0 eth0 192.168.50.1
set -euo pipefail

LAN="${1:?Usage: install.sh <lan-if> <wan-if> <portal-ip>}"
WAN="${2:?Usage: install.sh <lan-if> <wan-if> <portal-ip>}"
PORTAL_IP="${3:?Usage: install.sh <lan-if> <wan-if> <portal-ip>}"

[ "$(id -u)" -eq 0 ] || { echo "Run this as root (sudo)."; exit 1; }
for tool in nft node npm systemctl; do
  command -v "$tool" >/dev/null || { echo "Missing required tool: $tool"; exit 1; }
done

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE_BIN="$(command -v node)"

(cd "$ROOT/app" && npm ci --omit=dev)

"$ROOT/gateway/rules.sh" "$LAN" "$WAN" 80 > /etc/homenet.nft
nft -c -f /etc/homenet.nft

echo "net.ipv4.ip_forward=1" > /etc/sysctl.d/90-homenet.conf
sysctl -q -p /etc/sysctl.d/90-homenet.conf

ENV_FILE=/etc/homenet.env
if [ -f "$ENV_FILE" ]; then
  EXISTING_SECRET="$(grep '^SESSION_SECRET=' "$ENV_FILE" | cut -d= -f2- || true)"
fi
SECRET="${EXISTING_SECRET:-$(head -c 48 /dev/urandom | od -An -tx1 | tr -d ' \n')}"
umask 077
cat > "$ENV_FILE" <<EOF
NODE_ENV=production
PORT=80
DB_PATH=$ROOT/database/portal.db
SESSION_SECRET=$SECRET
GATEWAY_MODE=nftables
PORTAL_URL=http://$PORTAL_IP/
EOF
umask 022

cat > /etc/systemd/system/homenet.service <<EOF
[Unit]
Description=HomeNet captive portal
After=network-online.target
Wants=network-online.target

[Service]
EnvironmentFile=$ENV_FILE
WorkingDirectory=$ROOT/app
ExecStartPre=/usr/sbin/nft -f /etc/homenet.nft
ExecStart=$NODE_BIN server.js
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now homenet.service
systemctl restart homenet.service

echo "HomeNet is running at http://$PORTAL_IP/"
