#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# ORBITAL STATION · 宿主机 Caddy 自动热重载监听安装脚本
# 原理：通过 systemd.path 监听 /etc/caddy/zzg-sites/.orbital-sync-stamp
#       网页端每次新增/修改子域名后，宿主机自动执行 caddy validate && systemctl reload caddy
# ==============================================================================

SITES_DIR="${1:-/etc/caddy/zzg-sites}"

if [[ "${EUID}" -ne 0 ]]; then
  echo "请使用 root 或 sudo 运行此脚本：sudo bash deploy/install-caddy-watcher.sh"
  exit 1
fi

mkdir -p "${SITES_DIR}"
chown -R 1001:1001 "${SITES_DIR}"
chmod 755 "${SITES_DIR}"
touch "${SITES_DIR}/.orbital-sync-stamp"
chown 1001:1001 "${SITES_DIR}/.orbital-sync-stamp"

cat >/etc/systemd/system/orbital-caddy-reload.service <<'EOF'
[Unit]
Description=Validate and reload Caddy after Orbital Station route sync
After=network.target caddy.service

[Service]
Type=oneshot
ExecStart=/bin/sh -c '/usr/bin/caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile && /bin/systemctl reload caddy'
EOF

cat >/etc/systemd/system/orbital-caddy-reload.path <<EOF
[Unit]
Description=Watch Orbital Station Caddy sync stamp

[Path]
PathChanged=${SITES_DIR}/.orbital-sync-stamp
Unit=orbital-caddy-reload.service

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now orbital-caddy-reload.path
