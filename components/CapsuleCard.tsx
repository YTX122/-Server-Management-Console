'use client';

import { useEffect, useState } from 'react';
import {
  AlertCircle,
  AppWindow,
  Box,
  Check,
  Copy,
  Cpu,
  Database,
  Edit3,
  ExternalLink,
  Eye,
  Inbox,
  Lock,
  Network,
  Pause,
  Play,
  Users,
  Video,
  type LucideIcon,
} from 'lucide-react';
import type { ProjectState } from '@/lib/types';

const ICONS: Record<string, LucideIcon> = {
  app: AppWindow,
  video: Video,
  gateway: Network,
  database: Database,
  users: Users,
  compute: Cpu,
  queue: Inbox,
};

type AccentKey = 'violet' | 'ocean' | 'emerald' | 'amber' | 'rose' | 'indigo';
const ACCENT_POOL: AccentKey[] = ['violet', 'ocean', 'emerald', 'indigo', 'rose', 'amber'];

function pickAccent(project: ProjectState, index: number): AccentKey {
  if (project.hub || project.icon === 'gateway') return 'ocean';
  if (project.icon === 'video' || project.subdomain?.includes('shipin')) return 'violet';
  if (project.icon === 'database') return 'amber';
  if (project.icon === 'users') return 'rose';
  if (project.icon === 'compute') return 'indigo';
  if (project.icon === 'app') return ACCENT_POOL[index % ACCENT_POOL.length];
  return ACCENT_POOL[index % ACCENT_POOL.length];
}

function statusMeta(project: ProjectState): {
  tone: 'ok' | 'warn' | 'danger' | 'paused';
  label: string;
  waveColor: string;
} {
  if (project.enabled === false) {
    return { tone: 'paused', label: '已停用', waveColor: '#94a3b8' };
  }
  if (project.health === 'ok') {
    return {
      tone: 'ok',
      label: project.code ? `正常运行 · ${project.code}` : '正常运行',
      waveColor: '#10b981',
    };
  }
  if (project.health === 'idle') {
    return {
      tone: 'warn',
      label: project.code ? `需登录 · ${project.code}` : '访问受限',
      waveColor: '#f59e0b',
    };
  }
  return {
    tone: 'danger',
    label: project.code ? `异常 · ${project.code}` : '无法访问',
    waveColor: '#f43f5e',
  };
}

function Sparkline({
  id,
  values,
  color,
}: {
  id: string;
  values: number[];
  color: string;
}) {
  const W = 136;
  const H = 24;
  if (values.length < 2) {
    return (
      <svg className="sparkline-svg" viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
        <line
          x1={0}
          y1={H - 5}
          x2={W}
          y2={H - 5}
          stroke="var(--border-strong)"
          strokeDasharray="3 3"
          strokeWidth={1.2}
        />
      </svg>
    );
  }

  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = Math.max(max - min, 8);
  const coords = values.map((v, i) => {
    const x = (i / (values.length - 1)) * W;
    const y = H - 3 - ((v - min) / span) * (H - 7);
    return { x, y };
  });

  const linePath = coords
    .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
    .join(' ');
  const areaPath = `${linePath} L ${W} ${H} L 0 ${H} Z`;
  const last = coords[coords.length - 1];
  const gradId = `spark-grad-${id}`;

  return (
    <svg className="sparkline-svg" viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
      <defs>
        <linearGradient id={gradId} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor={color} stopOpacity={0.32} />
          <stop offset="100%" stopColor={color} stopOpacity={0.01} />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#${gradId})`} />
      <path
        d={linePath}
        fill="none"
        stroke={color}
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx={last.x} cy={last.y} r={2.6} fill={color} />
    </svg>
  );
}

function CertSegments({ days }: { days: number | null }) {
  const totalSegs = 12;
  const litCount =
    days === null ? 0 : Math.max(1, Math.min(totalSegs, Math.round((days / 90) * totalSegs)));
  const tone: 'ok' | 'warn' | 'danger' =
    days === null || days <= 14 ? 'danger' : days <= 30 ? 'warn' : 'ok';

  return (
    <div className="cert-segments" aria-hidden="true">
      {Array.from({ length: totalSegs }).map((_, idx) => (
        <span
          key={idx}
          className={`cert-seg${idx < litCount ? ' is-lit' : ''}`}
          data-tone={tone}
        />
      ))}
    </div>
  );
}

