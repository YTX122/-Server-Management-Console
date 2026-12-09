'use client';

import { useState, type FormEvent } from 'react';
import { AlertCircle, CheckCircle2, Loader2, Server, Unplug, X } from 'lucide-react';
import type { ServerConnectionPublic } from '@/lib/types';

export default function ServerConnectModal({
  server,
  baseDomain,
  onClose,
  onConnectedAndScanned,
}: {
  server: ServerConnectionPublic;
  baseDomain: string;
  onClose: () => void;
  onConnectedAndScanned: (summaryText: string) => void;
}) {
  const [host, setHost] = useState(server.host || baseDomain);
  const [port, setPort] = useState(String(server.port || 22));
  const [username, setUsername] = useState(server.username || 'root');
  const [authType, setAuthType] = useState<'password' | 'privateKey'>(
    server.authType || 'password',
  );
  const [password, setPassword] = useState('');
  const [privateKey, setPrivateKey] = useState('');
  const [remoteSitesDir, setRemoteSitesDir] = useState(
    server.remoteSitesDir || '/etc/nginx/zzg-sites',
  );

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleConnectAndScan(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);

    try {
      // 1. 保存并测试 SSH 连接
      const saveRes = await fetch('/api/server', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          mode: 'ssh',
          host: host.trim(),
          port: Number(port) || 22,
          username: username.trim() || 'root',
          authType,
          password: password || undefined,
          privateKey: privateKey || undefined,
          remoteSitesDir: remoteSitesDir.trim() || '/etc/nginx/zzg-sites',
        }),
      });
      const saveBody = (await saveRes.json().catch(() => ({}))) as { error?: string };
      if (!saveRes.ok) {
        setError(saveBody.error ?? '连接服务器失败');
        setBusy(false);
        return;
      }

      // 2. 自动全量扫描服务器上所有 *.zzg.zhili-edu.com 项目
      const scanRes = await fetch('/api/server/scan', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'server' }),
      });
      const scanBody = (await scanRes.json().catch(() => ({}))) as {
        error?: string;
        totalFound?: number;
        addedCount?: number;
        updatedCount?: number;
      };
      if (!scanRes.ok) {
        setError(scanBody.error ?? '已连接服务器，但自动扫描 Nginx 配置时出错');
        setBusy(false);
        return;
      }

      onConnectedAndScanned(
        `服务器已打通！共扫描发现 ${scanBody.totalFound ?? 0} 个 ${baseDomain} 相关站点（新增 ${scanBody.addedCount ?? 0} 个，更新 ${scanBody.updatedCount ?? 0} 个）。`,
      );
      onClose();
    } catch {
      setError('网络请求异常，请重试');
      setBusy(false);
    }
  }

  async function handleDisconnect() {
    if (busy) return;
    setBusy(true);
    await fetch('/api/server', { method: 'DELETE' }).catch(() => null);
    onConnectedAndScanned('已断开与远程服务器的 SSH 连接');
    onClose();
  }

  return (
    <div
      className="overlay"
      role="dialog"
      aria-modal="true"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form className="modal-card" onSubmit={handleConnectAndScan}>
        <div className="modal-head">
          <div className="surface-title">
            <b>连接公司服务器（打通服务器空间）</b>
            <span>
              通过 SSH 自动读取服务器上的全部 <code className="mono">*.{baseDomain}</code>{' '}
              Nginx 站点、端口与 Docker 容器
            </span>
          </div>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          {server.configured && server.connected && (
            <div className="alert-bar" data-kind="ok">
              <CheckCircle2 size={16} />
              <span>
                当前已连接至服务器 <strong className="mono">{server.host}</strong>（用户{' '}
                <code className="mono">{server.username}</code>）
              </span>
            </div>
          )}

          {error && (
            <div className="alert-bar" data-kind="error">
              <AlertCircle size={16} />
              <span>{error}</span>
            </div>
          )}

          <div className="grid-2">
            <label className="field">
              <span className="field-label">服务器 IP 或域名 *</span>
              <input
                className="input mono"
                type="text"
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="如 zzg.zhili-edu.com 或 192.168.2.149"
                required
                autoFocus
              />
            </label>

            <div className="grid-2">
              <label className="field">
                <span className="field-label">SSH 端口</span>
                <input
                  className="input mono"
                  type="number"
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                  placeholder="22"
                />
              </label>

              <label className="field">
                <span className="field-label">登录用户名 *</span>
                <input
                  className="input mono"
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="root"
                  required
                />
              </label>
            </div>
          </div>

          <div className="field">
            <span className="field-label">认证方式</span>
            <div className="filter-pills" style={{ width: 'fit-content' }}>
              <button
                type="button"
                className={`filter-pill${authType === 'password' ? ' is-active' : ''}`}
                onClick={() => setAuthType('password')}
              >
                密码登录
              </button>
              <button
                type="button"
                className={`filter-pill${authType === 'privateKey' ? ' is-active' : ''}`}
                onClick={() => setAuthType('privateKey')}
              >
                SSH 私钥登录
              </button>
            </div>
          </div>

          {authType === 'password' ? (
            <label className="field">
              <span className="field-label">
                SSH 密码 {server.hasCredential ? '（已保存，不修改可留空）' : '*'}
              </span>
              <input
                className="input"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={
                  server.hasCredential ? '••••••••（留空则沿用已保存密码）' : '输入服务器 SSH 密码'
                }
                required={!server.hasCredential}
              />
            </label>
          ) : (
            <label className="field">
              <span className="field-label">
                SSH 私钥内容 {server.hasCredential ? '（已保存，不修改可留空）' : '*'}
              </span>
              <textarea
                className="textarea mono"
                value={privateKey}
                onChange={(e) => setPrivateKey(e.target.value)}
                placeholder="-----BEGIN OPENSSH PRIVATE KEY----- ..."
                required={!server.hasCredential}
              />
            </label>
          )}

          <label className="field">
            <span className="field-label">新增项目的 Nginx 子配置存放目录</span>
            <input
              className="input mono"
              type="text"
              value={remoteSitesDir}
              onChange={(e) => setRemoteSitesDir(e.target.value)}
              placeholder="/etc/nginx/zzg-sites"
            />
            <span className="field-hint">
              凭证仅加密保存在你本机目录 `.server-connection.json`（已加入 `.gitignore`）。将来直接部署到该服务器上运行时无需填 SSH，会自动切换为本机直连。
            </span>
          </label>
        </div>

        <div className="modal-foot">
          {server.configured && server.mode === 'ssh' ? (
            <button
              type="button"
              className="btn btn-danger btn-sm"
              onClick={() => void handleDisconnect()}
              disabled={busy}
            >
              <Unplug size={14} />
              <span>断开连接</span>
            </button>
          ) : (
            <span />
          )}

          <div style={{ display: 'flex', gap: 8, marginLeft: 'auto' }}>
            <button type="button" className="btn" onClick={onClose} disabled={busy}>
              取消
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? <Loader2 size={15} className="spin" /> : <Server size={15} />}
              <span>{busy ? '正在连接并扫描项目…' : '连接并自动同步全部项目'}</span>
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
