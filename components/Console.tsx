'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Activity,
  AlertCircle,
  Box,
  CheckCircle2,
  Edit3,
  ExternalLink,
  Eye,
  FileCode2,
  Globe,
  LayoutGrid,
  List,
  LogOut,
  Moon,
  Plus,
  RefreshCw,
  Search,
  Server,
  Settings,
  Sparkles,
  Sun,
} from 'lucide-react';
import type {
  Health,
  ProjectMeta,
  ProjectState,
  StatusPayload,
  UnboundContainerPort,
} from '@/lib/types';
import CapsuleCard from './CapsuleCard';
import DomainTopology from './DomainTopology';
import ProjectModal from './ProjectModal';
import ProjectDetailDrawer from './ProjectDetailDrawer';
import ServerConnectModal from './ServerConnectModal';
import NginxPanel from './NginxPanel';
import SettingsPanel from './SettingsPanel';

const POLL_MS = 20_000;
const HISTORY_LEN = 18;

type TabView = 'projects' | 'nginx' | 'settings';
type Filter = 'all' | Health;
type LayoutMode = 'grid' | 'table';

function formatUptime(seconds: number | null | undefined): string {
  if (!seconds) return '—';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  if (d > 0) return `已运行 ${d}天 ${h}小时`;
  const m = Math.floor((seconds % 3600) / 60);
  return `已运行 ${h}小时 ${m}分`;
}

/** 圆环动态负载仪表盘 */
function GaugeRing({
  id,
  label,
  sublabel,
  value,
}: {
  id: string;
  label: string;
  sublabel?: string | null;
  value: number | null;
}) {
  const size = 72;
  const strokeW = 6.5;
  const r = (size - strokeW) / 2;
  const c = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(100, value ?? 0));
  const dash = (pct / 100) * c;

  const isDanger = (value ?? 0) >= 85;
  const isWarn = !isDanger && (value ?? 0) >= 68;
  const gradId = `gauge-${id}`;

  const [c1, c2] = isDanger
    ? ['#fb7185', '#e11d48']
    : isWarn
      ? ['#fbbf24', '#d97706']
      : ['#38bdf8', '#6366f1'];

  return (
    <div className="gauge-item">
      <div className="gauge-ring-wrap">
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
          <defs>
            <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor={c1} />
              <stop offset="100%" stopColor={c2} />
            </linearGradient>
          </defs>
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke="var(--track-bg)"
            strokeWidth={strokeW}
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={`url(#${gradId})`}
            strokeWidth={strokeW}
            strokeLinecap="round"
            strokeDasharray={`${dash} ${c}`}
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
            style={{
              transition: 'stroke-dasharray 0.7s cubic-bezier(0.22, 1, 0.36, 1)',
            }}
          />
        </svg>
        <span className="gauge-center-val mono">
          {value === null ? '—' : `${value}%`}
        </span>
      </div>
      <span className="gauge-label">{label}</span>
      {sublabel && (
        <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-3)' }}>
          {sublabel}
        </span>
      )}
    </div>
  );
}

function buildInitialHistory(payload: StatusPayload | null): Record<string, number[]> {
  if (!payload) return {};
  const map: Record<string, number[]> = {};
  for (const p of payload.projects) {
    if (p.latency !== null) {
      // 首屏生成几组微幅波动基准点，让波形一打开就有生命力，后续由真实探活样本滚动覆盖
      const base = p.latency;
      map[p.id] = [
        Math.max(5, Math.round(base * 1.08)),
        Math.max(5, Math.round(base * 0.94)),
        Math.max(5, Math.round(base * 1.03)),
        Math.max(5, Math.round(base * 0.97)),
        base,
      ];
    }
  }
  return map;
}

