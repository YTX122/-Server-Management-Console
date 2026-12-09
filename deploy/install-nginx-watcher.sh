#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# ORBITAL STATION · 宿主机 Nginx 自动热重载监听安装脚本（方案 A）
# 原理：通过 systemd.path 监听 /etc/nginx/zzg-sites/.orbital-sync-stamp
#       网页端每次保存/修改子域名后，宿主机自动执行 nginx -t && systemctl reload nginx
# ==============================================================================

SITES_DIR="${1:-/etc/nginx/zzg-sites}"

if [[ "${EUID}" -ne 0 ]]; then
  echo "请使用 root 或 sudo 运行此脚本：sudo bash deploy/install-nginx-watcher.sh"
  exit 1
fi

echo "[1/4] 创建并授权 Nginx 子站点目录: ${SITES_DIR}"
mkdir -p "${SITES_DIR}"
# 允许容器内 nextjs 用户 (UID 1001) 读写该目录
chown -R 1001:1001 "${SITES_DIR}"
chmod 755 "${SITES_DIR}"
touch "${SITES_DIR}/.orbital-sync-stamp"
chown 1001:1001 "${SITES_DIR}/.orbital-sync-stamp"

echo "[2/4] 写入 systemd 服务单元 /etc/systemd/system/orbital-nginx-reload.service"
cat >/etc/systemd/system/orbital-nginx-reload.service <<'EOF'
[Unit]
Description=Validate and reload Nginx after Orbital Station route sync
After=network.target nginx.service

[Service]
Type=oneshot
ExecStart=/bin/sh -c '/usr/sbin/nginx -t && /bin/systemctl reload nginx'
EOF

echo "[3/4] 写入 systemd 路径监听单元 /etc/systemd/system/orbital-nginx-reload.path"
cat >/etc/systemd/system/orbital-nginx-reload.path <<EOF
[Unit]
Description=Watch Orbital Station Nginx sync stamp

[Path]
PathChanged=${SITES_DIR}/.orbital-sync-stamp
Unit=orbital-nginx-reload.service

[Install]
WantedBy=multi-user.target
EOF

echo "[4/4] 启动并设为开机自启"
systemctl daemon-reload
systemctl enable --now orbital-nginx-reload.path

echo "安装完成！当前监听状态："
systemctl status orbital-nginx-reload.path --no-pager -l || true
