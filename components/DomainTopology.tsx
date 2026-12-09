'use client';

import { useState } from 'react';
import { ChevronDown, ChevronUp, GitFork } from 'lucide-react';
import type { ProjectState } from '@/lib/types';

function colorForProject(p: ProjectState): string {
  if (p.enabled === false) return '#94a3b8';
  if (p.health === 'ok') return '#10b981';
  if (p.health === 'idle') return '#f59e0b';
  return '#f43f5e';
}

function targetLabel(p: ProjectState): string {
  if (p.container) {
    const portPart = p.upstream ? p.upstream.replace(/^https?:\/\//, '') : '';
    return `Docker: ${p.container.name}${portPart ? ` (${portPart})` : ''}`;
  }
  if (p.mode === 'proxy' && p.upstream) {
    return `转发 → ${p.upstream.replace(/^https?:\/\//, '')}`;
  }
  if (p.mode === 'static' && p.staticRoot) {
    return `静态目录 → ${p.staticRoot}`;
  }
  return p.hub ? '空间站主控台入口' : '公网 HTTPS 实时探活';
}

function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export default function DomainTopology({
  projects,
  baseDomain,
  onSelectProject,
}: {
  projects: ProjectState[];
  baseDomain: string;
  onSelectProject: (id: string) => void;
}) {
  const [collapsed, setCollapsed] = useState(false);

  if (projects.length === 0) return null;

  const ROW_H = 62;
  const PAD_Y = 24;
  const W = 1100;
  const H = Math.max(176, projects.length * ROW_H + PAD_Y * 2);
  const hubY = H / 2;
  const hubXRight = 258;
  const nodeXLeft = 456;
  const nodeW = 310;
  const targetXLeft = 804;
  const targetW = 274;

  return (
    <section className="topology-card">
      <div className="topology-head">
        <div className="surface-title" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div
            style={{
              width: 32,
              height: 32,
              borderRadius: 9,
              background: 'var(--primary-soft)',
              color: 'var(--primary)',
              display: 'grid',
              placeItems: 'center',
            }}
          >
            <GitFork size={16} />
          </div>
          <div>
            <b>泛域名流量路由拓扑图</b>
            <span>
              直观展示 <code className="mono">*.{baseDomain}</code> 到各个子项目与服务器端口的实时连通状态（点击任意节点查看详情）
            </span>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <div className="topology-legend">
            <span>
              <i style={{ background: '#10b981' }} /> 正常流转
            </span>
            <span>
              <i style={{ background: '#f59e0b' }} /> 受限/需登录
            </span>
            <span>
              <i style={{ background: '#f43f5e' }} /> 异常告警
            </span>
          </div>

          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={() => setCollapsed((v) => !v)}
          >
            {collapsed ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
            <span>{collapsed ? '展开拓扑' : '收起'}</span>
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="topology-canvas">
          <svg
            className="topo-svg"
            viewBox={`0 0 ${W} ${H}`}
            role="img"
            aria-label={`${baseDomain} 域名路由流向拓扑图`}
          >
            <defs>
              <linearGradient id="hub-grad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#2563eb" />
                <stop offset="55%" stopColor="#6366f1" />
                <stop offset="100%" stopColor="#a855f7" />
              </linearGradient>
            </defs>

            {/* 左侧泛域名总网关节点 */}
            <g>
              <rect
                x={20}
                y={hubY - 46}
                width={238}
                height={92}
                rx={16}
                fill="url(#hub-grad)"
                opacity={0.95}
              />
              <text
                x={38}
                y={hubY - 14}
                fill="rgba(255,255,255,0.82)"
                fontSize="11.5"
                fontWeight="600"
              >
                泛域名 HTTPS 总入口
              </text>
              <text
                x={38}
                y={hubY + 10}
                fill="#ffffff"
                fontSize="15"
                fontWeight="600"
                className="mono"
              >
                {truncate(`*.${baseDomain}`, 23)}
              </text>
              <text
                x={38}
                y={hubY + 30}
                fill="rgba(255,255,255,0.78)"
                fontSize="11.5"
              >
                共挂载 {projects.length} 个项目节点
              </text>
              <circle
                cx={hubXRight}
                cy={hubY}
                r={5.5}
                fill="#ffffff"
                stroke="#6366f1"
                strokeWidth={2.5}
              />
            </g>

            {/* 每一条流光贝塞尔连线 + 子域名节点 + 服务器转发目标节点 */}
            {projects.map((p, idx) => {
              const totalSpan = (projects.length - 1) * ROW_H;
              const startY = hubY - totalSpan / 2;
              const ny = startY + idx * ROW_H;
              const stroke = colorForProject(p);
              const isPaused = p.enabled === false;
              const curve = `M ${hubXRight} ${hubY} C ${hubXRight + 105} ${hubY}, ${nodeXLeft - 105} ${ny}, ${nodeXLeft} ${ny}`;

              let host = p.url.replace(/^https?:\/\//, '').replace(/\/$/, '');
              try {
                host = new URL(p.url).host;
              } catch {
                /* keep */
              }

              const statusShort =
                p.enabled === false
                  ? '已停用'
                  : p.code !== null
                    ? `${p.code}${p.latency !== null ? ` · ${p.latency}ms` : ''}`
                    : (p.error ?? '无响应');

              return (
                <g key={p.id}>
                  {/* 底层轨道线 */}
                  <path
                    d={curve}
                    fill="none"
                    stroke={stroke}
                    strokeOpacity={0.22}
                    strokeWidth={2}
                  />
                  {/* 动态流光粒子线 */}
                  <path
                    d={curve}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={2.4}
                    strokeLinecap="round"
                    className={`topo-flow-line${isPaused ? ' is-paused' : ''}`}
                  />

                  {/* 中间：子域名项目卡片节点 */}
                  <g
                    className="topo-node-group"
                    onClick={() => onSelectProject(p.id)}
                  >
                    <rect
                      className="topo-node-rect"
                      x={nodeXLeft}
                      y={ny - 23}
                      width={nodeW}
                      height={46}
                      rx={11}
                      fill="var(--bg-surface-solid)"
                      stroke={stroke}
                      strokeOpacity={0.55}
                      strokeWidth={1.3}
                    />
                    <circle cx={nodeXLeft + 16} cy={ny} r={4.8} fill={stroke} />
                    <text
                      x={nodeXLeft + 30}
                      y={ny - 4}
                      fill="var(--text-1)"
                      fontSize="12.5"
                      fontWeight="600"
                    >
                      {truncate(p.name, 15)}
                    </text>
                    <text
                      x={nodeXLeft + 30}
                      y={ny + 13}
                      fill="var(--text-3)"
                      fontSize="11"
                      className="mono"
                    >
                      {truncate(host, 33)}
                    </text>
                    <text
                      x={nodeXLeft + nodeW - 12}
                      y={ny + 4}
                      textAnchor="end"
                      fill={stroke}
                      fontSize="11"
                      fontWeight="700"
                      className="mono"
                    >
                      {truncate(statusShort, 12)}
                    </text>
                  </g>

                  {/* 短箭头连接 子域名 -> 服务器目标 */}
                  <line
                    x1={nodeXLeft + nodeW}
                    y1={ny}
                    x2={targetXLeft}
                    y2={ny}
                    stroke={stroke}
                    strokeOpacity={0.4}
                    strokeWidth={1.6}
                    strokeDasharray="3 4"
                  />

                  {/* 右侧：服务器端口 / 容器胶囊 */}
                  <g
                    className="topo-node-group"
                    onClick={() => onSelectProject(p.id)}
                  >
                    <rect
                      className="topo-node-rect"
                      x={targetXLeft}
                      y={ny - 19}
                      width={targetW}
                      height={38}
                      rx={9}
                      fill="var(--bg-muted)"
                      stroke="var(--border-strong)"
                      strokeWidth={1}
                    />
                    <text
                      x={targetXLeft + 14}
                      y={ny + 4}
                      fill="var(--text-2)"
                      fontSize="11.5"
                      fontWeight="550"
                      className="mono"
                    >
                      {truncate(targetLabel(p), 31)}
                    </text>
                  </g>
                </g>
              );
            })}
          </svg>
        </div>
      )}
    </section>
  );
}
