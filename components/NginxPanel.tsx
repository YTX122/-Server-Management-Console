'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  FileCode2,
  Plus,
  RefreshCw,
  Server,
} from 'lucide-react';
import type { GeneratedNginxFile, NginxSyncSummary } from '@/lib/types';

interface NginxApiPayload {
  summary: NginxSyncSummary;
  files: GeneratedNginxFile[];
  bootstrapConf: string;
}

export default function NginxPanel({
  onNewProject,
  onSynced,
}: {
  onNewProject: () => void;
  onSynced: () => void;
}) {
  const [data, setData] = useState<NginxApiPayload | null>(null);
  const [selectedKey, setSelectedKey] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(
    null,
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/nginx', { cache: 'no-store' });
      const body = (await res.json()) as NginxApiPayload & { error?: string };
      if (!res.ok) throw new Error(body.error ?? '读取失败');
      setData(body);
      setSelectedKey((prev) => {
        if (prev === '__bootstrap__') return prev;
        if (prev && body.files.some((f) => f.filename === prev)) return prev;
        const firstProject = body.files.find((f) => f.projectId !== null);
        return firstProject?.filename ?? body.files[0]?.filename ?? '__bootstrap__';
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : '加载 Nginx 配置失败',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleSyncNow() {
    if (syncing) return;
    setSyncing(true);
    setNotice(null);
    try {
      const res = await fetch('/api/nginx', { method: 'POST' });
      const body = (await res.json()) as {
        error?: string;
        reloadMessage?: string | null;
      };
      if (!res.ok) throw new Error(body.error ?? '同步失败');
      setNotice({
        kind: 'ok',
        text: body.reloadMessage ?? '已重新生成并同步所有托管 Nginx 子配置',
      });
      await load();
      onSynced();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : '同步 Nginx 配置失败',
      });
    } finally {
      setSyncing(false);
    }
  }

  const activeFile =
    selectedKey === '__bootstrap__'
      ? null
      : data?.files.find((f) => f.filename === selectedKey) ?? null;

  const currentCode =
    selectedKey === '__bootstrap__'
      ? (data?.bootstrapConf ?? '')
      : (activeFile?.content ?? '');

  async function handleCopy() {
    if (!currentCode) return;
    try {
      await navigator.clipboard.writeText(currentCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      /* ignore */
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {notice && (
        <div className="alert-bar" data-kind={notice.kind}>
          <AlertCircle size={16} />
          <span>{notice.text}</span>
        </div>
      )}

      <section className="surface-card">
        <div className="surface-head">
          <div className="surface-title">
            <b>Nginx 子域名配置文件预览与同步</b>
            <span>
              目录路径：<code className="mono">{data?.summary.sitesDir ?? '—'}</code> · 当前由控制台生成{' '}
              <strong>{data?.summary.managedCount ?? 0}</strong> 个子域名配置
            </span>
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="btn"
              onClick={() => void handleSyncNow()}
              disabled={syncing}
            >
              <RefreshCw size={14} />
              <span>{syncing ? '正在同步到服务器…' : '立即同步并重载 Nginx'}</span>
            </button>
            <button type="button" className="btn btn-primary" onClick={onNewProject}>
              <Plus size={15} />
              <span>新增子域名项目</span>
            </button>
          </div>
        </div>

        <div className="split-explorer">
          <div className="split-list">
            <div className="split-group-label">平台生成的子站点配置</div>
            {loading && !data ? (
              <div className="empty-box">正在加载…</div>
            ) : (
              data?.files.map((f) => (
                <button
                  key={f.filename}
                  type="button"
                  className={`file-btn${selectedKey === f.filename ? ' is-active' : ''}`}
                  onClick={() => setSelectedKey(f.filename)}
                >
                  <FileCode2 size={16} style={{ color: 'var(--primary)', flex: 'none' }} />
                  <div className="file-btn-info">
                    <b className="mono">{f.filename}</b>
                    <span>
                      {f.projectName} ({f.target})
                    </span>
                  </div>
                </button>
              ))
            )}

            <div className="split-group-label" style={{ marginTop: 10 }}>
              服务器主域名接入模板
            </div>
            <button
              type="button"
              className={`file-btn${selectedKey === '__bootstrap__' ? ' is-active' : ''}`}
              onClick={() => setSelectedKey('__bootstrap__')}
            >
              <Server size={16} style={{ color: 'var(--primary)', flex: 'none' }} />
              <div className="file-btn-info">
                <b className="mono">zzg-orbital-station.conf</b>
                <span>主控台域名反代 + include 入口</span>
              </div>
            </button>
          </div>

          <div className="split-detail">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
              }}
            >
              <div>
                <b className="mono">
                  {selectedKey === '__bootstrap__'
                    ? '/etc/nginx/conf.d/zzg-orbital-station.conf'
                    : (activeFile?.filename ?? '—')}
                </b>
                {activeFile && (
                  <span style={{ color: 'var(--text-3)', fontSize: 12.5, marginLeft: 8 }}>
                    {activeFile.domain} → {activeFile.target}
                  </span>
                )}
              </div>

              <button type="button" className="btn btn-sm" onClick={() => void handleCopy()}>
                {copied ? <Check size={13} /> : <Copy size={13} />}
                <span>{copied ? '已复制' : '复制配置代码'}</span>
              </button>
            </div>

            <pre className="code-viewer mono" style={{ maxHeight: 520, flex: 1 }}>
              {currentCode || '# 暂无配置内容'}
            </pre>
          </div>
        </div>
      </section>
    </div>
  );
}
