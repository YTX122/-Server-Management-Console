'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Box,
  Check,
  Copy,
  Edit3,
  ExternalLink,
  FileCode2,
  RefreshCw,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import type { DockerContainerInfo, ProjectState } from '@/lib/types';

interface DetailPayload {
  nginxFilePath: string | null;
  nginxContent: string | null;
  container: DockerContainerInfo | null;
  containerLogs: string | null;
  serverConnected: boolean;
}

export default function ProjectDetailDrawer({
  project,
  baseDomain,
  onClose,
  onEditFull,
  onUpdated,
}: {
  project: ProjectState;
  baseDomain: string;
  onClose: () => void;
  onEditFull: () => void;
  onUpdated: (msg?: string) => void;
}) {
  const [tab, setTab] = useState<'info' | 'nginx' | 'docker'>('info');
  const [detail, setDetail] = useState<DetailPayload | null>(null);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [restarting, setRestarting] = useState(false);

  const [newSubdomain, setNewSubdomain] = useState(project.subdomain ?? '');
  const [renaming, setRenaming] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(
    null,
  );

  const fetchDetail = useCallback(
    async (withLogs = false) => {
      if (withLogs) setLoadingLogs(true);
      try {
        const res = await fetch(
          `/api/projects/${encodeURIComponent(project.id)}/details${withLogs ? '?logs=1' : ''}`,
          { cache: 'no-store' },
        );
        if (res.ok) {
          const data = (await res.json()) as DetailPayload;
          setDetail(data);
        }
      } finally {
        if (withLogs) setLoadingLogs(false);
      }
    },
    [project.id],
  );

  useEffect(() => {
    setNewSubdomain(project.subdomain ?? '');
    void fetchDetail(false);
  }, [project.id, project.subdomain, fetchDetail]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function handleQuickRenameSubdomain(e: FormEvent) {
    e.preventDefault();
    const clean = newSubdomain.trim().toLowerCase();
    if (!clean || clean === project.subdomain || renaming) return;

    setRenaming(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(project.id)}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          subdomain: clean,
          url: `https://${clean}.${baseDomain}`,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        nginx?: { reloadMessage?: string };
      };
      if (!res.ok) {
        setNotice({ kind: 'error', text: body.error ?? '修改子域名失败' });
        setRenaming(false);
        return;
      }
      setNotice({
        kind: 'ok',
        text: `子域名已更新为 https://${clean}.${baseDomain}（${body.nginx?.reloadMessage ?? '配置已同步'}）`,
      });
      await fetchDetail(false);
      onUpdated(`已将「${project.name}」的域名更新为 https://${clean}.${baseDomain}`);
    } catch {
      setNotice({ kind: 'error', text: '请求异常，修改失败' });
    } finally {
      setRenaming(false);
    }
  }

  async function handleRestartContainer() {
    const containerName = detail?.container?.name || project.container?.name;
    if (!containerName || restarting) return;
    setRestarting(true);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/projects/${encodeURIComponent(project.id)}/details`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'restart-container', containerName }),
        },
      );
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
      };
      if (!res.ok) {
        setNotice({ kind: 'error', text: body.error ?? '重启容器失败' });
      } else {
        setNotice({ kind: 'ok', text: body.message ?? '容器已重启' });
        await fetchDetail(true);
        onUpdated();
      }
    } finally {
      setRestarting(false);
    }
  }

  async function handleDelete() {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    const res = await fetch(`/api/projects/${encodeURIComponent(project.id)}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      onUpdated(`已移除项目「${project.name}」`);
      onClose();
    } else {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      setNotice({ kind: 'error', text: body.error ?? '删除失败' });
    }
  }

  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      /* ignore */
    }
  }

  const activeContainer = detail?.container ?? project.container ?? null;

  return (
    <div
      className="drawer-overlay"
      role="dialog"
      aria-modal="true"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside className="drawer-panel">
        <div className="drawer-head">
          <div className="surface-title" style={{ minWidth: 0 }}>
            <b>{project.name}</b>
            <span className="mono">{project.url}</span>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <a
              href={project.url}
              target="_blank"
              rel="noreferrer"
              className="btn btn-sm"
            >
              <ExternalLink size={13} />
              <span>打开网站</span>
            </a>
            <button type="button" className="btn btn-ghost btn-icon" onClick={onClose}>
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="drawer-tabs">
          <button
            type="button"
            className={`nav-tab${tab === 'info' ? ' is-active' : ''}`}
            onClick={() => setTab('info')}
          >
            项目概览与改域名
          </button>
          <button
            type="button"
            className={`nav-tab${tab === 'nginx' ? ' is-active' : ''}`}
            onClick={() => setTab('nginx')}
          >
            <FileCode2 size={14} />
            Nginx 配置
          </button>
          <button
            type="button"
            className={`nav-tab${tab === 'docker' ? ' is-active' : ''}`}
            onClick={() => {
              setTab('docker');
              if (activeContainer && !detail?.containerLogs) {
                void fetchDetail(true);
              }
            }}
          >
            <Box size={14} />
            关联容器与日志
          </button>
        </div>

        <div className="drawer-body">
          {notice && (
            <div className="alert-bar" data-kind={notice.kind}>
              <AlertCircle size={15} />
              <span>{notice.text}</span>
            </div>
          )}

          {tab === 'info' && (
            <>
              {/* 快捷修改泛域名子前缀 */}
              {!project.hub && (
                <form className="detail-section" onSubmit={handleQuickRenameSubdomain}>
                  <div className="detail-section-title">
                    <span>快捷修改泛域名子前缀</span>
                  </div>
                  <div className="domain-input-group">
                    <span className="domain-addon left mono">https://</span>
                    <input
                      type="text"
                      className="mono"
                      value={newSubdomain}
                      onChange={(e) =>
                        setNewSubdomain(
                          e.target.value.replace(/[^a-zA-Z0-9-]/g, '').toLowerCase(),
                        )
                      }
                      placeholder="输入新的子域名前缀"
                    />
                    <span className="domain-addon right mono">.{baseDomain}</span>
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                    }}
                  >
                    <span className="field-hint">
                      保存后将自动同步服务器 Nginx 配置并热重载生效
                    </span>
                    <button
                      type="submit"
                      className="btn btn-primary btn-sm"
                      disabled={
                        renaming ||
                        !newSubdomain.trim() ||
                        newSubdomain.trim().toLowerCase() === project.subdomain
                      }
                    >
                      {renaming ? '正在更新…' : '保存新域名'}
                    </button>
                  </div>
                </form>
              )}

              {/* 实时在线检测状态 */}
              <div className="detail-section">
                <div className="detail-section-title">
                  <span>实时在线状态诊断</span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onUpdated()}
                  >
                    <RefreshCw size={12} />
                    <span>重新检测</span>
                  </button>
                </div>
                <div className="kv-list">
                  <span className="kv-key">运行状态</span>
                  <span className="kv-val">
                    {project.health === 'ok'
                      ? '正常运行'
                      : project.health === 'idle'
                        ? project.enabled === false
                          ? '已手动停用'
                          : '在线（需登录鉴权）'
                        : '访问异常'}
                  </span>

                  <span className="kv-key">HTTP 状态码</span>
                  <span className="kv-val mono">{project.code ?? '无响应'}</span>

                  <span className="kv-key">首字节响应耗时</span>
                  <span className="kv-val mono">
                    {project.latency !== null ? `${project.latency} ms` : '—'}
                  </span>

                  {project.pageTitle && (
                    <>
                      <span className="kv-key">识别网页标题</span>
                      <span className="kv-val">{project.pageTitle}</span>
                    </>
                  )}

                  <span className="kv-key">HTTPS 证书</span>
                  <span className="kv-val">
                    {project.certDays !== null
                      ? `剩余 ${project.certDays} 天${project.certIssuer ? `（${project.certIssuer}）` : ''}`
                      : '未检测到有效 HTTPS 证书'}
                  </span>

                  {project.error && (
                    <>
                      <span className="kv-key">状态提示</span>
                      <span className="kv-val" style={{ color: 'var(--danger)' }}>
                        {project.error}
                      </span>
                    </>
                  )}
                </div>
              </div>

              {/* 服务器路由与目录详情 */}
              <div className="detail-section">
                <div className="detail-section-title">
                  <span>服务器转发与部署信息</span>
                  <button type="button" className="btn btn-sm" onClick={onEditFull}>
                    <Edit3 size={12} />
                    <span>编辑全部属性</span>
                  </button>
                </div>
                <div className="kv-list">
                  <span className="kv-key">接入模式</span>
                  <span className="kv-val">
                    {project.mode === 'proxy'
                      ? 'Nginx 端口反向代理'
                      : project.mode === 'static'
                        ? 'Nginx 静态文件目录'
                        : '外部地址在线监控'}
                  </span>

                  {project.mode === 'proxy' && (
                    <>
                      <span className="kv-key">服务器转发目标</span>
                      <span className="kv-val mono">{project.upstream ?? '—'}</span>
                    </>
                  )}

                  {project.mode === 'static' && (
                    <>
                      <span className="kv-key">静态文件目录</span>
                      <span className="kv-val mono">{project.staticRoot ?? '—'}</span>
                    </>
                  )}

                  {project.projectDir && (
                    <>
                      <span className="kv-key">服务器项目目录</span>
                      <span className="kv-val mono">{project.projectDir}</span>
                    </>
                  )}

                  <span className="kv-key">Nginx 配置文件</span>
                  <span className="kv-val mono">
                    {detail?.nginxFilePath ?? project.serverConfigFile ?? '—'}
                  </span>

                  <span className="kv-key">项目来源</span>
                  <span className="kv-val">
                    {project.source === 'server-nginx'
                      ? '从公司服务器自动扫描导入'
                      : project.source === 'ct-log'
                        ? '从公网证书记录自动发现'
                        : '控制台创建'}
                  </span>

                  {project.note && (
                    <>
                      <span className="kv-key">项目备注</span>
                      <span className="kv-val">{project.note}</span>
                    </>
                  )}
                </div>
              </div>
            </>
          )}

          {tab === 'nginx' && (
            <div className="detail-section">
              <div className="detail-section-title">
                <span className="mono">
                  {detail?.nginxFilePath ?? '未生成独立 Nginx 配置'}
                </span>
                {detail?.nginxContent && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void copyText(detail.nginxContent!)}
                  >
                    {copied ? <Check size={12} /> : <Copy size={12} />}
                    <span>{copied ? '已复制' : '复制配置'}</span>
                  </button>
                )}
              </div>
              {detail?.nginxContent ? (
                <pre className="code-viewer mono">{detail.nginxContent}</pre>
              ) : (
                <div className="empty-box" style={{ padding: '28px 12px' }}>
                  <b>当前项目为「仅在线监控」模式</b>
                  <span>
                    点击下方「编辑配置」为其填写服务器转发端口或静态目录后，即可自动生成并同步 Nginx 子域名配置。
                  </span>
                </div>
              )}
            </div>
          )}

          {tab === 'docker' && (
            <>
              {activeContainer ? (
                <>
                  <div className="detail-section">
                    <div className="detail-section-title">
                      <span>已关联 Docker 容器</span>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => void handleRestartContainer()}
                        disabled={restarting}
                      >
                        <RotateCcw size={12} />
                        <span>{restarting ? '正在重启…' : '重启容器'}</span>
                      </button>
                    </div>
                    <div className="kv-list">
                      <span className="kv-key">容器名称</span>
                      <span className="kv-val mono">{activeContainer.name}</span>

                      <span className="kv-key">镜像</span>
                      <span className="kv-val mono">{activeContainer.image}</span>

                      <span className="kv-key">运行状态</span>
                      <span className="kv-val">{activeContainer.status}</span>

                      <span className="kv-key">端口映射</span>
                      <span className="kv-val mono">{activeContainer.ports || '—'}</span>

                      {activeContainer.workingDir && (
                        <>
                          <span className="kv-key">Compose 目录</span>
                          <span className="kv-val mono">{activeContainer.workingDir}</span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="detail-section">
                    <div className="detail-section-title">
                      <span>最近运行日志 (最新 120 行)</span>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => void fetchDetail(true)}
                        disabled={loadingLogs}
                      >
                        <RefreshCw size={12} />
                        <span>{loadingLogs ? '拉取中…' : '刷新日志'}</span>
                      </button>
                    </div>
                    <pre className="code-viewer mono">
                      {loadingLogs
                        ? '正在从服务器拉取容器实时日志…'
                        : (detail?.containerLogs ?? '点击右上角「刷新日志」加载')}
                    </pre>
                  </div>
                </>
              ) : (
                <div className="empty-box">
                  <b>暂未关联到服务器上的 Docker 容器</b>
                  <span>
                    {detail?.serverConnected
                      ? '该项目可能是宿主机直接运行的进程、静态目录，或尚未设置对应的本地转发端口。'
                      : '先点击顶部「连接公司服务器」打通 SSH 后，系统会根据项目转发端口自动匹配对应的 Docker 容器与运行日志。'}
                  </span>
                </div>
              )}
            </>
          )}
        </div>

        <div className="drawer-foot">
          <button
            type="button"
            className="btn btn-danger btn-sm"
            onClick={() => void handleDelete()}
          >
            <Trash2 size={13} />
            <span>{confirmDelete ? '确认从控制台移除？' : '移除项目'}</span>
          </button>

          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn btn-sm" onClick={onEditFull}>
              <Edit3 size={13} />
              <span>编辑配置</span>
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={onClose}>
              完成
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
}