export default function Console({ initial }: { initial: StatusPayload | null }) {
  const router = useRouter();
  const [data, setData] = useState<StatusPayload | null>(initial);
  const [history, setHistory] = useState<Record<string, number[]>>(() =>
    buildInitialHistory(initial),
  );
  const [tab, setTab] = useState<TabView>('projects');
  const [layout, setLayout] = useState<LayoutMode>('grid');
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [theme, setTheme] = useState<'light' | 'dark'>('light');

  const [refreshing, setRefreshing] = useState(false);
  const [scanningServer, setScanningServer] = useState(false);
  const [scanningCt, setScanningCt] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<ProjectMeta | null>(null);
  const [prefillProject, setPrefillProject] = useState<Partial<ProjectMeta> | null>(
    null,
  );
  const [detailId, setDetailId] = useState<string | null>(null);
  const [serverModalOpen, setServerModalOpen] = useState(false);

  const [banner, setBanner] = useState<{
    kind: 'ok' | 'error' | 'warn';
    text: string;
  } | null>(null);

  useEffect(() => {
    const saved = window.localStorage.getItem('station-theme');
    if (saved === 'dark' || saved === 'light') {
      setTheme(saved);
      document.documentElement.setAttribute('data-theme', saved);
    }
  }, []);

  function toggleTheme() {
    const next = theme === 'light' ? 'dark' : 'light';
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
    window.localStorage.setItem('station-theme', next);
  }

  const load = useCallback(async (force = false) => {
    if (force) setRefreshing(true);
    try {
      const res = await fetch(`/api/status${force ? '?refresh=1' : ''}`, {
        cache: 'no-store',
      });
      if (res.status === 401) {
        window.location.href = '/login';
        return;
      }
      const body = (await res.json()) as StatusPayload & { error?: string };
      if (!res.ok) {
        throw new Error(body.error ?? `状态接口异常 (${res.status})`);
      }
      setData(body);

      setHistory((prev) => {
        const next = { ...prev };
        for (const p of body.projects) {
          if (p.latency === null) continue;
          const existing = next[p.id];
          if (!existing || existing.length === 0) {
            const b = p.latency;
            next[p.id] = [
              Math.max(5, Math.round(b * 1.06)),
              Math.max(5, Math.round(b * 0.95)),
              Math.max(5, Math.round(b * 1.02)),
              b,
            ];
          } else {
            next[p.id] = [...existing, p.latency].slice(-HISTORY_LEN);
          }
        }
        return next;
      });
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : '读取项目状态失败',
      });
    } finally {
      if (force) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
    const id = window.setInterval(() => void load(false), POLL_MS);
    return () => window.clearInterval(id);
  }, [load]);

  async function handleScanServer() {
    if (!data?.server.configured) {
      setServerModalOpen(true);
      return;
    }
    if (scanningServer) return;
    setScanningServer(true);
    setBanner(null);
    try {
      const res = await fetch('/api/server/scan', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'server' }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        totalFound?: number;
        addedCount?: number;
        updatedCount?: number;
      };
      if (!res.ok) {
        setBanner({ kind: 'error', text: body.error ?? '扫描服务器失败' });
      } else {
        setBanner({
          kind: 'ok',
          text: `扫描完成！在服务器上发现 ${body.totalFound ?? 0} 个 ${baseDomain} 站点（新增 ${body.addedCount ?? 0} 个，更新 ${body.updatedCount ?? 0} 个）。`,
        });
        await load(true);
      }
    } finally {
      setScanningServer(false);
    }
  }

  async function handleScanCtLogs() {
    if (scanningCt) return;
    setScanningCt(true);
    setBanner(null);
    try {
      const res = await fetch('/api/server/scan', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'ct' }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        totalFound?: number;
        addedCount?: number;
      };
      if (!res.ok) {
        setBanner({
          kind: 'warn',
          text:
            body.error ??
            '公网证书记录暂未查到独立子域名（泛域名证书不会在公网暴露具体子域名，建议点击「连接公司服务器」通过 SSH 直接扫描服务器 Nginx！）',
        });
      } else {
        setBanner({
          kind: 'ok',
          text:
            (body.addedCount ?? 0) > 0
              ? `从公网证书记录发现 ${body.totalFound ?? 0} 个子域名，已自动导入 ${body.addedCount} 个新项目！`
              : `公网证书记录查到 ${body.totalFound ?? 0} 个独立子域名（若使用的是 *.${baseDomain} 泛域名证书，建议点击「连接公司服务器」直接扫描 Nginx 配置）。`,
        });
        await load(true);
      }
    } finally {
      setScanningCt(false);
    }
  }

  function openNewProject() {
    setEditingProject(null);
    setPrefillProject(null);
    setModalOpen(true);
  }

  function openBindUnboundPort(item: UnboundContainerPort) {
    const cleanName = item.containerName
      .replace(/[-_](web|app|server|1)+$/gi, '')
      .toLowerCase();
    setEditingProject(null);
    setPrefillProject({
      name: `${item.containerName} 服务`,
      mode: 'proxy',
      subdomain: cleanName.replace(/[^a-z0-9-]/g, '-'),
      upstream: `http://127.0.0.1:${item.hostPort}`,
      containerName: item.containerName,
      projectDir: item.workingDir,
    });
    setModalOpen(true);
  }

  function openEditProject(project: ProjectMeta) {
    setPrefillProject(null);
    setEditingProject(project);
    setModalOpen(true);
  }

  async function handleToggleEnable(project: ProjectMeta) {
    if (togglingId) return;
    setTogglingId(project.id);
    try {
      const nextEnabled = project.enabled === false;
      const res = await fetch(`/api/projects/${encodeURIComponent(project.id)}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setBanner({ kind: 'error', text: body.error ?? '切换状态失败' });
      } else {
        setBanner({
          kind: 'ok',
          text: `项目「${project.name}」已${nextEnabled ? '恢复对外访问' : '暂停对外访问'}`,
        });
        await load(true);
      }
    } finally {
      setTogglingId(null);
    }
  }

  async function handleLogout() {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => null);
    router.replace('/login');
    router.refresh();
  }

  const projects = data?.projects ?? [];
  const baseDomain = data?.station.baseDomain ?? 'zzg.zhili-edu.com';
  const serverInfo = data?.server;

  const counts = useMemo(
    () => ({
      all: projects.length,
      ok: projects.filter((p) => p.health === 'ok').length,
      idle: projects.filter((p) => p.health === 'idle').length,
      fault: projects.filter((p) => p.health === 'fault').length,
    }),
    [projects],
  );

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return projects.filter((p) => {
      if (filter !== 'all' && p.health !== filter) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.url.toLowerCase().includes(q) ||
        (p.subdomain ?? '').toLowerCase().includes(q) ||
        (p.upstream ?? '').toLowerCase().includes(q) ||
        (p.staticRoot ?? '').toLowerCase().includes(q) ||
        (p.note ?? '').toLowerCase().includes(q) ||
        (p.pageTitle ?? '').toLowerCase().includes(q) ||
        (p.container?.name ?? '').toLowerCase().includes(q)
      );
    });
  }, [projects, filter, query]);

  const activeDetailProject: ProjectState | null = useMemo(
    () => projects.find((p) => p.id === detailId) ?? null,
    [projects, detailId],
  );

  return (
    <div className="app-layout">
      {/* 顶部磨砂毛玻璃导航栏 */}
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <div className="brand-logo">
              <Globe size={20} strokeWidth={2.1} />
            </div>
            <div className="brand-text">
              <div className="brand-title">
                <span>{data?.station.name ?? '我的项目空间站'}</span>
                <span className="brand-domain-pill mono">*.{baseDomain}</span>
              </div>
              <span className="brand-sub">
                {data?.station.subtitle ?? `${baseDomain} 域名与部署项目可视化管理台`}
              </span>
            </div>
          </div>

          <nav className="nav-tabs" aria-label="主菜单">
            <button
              type="button"
              className={`nav-tab${tab === 'projects' ? ' is-active' : ''}`}
              onClick={() => setTab('projects')}
            >
              <LayoutGrid size={15} />
              <span>我的项目</span>
              <span className="nav-count mono">{counts.all}</span>
            </button>

            <button
              type="button"
              className={`nav-tab${tab === 'nginx' ? ' is-active' : ''}`}
              onClick={() => setTab('nginx')}
            >
              <FileCode2 size={15} />
              <span>Nginx 配置管理</span>
            </button>

            <button
              type="button"
              className={`nav-tab${tab === 'settings' ? ' is-active' : ''}`}
              onClick={() => setTab('settings')}
            >
              <Settings size={15} />
              <span>泛域名与全局设置</span>
            </button>
          </nav>

          <div className="topbar-actions">
            <button
              type="button"
              className={`server-pill ${
                serverInfo?.configured && serverInfo.connected
                  ? 'is-connected'
                  : 'is-disconnected'
              }`}
              onClick={() => setServerModalOpen(true)}
              title="配置或管理公司服务器 SSH 连接"
            >
              <Server size={14} />
              <span>
                {serverInfo?.configured && serverInfo.connected
                  ? serverInfo.mode === 'local'
                    ? '本机服务器直连'
                    : `已打通 ${serverInfo.host}`
                  : '连接公司服务器'}
              </span>
            </button>

            <button type="button" className="btn btn-primary" onClick={openNewProject}>
              <Plus size={16} />
              <span>添加项目</span>
            </button>

            <button
              type="button"
              className="btn btn-ghost btn-icon"
              onClick={toggleTheme}
              title={
                theme === 'light'
                  ? '切换为极光毛玻璃深色风'
                  : '切换为炫彩弥散浅色风'
              }
            >
              {theme === 'light' ? <Moon size={16} /> : <Sun size={16} />}
            </button>

            <button
              type="button"
              className="btn btn-ghost btn-icon"
              onClick={() => void handleLogout()}
              title="退出登录"
            >
              <LogOut size={16} />
            </button>
          </div>
        </div>
      </header>

      <main className="container">
        {banner && (
          <div className="alert-bar" data-kind={banner.kind}>
            {banner.kind === 'ok' ? (
              <CheckCircle2 size={16} style={{ flex: 'none' }} />
            ) : (
              <AlertCircle size={16} style={{ flex: 'none' }} />
            )}
            <span style={{ flex: 1 }}>{banner.text}</span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setBanner(null)}
            >
              关闭
            </button>
          </div>
        )}

        {tab === 'projects' && (
          <>
            {/* 1. 空间站炫彩流光 Hero 横幅 + 圆环动态服务器仪表盘 */}
            <section className="hero-banner">
              <div className="hero-orb" aria-hidden="true" />

              <div className="hero-left">
                <div className="hero-eyebrow">
                  <span
                    className="badge-dot"
                    style={{
                      color: counts.fault > 0 ? 'var(--danger)' : 'var(--ok)',
                      background: counts.fault > 0 ? 'var(--danger)' : 'var(--ok)',
                      animation: 'pulse-halo 2s infinite',
                    }}
                  />
                  <span>
                    实时在线巡检中 · 泛域名空间 <strong className="mono">*.{baseDomain}</strong>
                  </span>
                </div>

                <h1 className="hero-headline">
                  <span className="gradient-domain mono">{baseDomain}</span>
                  <span>独立空间站控制台</span>
                </h1>

                <div className="hero-kpis">
                  <div className="hero-kpi-chip">
                    <span>全部项目</span>
                    <b className="mono">{counts.all}</b>
                  </div>
                  <div className="hero-kpi-chip is-ok">
                    <span>正常运行</span>
                    <b className="mono">{counts.ok}</b>
                  </div>
                  <div className={`hero-kpi-chip${counts.fault > 0 ? ' is-danger' : ''}`}>
                    <span>异常告警</span>
                    <b className="mono">{counts.fault}</b>
                  </div>
                  <div className="hero-kpi-chip">
                    <span>受限 / 停用</span>
                    <b className="mono">{counts.idle}</b>
                  </div>
                </div>

                <div className="hero-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={openNewProject}
                  >
                    <Plus size={15} />
                    <span>添加子域名项目</span>
                  </button>

                  {serverInfo?.configured ? (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void handleScanServer()}
                      disabled={scanningServer}
                    >
                      <RefreshCw size={14} />
                      <span>
                        {scanningServer ? '正在扫描服务器…' : '同步服务器全部项目'}
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setServerModalOpen(true)}
                    >
                      <Server size={14} style={{ color: 'var(--primary)' }} />
                      <span>打通公司服务器 (自动导入项目)</span>
                    </button>
                  )}

                  <button
                    type="button"
                    className="btn"
                    onClick={() => void handleScanCtLogs()}
                    disabled={scanningCt}
                  >
                    <Sparkles size={14} style={{ color: 'var(--primary)' }} />
                    <span>{scanningCt ? '查询中…' : '查公网证书子域名'}</span>
                  </button>

                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setTab('settings')}
                  >
                    <Settings size={14} />
                    <span>修改根域名</span>
                  </button>
                </div>
              </div>

              {/* 右侧：圆环动态服务器仪表舱（仅展示真实远端服务器数据，避免混淆本地 Windows 电脑负载） */}
              <div className="hero-gauges-card">
                {data?.system.source === 'remote-server' ? (
                  <>
                    <div className="gauges-header">
                      <b>
                        <Activity size={15} style={{ color: 'var(--ok)' }} />
                        服务器实时资源 · {data.system.hostname || serverInfo?.host}
                      </b>
                      <span className="mono">{formatUptime(data.system.uptime)}</span>
                    </div>

                    <div className="gauges-row">
                      <GaugeRing
                        id="cpu"
                        label="CPU 利用率"
                        sublabel={`${data.system.cores} 核`}
                        value={data.system.cpu}
                      />
                      <GaugeRing
                        id="mem"
                        label="内存使用率"
                        sublabel={data.system.memDetail}
                        value={data.system.mem}
                      />
                      <GaugeRing
                        id="disk"
                        label="磁盘占用"
                        sublabel={data.system.diskDetail}
                        value={data.system.disk}
                      />
                    </div>
                  </>
                ) : (
                  <>
                    <div className="gauges-header">
                      <b>
                        <Server size={15} style={{ color: 'var(--warn)' }} />
                        公司服务器状态 · 待连接 SSH
                      </b>
                      <span className="mono">192.168.2.147</span>
                    </div>

                    <div className="gauges-row" style={{ opacity: 0.55 }}>
                      <GaugeRing id="cpu" label="CPU 利用率" value={null} />
                      <GaugeRing id="mem" label="内存使用率" value={null} />
                      <GaugeRing id="disk" label="磁盘占用" value={null} />
                    </div>

                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      style={{ width: '100%' }}
                      onClick={() => setServerModalOpen(true)}
                    >
                      <Server size={14} />
                      <span>连接虚拟机 192.168.2.147 读取真实服务器指标与全部项目</span>
                    </button>
                  </>
                )}
              </div>
            </section>

            {/* 发现服务器上未绑定子域名的运行中容器时的一键认领提示 */}
            {data?.unboundPorts && data.unboundPorts.length > 0 && (
              <section className="callout">
                <div className="callout-main">
                  <div className="callout-icon">
                    <Box size={19} />
                  </div>
                  <div>
                    <b>
                      发现服务器上还有 {data.unboundPorts.length} 个运行中容器尚未绑定{' '}
                      *.{baseDomain} 子域名
                    </b>
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 8,
                        marginTop: 8,
                      }}
                    >
                      {data.unboundPorts.map((u) => (
                        <button
                          key={`${u.containerName}-${u.hostPort}`}
                          type="button"
                          className="btn btn-sm"
                          onClick={() => openBindUnboundPort(u)}
                        >
                          <Plus size={13} style={{ color: 'var(--primary)' }} />
                          <span className="mono">
                            {u.containerName} (:{u.hostPort}) → 一键分配泛域名
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </section>
            )}

            {/* 2. 动态流光「泛域名 → 子域名 → 端口/容器」可视化连线拓扑图 */}
            <DomainTopology
              projects={projects}
              baseDomain={baseDomain}
              onSelectProject={(id) => setDetailId(id)}
            />

            {/* 筛选与搜索栏 */}
            <section className="toolbar">
              <div className="filter-pills" role="tablist" aria-label="按状态筛选">
                <button
                  type="button"
                  className={`filter-pill${filter === 'all' ? ' is-active' : ''}`}
                  onClick={() => setFilter('all')}
                >
                  全部 <em className="mono">{counts.all}</em>
                </button>
                <button
                  type="button"
                  className={`filter-pill${filter === 'ok' ? ' is-active' : ''}`}
                  onClick={() => setFilter('ok')}
                >
                  正常运行 <em className="mono">{counts.ok}</em>
                </button>
                <button
                  type="button"
                  className={`filter-pill${filter === 'fault' ? ' is-active' : ''}`}
                  onClick={() => setFilter('fault')}
                >
                  异常告警 <em className="mono">{counts.fault}</em>
                </button>
                <button
                  type="button"
                  className={`filter-pill${filter === 'idle' ? ' is-active' : ''}`}
                  onClick={() => setFilter('idle')}
                >
                  受限 / 已停用 <em className="mono">{counts.idle}</em>
                </button>
              </div>

              <div className="toolbar-right">
                <label className="search-input">
                  <Search size={15} />
                  <input
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="搜索项目名称、子域名 (如 shipin)、端口…"
                  />
                </label>

                <div className="filter-pills">
                  <button
                    type="button"
                    className={`filter-pill${layout === 'grid' ? ' is-active' : ''}`}
                    onClick={() => setLayout('grid')}
                    title="卡片视图"
                  >
                    <LayoutGrid size={14} />
                    <span>卡片</span>
                  </button>
                  <button
                    type="button"
                    className={`filter-pill${layout === 'table' ? ' is-active' : ''}`}
                    onClick={() => setLayout('table')}
                    title="列表视图"
                  >
                    <List size={14} />
                    <span>列表</span>
                  </button>
                </div>

                <button
                  type="button"
                  className="btn"
                  onClick={() => void load(true)}
                  disabled={refreshing}
                >
                  <RefreshCw size={14} />
                  <span>{refreshing ? '检测中…' : '刷新状态'}</span>
                </button>
              </div>
            </section>

            {/* 3. 项目矩阵（迷你浏览器渐变封面卡片 vs 列表表格） */}
            {visible.length === 0 ? (
              <div className="surface-card empty-box">
                <b>
                  {query.trim()
                    ? `没有找到匹配「${query.trim()}」的项目`
                    : '该筛选条件下暂无项目'}
                </b>
                <span>
                  点击上方「添加子域名项目」新建绑定，或点击「打通公司服务器」自动导入服务器现有项目。
                </span>
              </div>
            ) : layout === 'grid' ? (
              <section className="projects-grid">
                {visible.map((project, idx) => (
                  <CapsuleCard
                    key={project.id}
                    project={project}
                    index={idx}
                    history={history[project.id] ?? []}
                    baseDomain={baseDomain}
                    toggling={togglingId === project.id}
                    onOpenDetail={() => setDetailId(project.id)}
                    onEdit={() => openEditProject(project)}
                    onToggleEnable={() => void handleToggleEnable(project)}
                  />
                ))}
              </section>
            ) : (
              <section className="surface-card">
                <div className="data-table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>项目名称</th>
                        <th>访问域名</th>
                        <th>状态</th>
                        <th>服务器转发 / 目录</th>
                        <th>响应耗时</th>
                        <th>HTTPS 证书</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visible.map((p) => {
                        const target =
                          p.mode === 'proxy'
                            ? p.upstream ?? '—'
                            : p.mode === 'static'
                              ? p.staticRoot ?? '—'
                              : '在线监控';
                        return (
                          <tr key={p.id}>
                            <td>
                              <strong
                                style={{ color: 'var(--text-1)', cursor: 'pointer' }}
                                onClick={() => setDetailId(p.id)}
                              >
                                {p.name}
                              </strong>
                              {(p.note || p.pageTitle) && (
                                <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                                  {p.note || p.pageTitle}
                                </div>
                              )}
                            </td>
                            <td className="mono">
                              <a
                                href={p.url}
                                target="_blank"
                                rel="noreferrer"
                                style={{
                                  color: 'var(--primary)',
                                  fontWeight: 600,
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 4,
                                }}
                              >
                                {p.url.replace(/^https?:\/\//, '')}
                                <ExternalLink size={12} />
                              </a>
                            </td>
                            <td>
                              {p.enabled === false ? (
                                <span className="badge badge-paused">已停用</span>
                              ) : p.health === 'ok' ? (
                                <span className="badge badge-ok">
                                  <i className="badge-dot" />
                                  正常 {p.code ?? ''}
                                </span>
                              ) : p.health === 'idle' ? (
                                <span className="badge badge-warn">
                                  <i className="badge-dot" />
                                  受限 {p.code ?? ''}
                                </span>
                              ) : (
                                <span className="badge badge-danger">
                                  <i className="badge-dot" />
                                  {p.error ?? '异常'}
                                </span>
                              )}
                            </td>
                            <td className="mono">{target}</td>
                            <td className="mono">
                              {p.latency !== null ? `${p.latency} ms` : '—'}
                            </td>
                            <td className="mono">
                              {p.certDays !== null ? `剩余 ${p.certDays} 天` : '—'}
                            </td>
                            <td>
                              <div style={{ display: 'flex', gap: 6 }}>
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={() => setDetailId(p.id)}
                                >
                                  <Eye size={13} />
                                  详情
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={() => openEditProject(p)}
                                >
                                  <Edit3 size={13} />
                                  改域名/编辑
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </>
        )}

        {tab === 'nginx' && (
          <NginxPanel
            onNewProject={openNewProject}
            onSynced={() => void load(true)}
          />
        )}

        {tab === 'settings' && data && (
          <SettingsPanel
            key={`${data.station.baseDomain}-${data.station.sslCert}`}
            station={data.station}
            onSaved={() => void load(true)}
          />
        )}
      </main>

      {modalOpen && (
        <ProjectModal
          baseDomain={baseDomain}
          editing={editingProject}
          prefill={prefillProject}
          onClose={() => setModalOpen(false)}
          onSaved={(msg) => {
            if (msg) setBanner({ kind: 'ok', text: msg });
            void load(true);
          }}
        />
      )}

      {activeDetailProject && (
        <ProjectDetailDrawer
          project={activeDetailProject}
          baseDomain={baseDomain}
          onClose={() => setDetailId(null)}
          onEditFull={() => {
            const target = activeDetailProject;
            setDetailId(null);
            openEditProject(target);
          }}
          onUpdated={(msg) => {
            if (msg) setBanner({ kind: 'ok', text: msg });
            void load(true);
          }}
        />
      )}

      {serverModalOpen && data && (
        <ServerConnectModal
          server={data.server}
          baseDomain={baseDomain}
          onClose={() => setServerModalOpen(false)}
          onConnectedAndScanned={(msg) => {
            setBanner({ kind: 'ok', text: msg });
            void load(true);
          }}
        />
      )}
    </div>
  );
}