export default function CapsuleCard({
  project,
  index,
  history,
  baseDomain,
  toggling,
  onOpenDetail,
  onEdit,
  onToggleEnable,
}: {
  project: ProjectState;
  index: number;
  history: number[];
  baseDomain: string;
  toggling?: boolean;
  onOpenDetail: () => void;
  onEdit: () => void;
  onToggleEnable: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [project.favicon]);

  const Icon =
    (project.icon && ICONS[project.icon]) ||
    (project.subdomain?.includes('shipin') ? Video : AppWindow);

  const accent = pickAccent(project, index);
  const st = statusMeta(project);

  let host = project.url;
  try {
    host = new URL(project.url).host;
  } catch {
    /* keep raw */
  }

  const suffix = `.${baseDomain.toLowerCase()}`;
  const isSub = host.toLowerCase().endsWith(suffix);
  const subPart = isSub ? host.slice(0, -suffix.length) : null;

  const mode =
    project.mode ??
    (project.upstream ? 'proxy' : project.staticRoot ? 'static' : 'external');
  const canPause = mode !== 'external' && project.managedByStation !== false;
  const isPaused = project.enabled === false;

  const modeTag =
    mode === 'proxy' ? '端口反代' : mode === 'static' ? '静态站点' : '在线监控';
  const targetSummary =
    mode === 'proxy'
      ? (project.upstream ?? '').replace(/^http:\/\//, '') || '未设端口'
      : mode === 'static'
        ? project.staticRoot ?? '未设目录'
        : project.hub
          ? '主控台总入口'
          : '公网实时检测';

  const subtitle =
    project.note ||
    (project.pageTitle && project.pageTitle !== project.name
      ? `网页标题：${project.pageTitle}`
      : project.source === 'server-nginx'
        ? `服务器配置：${project.serverConfigFile ?? 'Nginx'}`
        : `${baseDomain} 空间节点`);

  async function handleCopyUrl() {
    try {
      await navigator.clipboard.writeText(project.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* ignore */
    }
  }

  return (
    <article
      className="project-card-v4"
      data-health={project.health}
      data-accent={accent}
    >
      {/* 1. 迷你浏览器窗口顶栏 */}
      <div className="browser-bar">
        <div className="traffic-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>

        <div className="browser-address mono">
          <Lock size={11} style={{ color: 'var(--ok)', flex: 'none' }} />
          <a href={project.url} target="_blank" rel="noreferrer" title={project.url}>
            {subPart ? (
              <span>
                <span className="sub-strong">{subPart}</span>.{baseDomain}
              </span>
            ) : (
              <span className="sub-strong">{host}</span>
            )}
          </a>
          <button
            type="button"
            onClick={() => void handleCopyUrl()}
            style={{
              border: 0,
              background: 'none',
              padding: 2,
              cursor: 'pointer',
              color: 'var(--text-3)',
              display: 'grid',
              placeItems: 'center',
            }}
            title="复制完整网址"
          >
            {copied ? <Check size={12} color="var(--ok)" /> : <Copy size={12} />}
          </button>
        </div>
      </div>

      {/* 2. 专属极光渐变封面 + 呼吸状态胶囊 */}
      <div className="card-aurora-cover">
        <div className="cover-status-pill">
          <i className="cover-status-dot" data-tone={st.tone} />
          <span>{st.label}</span>
        </div>
      </div>

      {/* 3. 悬浮真实网站图标 + 项目信息 */}
      <div className="card-body-v4">
        <div className="card-identity">
          <div className="favicon-tile">
            {project.favicon && !imgFailed ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={project.favicon}
                alt=""
                loading="lazy"
                onError={() => setImgFailed(true)}
              />
            ) : (
              <Icon size={23} strokeWidth={1.9} />
            )}
          </div>

          <div className="card-title-block">
            <h3 className="card-title-v4" onClick={onOpenDetail} title="点击查看详情">
              {project.name}
            </h3>
            <div className="card-desc-v4" title={subtitle}>
              {subtitle}
            </div>
          </div>
        </div>

        {/* 服务器转发指向与 Docker 容器 */}
        <div className="route-chip-bar">
          <div className="route-chip-left">
            <span className="route-mode-tag">{modeTag}</span>
            <span
              className="mono"
              style={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={targetSummary}
            >
              {targetSummary}
            </span>
          </div>

          {project.container && (
            <span
              className="mono"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                fontSize: 11.5,
                color: 'var(--primary)',
                fontWeight: 600,
                flex: 'none',
              }}
              title={`Docker 容器: ${project.container.name} (${project.container.status})`}
            >
              <Box size={12} />
              {project.container.name}
            </span>
          )}
        </div>

        {/* 4. 实时延迟波形曲线 + 彩色分段 SSL 证书寿命 */}
        <div className="telemetry-strip">
          <div className="tele-box">
            <div className="tele-head">
              <span className="tele-label">实时响应耗时</span>
              <span className="tele-val mono">
                {project.latency !== null ? `${project.latency} ms` : '—'}
              </span>
            </div>
            <Sparkline id={project.id} values={history} color={st.waveColor} />
          </div>

          <div className="tele-box">
            <div className="tele-head">
              <span className="tele-label">HTTPS 证书</span>
              <span className="tele-val mono">
                {project.certDays !== null ? `${project.certDays} 天` : '未检出'}
              </span>
            </div>
            <CertSegments days={project.certDays} />
          </div>
        </div>

        {project.error && (
          <div
            className="card-error-tip"
            data-tone={project.health === 'idle' ? 'warn' : undefined}
          >
            <AlertCircle size={14} style={{ flex: 'none' }} />
            <span>{project.error}</span>
          </div>
        )}

        {/* 底部操作按钮 */}
        <div className="card-footer">
          <button type="button" className="btn btn-sm" onClick={onOpenDetail}>
            <Eye size={13} />
            <span>详情</span>
          </button>

          <button type="button" className="btn btn-sm" onClick={onEdit}>
            <Edit3 size={13} />
            <span>{subPart ? '改域名 / 编辑' : '编辑'}</span>
          </button>

          <div className="card-footer-right">
            {canPause && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={onToggleEnable}
                disabled={toggling}
                title={isPaused ? '恢复对外访问' : '暂停对外访问'}
              >
                {isPaused ? <Play size={13} /> : <Pause size={13} />}
                <span>{isPaused ? '启用' : '停用'}</span>
              </button>
            )}

            <a
              href={project.url}
              target="_blank"
              rel="noreferrer"
              className="btn btn-primary btn-sm"
            >
              <span>打开网站</span>
              <ExternalLink size={12} />
            </a>
          </div>
        </div>
      </div>
    </article>
  );
}
