'use client';

import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  AppWindow,
  Cpu,
  Database,
  FolderOpen,
  Globe,
  Inbox,
  Network,
  Server,
  Trash2,
  Users,
  Video,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { ProjectMeta, RouteMode } from '@/lib/types';

const ICON_OPTIONS: Array<{ key: string; label: string; Icon: LucideIcon }> = [
  { key: 'app', label: 'Web 应用', Icon: AppWindow },
  { key: 'video', label: '音视频', Icon: Video },
  { key: 'gateway', label: '主入口 / 网关', Icon: Network },
  { key: 'compute', label: '后端 / API', Icon: Cpu },
  { key: 'database', label: '数据 / 文档', Icon: Database },
  { key: 'users', label: '用户系统', Icon: Users },
  { key: 'queue', label: '中间件', Icon: Inbox },
];

function previewUpstream(raw: string): string {
  const t = raw.trim();
  if (!t) return 'http://127.0.0.1:端口号';
  const portOnly = t.startsWith(':') ? t.slice(1) : t;
  if (/^\d{1,5}$/.test(portOnly)) return `http://127.0.0.1:${portOnly}`;
  if (!/^https?:\/\//i.test(t)) return `http://${t}`;
  return t;
}

export default function ProjectModal({
  baseDomain,
  editing,
  prefill,
  onClose,
  onSaved,
}: {
  baseDomain: string;
  editing: ProjectMeta | null;
  prefill?: Partial<ProjectMeta> | null;
  onClose: () => void;
  onSaved: (msg?: string) => void;
}) {
  const isEdit = Boolean(editing);
  const seed = editing ?? prefill ?? null;

  const initialMode: RouteMode = useMemo(() => {
    if (!seed) return 'proxy';
    if (seed.mode) return seed.mode;
    if (seed.upstream) return 'proxy';
    if (seed.staticRoot) return 'static';
    return 'external';
  }, [seed]);

  const [mode, setMode] = useState<RouteMode>(initialMode);
  const [name, setName] = useState(seed?.name ?? '');
  const [note, setNote] = useState(seed?.note ?? '');
  const [subdomain, setSubdomain] = useState(() => {
    if (seed?.subdomain) return seed.subdomain;
    if (seed?.url) {
      try {
        const h = new URL(seed.url).hostname.toLowerCase();
        const suffix = `.${baseDomain.toLowerCase()}`;
        if (h.endsWith(suffix)) return h.slice(0, -suffix.length);
      } catch {
        /* ignore */
      }
    }
    return '';
  });
  const [upstream, setUpstream] = useState(seed?.upstream ?? '');
  const [staticRoot, setStaticRoot] = useState(seed?.staticRoot ?? '');
  const [url, setUrl] = useState(seed?.url ?? '');
  const [projectDir, setProjectDir] = useState(seed?.projectDir ?? '');
  const [icon, setIcon] = useState(seed?.icon ?? 'app');
  const [websocket, setWebsocket] = useState(seed?.websocket !== false);
  const [spaFallback, setSpaFallback] = useState(Boolean(seed?.spaFallback));
  const [maxBodySize, setMaxBodySize] = useState(seed?.maxBodySize ?? '50m');
  const [enabled, setEnabled] = useState(seed?.enabled !== false);

  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const fullDomainPreview = subdomain.trim()
    ? `https://${subdomain.trim().toLowerCase()}.${baseDomain}`
    : `https://xxx.${baseDomain}`;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);

    const payload: Partial<ProjectMeta> = {
      name: name.trim(),
      note: note.trim() || undefined,
      mode,
      subdomain:
        mode === 'external'
          ? subdomain.trim().toLowerCase() || undefined
          : subdomain.trim().toLowerCase(),
      upstream: mode === 'proxy' ? upstream.trim() : undefined,
      staticRoot: mode === 'static' ? staticRoot.trim() : undefined,
      url:
        mode === 'external'
          ? url.trim() ||
            (subdomain.trim()
              ? `https://${subdomain.trim().toLowerCase()}.${baseDomain}`
              : '')
          : undefined,
      projectDir: projectDir.trim() || undefined,
      icon,
      websocket,
      spaFallback,
      maxBodySize: maxBodySize.trim() || '50m',
      enabled,
      containerName: seed?.containerName,
    };

    try {
      const endpoint = isEdit
        ? `/api/projects/${encodeURIComponent(editing!.id)}`
        : '/api/projects';
      const res = await fetch(endpoint, {
        method: isEdit ? 'PUT' : 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        project?: ProjectMeta;
      };
      if (!res.ok) {
        setError(body.error ?? `保存失败 (${res.status})`);
        setSaving(false);
        return;
      }
      onSaved(
        isEdit
          ? `已保存项目「${body.project?.name ?? name}」（${body.project?.url ?? ''}）`
          : `已添加项目「${body.project?.name ?? name}」（${body.project?.url ?? ''}）`,
      );
      onClose();
    } catch {
      setError('请求异常，请检查本地服务状态');
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!editing || saving) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(editing.id)}`, {
        method: 'DELETE',
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(body.error ?? '删除失败');
        setSaving(false);
        return;
      }
      onSaved(`已删除项目「${editing.name}」`);
      onClose();
    } catch {
      setError('删除请求失败');
      setSaving(false);
    }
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
      <form className="modal-card" onSubmit={handleSubmit}>
        <div className="modal-head">
          <div className="surface-title">
            <b>{isEdit ? `编辑项目 · ${editing?.name}` : '添加新项目 / 绑定子域名'}</b>
            <span>
              统一管理 <code className="mono">*.{baseDomain}</code> 下的项目域名、转发端口与状态
            </span>
          </div>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          {error && (
            <div className="alert-bar" data-kind="error">
              <AlertCircle size={16} />
              <span>{error}</span>
            </div>
          )}

          <div className="field">
            <span className="field-label">项目类型</span>
            <div className="mode-selector">
              <button
                type="button"
                className={`mode-option${mode === 'proxy' ? ' is-active' : ''}`}
                onClick={() => setMode('proxy')}
              >
                <Server size={16} style={{ color: 'var(--primary)' }} />
                <b>端口反向代理（最常用）</b>
                <span>把子域名转发到服务器端口（如 Docker 容器 3000）</span>
              </button>

              <button
                type="button"
                className={`mode-option${mode === 'static' ? ' is-active' : ''}`}
                onClick={() => setMode('static')}
              >
                <FolderOpen size={16} style={{ color: 'var(--primary)' }} />
                <b>静态网页目录</b>
                <span>把子域名指向服务器上的前端打包目录</span>
              </button>

              <button
                type="button"
                className={`mode-option${mode === 'external' ? ' is-active' : ''}`}
                onClick={() => setMode('external')}
              >
                <Globe size={16} style={{ color: 'var(--primary)' }} />
                <b>已有域名监控</b>
                <span>已配好 Nginx 的现成域名，先加入面板查看状态</span>
              </button>
            </div>
          </div>

          <div className="grid-2">
            <label className="field">
              <span className="field-label">项目名称 *</span>
              <input
                className="input"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：视频项目 (ShiPin)"
                required
                autoFocus
              />
            </label>

            <label className="field">
              <span className="field-label">一句话备注（选填）</span>
              <input
                className="input"
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="例如：公司短视频剪辑生产环境"
              />
            </label>
          </div>

          {mode !== 'external' ? (
            <>
              <label className="field">
                <span className="field-label">泛域名子前缀 *（随时可改）</span>
                <div className="domain-input-group">
                  <span className="domain-addon left mono">https://</span>
                  <input
                    type="text"
                    className="mono"
                    value={subdomain}
                    onChange={(e) =>
                      setSubdomain(
                        e.target.value.replace(/[^a-zA-Z0-9-]/g, '').toLowerCase(),
                      )
                    }
                    placeholder="例如 shipin 或 project-a"
                    required
                  />
                  <span className="domain-addon right mono">.{baseDomain}</span>
                </div>
                <span className="field-hint">
                  只需填写前缀，保存后自动生成并绑定 <strong className="mono">{fullDomainPreview}</strong>
                </span>
              </label>

              {mode === 'proxy' ? (
                <div className="grid-2">
                  <label className="field">
                    <span className="field-label">服务器本地端口或目标地址 *</span>
                    <input
                      className="input mono"
                      type="text"
                      value={upstream}
                      onChange={(e) => setUpstream(e.target.value)}
                      placeholder="直接填端口号如 3000，或 http://127.0.0.1:3000"
                      required
                    />
                    <span className="field-hint mono">
                      转发至：{previewUpstream(upstream)}
                    </span>
                  </label>

                  <label className="field">
                    <span className="field-label">文件上传大小上限</span>
                    <input
                      className="input mono"
                      type="text"
                      value={maxBodySize}
                      onChange={(e) => setMaxBodySize(e.target.value)}
                      placeholder="50m"
                    />
                    <span className="field-hint">如上传视频可填 500m 或 2g</span>
                  </label>
                </div>
              ) : (
                <label className="field">
                  <span className="field-label">服务器静态文件目录 *</span>
                  <input
                    className="input mono"
                    type="text"
                    value={staticRoot}
                    onChange={(e) => setStaticRoot(e.target.value)}
                    placeholder="/srv/www/my-frontend"
                    required
                  />
                </label>
              )}

              <div className="checks-wrap">
                <label className="check-item">
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) => setEnabled(e.target.checked)}
                  />
                  <span>启用对外访问（取消勾选则临时展示维护暂停页）</span>
                </label>

                {mode === 'proxy' && (
                  <label className="check-item">
                    <input
                      type="checkbox"
                      checked={websocket}
                      onChange={(e) => setWebsocket(e.target.checked)}
                    />
                    <span>开启 WebSocket 支持</span>
                  </label>
                )}

                {mode === 'static' && (
                  <label className="check-item">
                    <input
                      type="checkbox"
                      checked={spaFallback}
                      onChange={(e) => setSpaFallback(e.target.checked)}
                    />
                    <span>Vue / React 单页路由回退 (/index.html)</span>
                  </label>
                )}
              </div>
            </>
          ) : (
            <div className="grid-2">
              <label className="field">
                <span className="field-label">完整访问网址 (URL) *</span>
                <input
                  className="input mono"
                  type="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder={`https://shipin.${baseDomain}`}
                  required={!subdomain.trim()}
                />
              </label>

              <label className="field">
                <span className="field-label">服务器项目所在目录（选填，便于记录）</span>
                <input
                  className="input mono"
                  type="text"
                  value={projectDir}
                  onChange={(e) => setProjectDir(e.target.value)}
                  placeholder="/srv/shipin"
                />
              </label>
            </div>
          )}

          <div className="field">
            <span className="field-label">显示图标</span>
            <div className="checks-wrap">
              {ICON_OPTIONS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={`btn btn-sm${icon === item.key ? ' btn-soft' : ''}`}
                  onClick={() => setIcon(item.key)}
                >
                  <item.Icon size={14} />
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="modal-foot">
          {isEdit ? (
            <button
              type="button"
              className="btn btn-danger btn-sm"
              onClick={() => void handleDelete()}
              disabled={saving}
            >
              <Trash2 size={14} />
              <span>{confirmDelete ? '确认删除该项目？' : '删除项目'}</span>
            </button>
          ) : (
            <span className="field-hint">保存后立即开始在线状态监控</span>
          )}

          <div style={{ display: 'flex', gap: 8, marginLeft: 'auto' }}>
            <button type="button" className="btn" onClick={onClose} disabled={saving}>
              取消
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? '正在保存…' : isEdit ? '保存修改' : '确认添加项目'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
