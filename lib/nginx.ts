import fs from 'node:fs';
import path from 'node:path';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { loadServerConnection, pushManagedConfigsToRemote } from './server-bridge';
import type {
  GeneratedNginxFile,
  NginxSyncSummary,
  ProjectMeta,
  RouteMode,
  StationMeta,
} from './types';

const execAsync = promisify(exec);

const MANAGED_HEADER = '# Managed by ORBITAL STATION';
const SHARED_MAP_FILE = '00-orbital-map.conf';
const STAMP_FILE = '.orbital-sync-stamp';

const SUBDOMAIN_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const DOMAIN_RE =
  /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
const LINUX_PATH_RE = /^\/[a-zA-Z0-9._/-]+$/;
const BODY_SIZE_RE = /^\d+[kKmMgG]?$/;
const SAFE_ID_RE = /^[a-z0-9][a-z0-9-_]{0,62}$/;

let lastSyncState: {
  at: string | null;
  reloadOk: boolean | null;
  reloadMessage: string | null;
} = {
  at: null,
  reloadOk: null,
  reloadMessage: null,
};

export function isCaddyEngine(): boolean {
  const env = (process.env.PROXY_ENGINE ?? 'auto').trim().toLowerCase();
  if (env === 'caddy') return true;
  if (env === 'nginx') return false;
  return (
    process.platform === 'linux' &&
    fs.existsSync('/etc/caddy/Caddyfile') &&
    !fs.existsSync('/etc/nginx/nginx.conf')
  );
}

export function getNginxSitesDir(): string {
  return process.env.NGINX_SITES_DIR?.trim() || path.join(process.cwd(), 'nginx-sites');
}

export function getReloadCmd(): string {
  return (process.env.NGINX_RELOAD_CMD ?? '').trim();
}

export function resolveEffectiveMode(p: Partial<ProjectMeta>): RouteMode {
  if (p.mode === 'proxy' || p.mode === 'static' || p.mode === 'external') {
    return p.mode;
  }
  if (p.upstream && p.upstream.trim()) return 'proxy';
  if (p.staticRoot && p.staticRoot.trim()) return 'static';
  return 'external';
}

export function normalizeUpstreamInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const portOnly = trimmed.startsWith(':') ? trimmed.slice(1) : trimmed;
  if (/^\d{1,5}$/.test(portOnly)) {
    const port = Number(portOnly);
    if (port < 1 || port > 65535) {
      throw new Error('端口号需在 1 ~ 65535 之间');
    }
    return `http://127.0.0.1:${port}`;
  }
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withProto);
  } catch {
    throw new Error('转发目标格式无效，请填写端口号（如 3001）或完整地址（如 http://127.0.0.1:3001）');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('反向代理仅支持 http:// 或 https:// 协议');
  }
  if (/[;{}\r\n"'\s$]/.test(withProto)) {
    throw new Error('反向代理地址包含非法字符');
  }
  if (parsed.pathname === '/' && !parsed.search && !parsed.hash) {
    return `${parsed.protocol}//${parsed.host}`;
  }
  return parsed.toString();
}

export function validateLinuxPath(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed === '/' || trimmed.includes('..') || !LINUX_PATH_RE.test(trimmed)) {
    throw new Error(`${fieldName} 必须是合法的 Linux 绝对路径（例如 /srv/www/app），且不能包含 ..`);
  }
  return trimmed.replace(/\/+$/, '') || '/';
}

export function validateStationMeta(station: StationMeta): StationMeta {
  const baseDomain = (station.baseDomain || 'zzg.zhili-edu.com').trim().toLowerCase();
  if (!DOMAIN_RE.test(baseDomain)) {
    throw new Error('主域名格式不合法（示例：zzg.zhili-edu.com）');
  }
  const sslCert = validateLinuxPath(
    station.sslCert || `/etc/nginx/ssl/${baseDomain}/fullchain.pem`,
    'SSL 证书路径',
  );
  const sslKey = validateLinuxPath(
    station.sslKey || `/etc/nginx/ssl/${baseDomain}/privkey.pem`,
    'SSL 私钥路径',
  );
  return {
    name: (station.name || '我的空间站').trim(),
    subtitle: (station.subtitle || '项目与域名管理平台').trim(),
    version: (station.version ?? '').trim(),
    commander: (station.commander || '管理员').trim(),
    baseDomain,
    sslCert,
    sslKey,
  };
}

export function slugifyId(input: string): string {
  const cleaned = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || `proj-${Date.now().toString(36)}`;
}

export function validateAndNormalizeProject(
  input: Partial<ProjectMeta>,
  station: StationMeta,
  existingProjects: ProjectMeta[],
  editingId?: string,
): ProjectMeta {
  const mode = resolveEffectiveMode(input);
  const baseDomain = station.baseDomain.toLowerCase();

  let subdomain = (input.subdomain ?? '').trim().toLowerCase();
  if (!subdomain && input.url) {
    try {
      const host = new URL(input.url).hostname.toLowerCase();
      const suffix = `.${baseDomain}`;
      if (host.endsWith(suffix)) {
        subdomain = host.slice(0, -suffix.length);
      }
    } catch {
      /* ignore */
    }
  }

  let url = (input.url ?? '').trim();

  if (mode === 'proxy' || mode === 'static') {
    if (!subdomain) {
      throw new Error('请填写子域名前缀（例如 shipin）');
    }
    if (!SUBDOMAIN_RE.test(subdomain)) {
      throw new Error(
        '子域名前缀仅允许小写字母、数字和短横线（不含点号），以便自动匹配泛域名 HTTPS 证书',
      );
    }
    url = `https://${subdomain}.${baseDomain}`;

    const conflict = existingProjects.find((other) => {
      if (editingId && other.id === editingId) return false;
      const otherSub = other.subdomain?.toLowerCase();
      if (otherSub && otherSub === subdomain) return true;
      try {
        return new URL(other.url).hostname.toLowerCase() === `${subdomain}.${baseDomain}`;
      } catch {
        return false;
      }
    });
    if (conflict) {
      throw new Error(`子域名 ${subdomain}.${baseDomain} 已被项目「${conflict.name}」使用`);
    }
  } else {
    if (subdomain && !url) {
      if (!SUBDOMAIN_RE.test(subdomain)) {
        throw new Error('子域名前缀仅允许小写字母、数字和短横线');
      }
      url = `https://${subdomain}.${baseDomain}`;
    }
    if (!url) {
      throw new Error('请填写完整的访问地址 URL（含 https:// 或 http://）');
    }
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error('访问 URL 格式不正确，需以 https:// 或 http:// 开头');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('访问 URL 仅支持 http 或 https 协议');
    }
  }

  const desiredId = editingId
    ? editingId
    : slugifyId(input.id || subdomain || input.via || '');
  if (!SAFE_ID_RE.test(desiredId)) {
    throw new Error('项目 ID 仅允许小写字母、数字、短横线与下划线');
  }
  if (!editingId && existingProjects.some((p) => p.id === desiredId)) {
    throw new Error(`项目标识 "${desiredId}" 已存在，请更换子域名前缀或代号`);
  }

  const name = (input.name ?? '').trim() || subdomain || desiredId;
  const via =
    (input.via ?? '').trim() ||
    (subdomain
      ? subdomain
          .split('-')
          .map((s) => (s ? s[0].toUpperCase() + s.slice(1) : ''))
          .join('-')
      : desiredId);

  let upstream: string | undefined;
  let staticRoot: string | undefined;
  if (mode === 'proxy') {
    upstream = normalizeUpstreamInput(input.upstream ?? '');
    if (!upstream) {
      throw new Error('请填写服务器目标端口（如 3000）或反向代理地址');
    }
  } else if (mode === 'static') {
    staticRoot = validateLinuxPath(input.staticRoot ?? '', '静态站点目录');
  }

  const maxBodySize = (input.maxBodySize ?? '50m').trim();
  if (!BODY_SIZE_RE.test(maxBodySize)) {
    throw new Error('上传大小限制格式如 50m、200m、1g');
  }

  const enabled = input.enabled !== false;
  const websocket = input.websocket !== false;
  const spaFallback = Boolean(input.spaFallback);

  const managedByStation =
    input.managedByStation !== undefined
      ? input.managedByStation
      : !input.serverConfigFile;

  return {
    id: desiredId,
    name,
    via,
    url,
    hub: Boolean(input.hub),
    icon: input.icon || 'app',
    mode,
    subdomain: subdomain || undefined,
    upstream,
    staticRoot,
    spaFallback: mode === 'static' ? spaFallback : undefined,
    websocket: mode === 'proxy' ? websocket : undefined,
    maxBodySize: mode === 'external' ? undefined : maxBodySize,
    enabled,
    note: input.note?.trim() || undefined,
    source: input.source ?? 'manual',
    serverConfigFile: input.serverConfigFile,
    managedByStation,
    projectDir: input.projectDir?.trim() || undefined,
    containerName: input.containerName?.trim() || undefined,
  };
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderSharedMapConf(): string {
  return [
    `${MANAGED_HEADER} — DO NOT EDIT MANUALLY`,
    '# 供所有子站点共用的 WebSocket Connection 升级映射变量',
    'map $http_upgrade $orbital_connection_upgrade {',
    '    default upgrade;',
    "    ''      close;",
    '}',
    '',
  ].join('\n');
}

function toCaddyMaxSize(size: string): string {
  const m = size.trim().match(/^(\d+)([kKmMgG])?$/);
  if (!m) return '50MB';
  const num = m[1];
  const unit = (m[2] || 'm').toUpperCase();
  return `${num}${unit}B`;
}

export function renderProjectCaddyConf(
  project: ProjectMeta,
  station: StationMeta,
): string | null {
  const mode = resolveEffectiveMode(project);
  if (mode === 'external' || !project.subdomain) return null;

  const domain = `${project.subdomain}.${station.baseDomain}`;
  const enabled = project.enabled !== false;
  const maxBody = toCaddyMaxSize(project.maxBodySize || '50m');
  const gatewayIp = (process.env.CADDY_GATEWAY_IP || '100.64.0.47').trim();
  const upTarget = (project.upstream ?? '').replace(/^http:\/\//i, '');

  const lines: string[] = [
    `${MANAGED_HEADER} — DO NOT EDIT MANUALLY`,
    `# Project : ${project.name.replace(/[\r\n]/g, ' ')} (${project.id})`,
    `# Domain  : https://${domain}`,
    '',
    `http://${domain} {`,
    '\trequest_body {',
    `\t\tmax_size ${maxBody}`,
    '\t}',
    `\t@gateway remote_ip ${gatewayIp}`,
    '\thandle @gateway {',
  ];

  if (!enabled) {
    lines.push(
      '\t\theader Content-Type "text/html; charset=utf-8"',
      `\t\trespond "<h3>503 · ${escapeHtml(project.name)} 已暂停对外访问</h3>" 503`,
    );
  } else if (mode === 'proxy' && upTarget) {
    lines.push(`\t\treverse_proxy ${upTarget}`);
  } else if (mode === 'static' && project.staticRoot) {
    lines.push(`\t\troot * ${project.staticRoot}`);
    if (project.spaFallback) {
      lines.push('\t\ttry_files {path} /index.html');
    }
    lines.push('\t\tfile_server');
  }

  lines.push(
    '\t}',
    '\thandle {',
    '\t\trespond "Forbidden" 403',
    '\t}',
    '}',
    '',
  );
  return lines.join('\n');
}

export function renderProjectNginxConf(
  project: ProjectMeta,
  station: StationMeta,
): string | null {
  const mode = resolveEffectiveMode(project);
  if (mode === 'external' || !project.subdomain) return null;

  const domain = `${project.subdomain}.${station.baseDomain}`;
  const enabled = project.enabled !== false;
  const maxBody = project.maxBodySize || '50m';

  const lines: string[] = [
    `${MANAGED_HEADER} — DO NOT EDIT MANUALLY`,
    `# Project : ${project.name.replace(/[\r\n]/g, ' ')} (${project.id})`,
    `# Domain  : https://${domain}`,
    `# Mode    : ${mode}${enabled ? '' : ' [PAUSED]'}`,
    '',
    'server {',
    '    listen 80;',
    '    listen [::]:80;',
    `    server_name ${domain};`,
    '    return 301 https://$host$request_uri;',
    '}',
    '',
    'server {',
    '    listen 443 ssl;',
    '    listen [::]:443 ssl;',
    `    server_name ${domain};`,
    '',
    `    ssl_certificate     ${station.sslCert};`,
    `    ssl_certificate_key ${station.sslKey};`,
    '',
    `    client_max_body_size ${maxBody};`,
    '',
  ];

  if (!enabled) {
    const safeTitle = escapeHtml(project.name);
    const safeDomain = escapeHtml(domain);
    const html = `<!doctype html><html lang=\\"zh-CN\\"><head><meta charset=\\"utf-8\\"><meta name=\\"viewport\\" content=\\"width=device-width,initial-scale=1\\"><title>503 · ${safeTitle} 已暂停访问</title><style>body{margin:0;height:100vh;display:grid;place-items:center;background:#f8fafc;color:#0f172a;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,PingFang SC,sans-serif}.box{padding:32px 38px;border:1px solid #e2e8f0;border-radius:16px;background:#fff;box-shadow:0 10px 30px rgba(15,23,42,.06);max-width:440px;text-align:center}b{display:block;font-size:16px;margin-bottom:8px;color:#0f172a}p{margin:0;font-size:13.5px;color:#64748b;line-height:1.6}code{font-family:Consolas,monospace;color:#2563eb}</style></head><body><div class=\\"box\\"><b>项目维护暂停中</b><p>域名 <code>${safeDomain}</code> 已在管理后台暂停对外访问，稍后恢复。</p></div></body></html>`;
    lines.push(
      '    location / {',
      '        default_type text/html;',
      '        charset utf-8;',
      `        return 503 "${html}";`,
      '    }',
    );
  } else if (mode === 'proxy' && project.upstream) {
    lines.push(
      '    location / {',
      `        proxy_pass ${project.upstream};`,
      '        proxy_http_version 1.1;',
      '        proxy_set_header Host $host;',
      '        proxy_set_header X-Real-IP $remote_addr;',
      '        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;',
      '        proxy_set_header X-Forwarded-Proto $scheme;',
    );
    if (project.websocket !== false) {
      lines.push(
        '        proxy_set_header Upgrade $http_upgrade;',
        '        proxy_set_header Connection $orbital_connection_upgrade;',
      );
    }
    lines.push(
      '        proxy_read_timeout 300s;',
      '        proxy_send_timeout 300s;',
      '    }',
    );
  } else if (mode === 'static' && project.staticRoot) {
    const fallback = project.spaFallback ? '/index.html' : '=404';
    lines.push(
      `    root ${project.staticRoot};`,
      '    index index.html index.htm;',
      '',
      '    location / {',
      `        try_files $uri $uri/ ${fallback};`,
      '    }',
    );
  }

  lines.push('}', '');
  return lines.join('\n');
}

export function buildGeneratedFiles(
  projects: ProjectMeta[],
  station: StationMeta,
): GeneratedNginxFile[] {
  const useCaddy = isCaddyEngine();
  const files: GeneratedNginxFile[] = useCaddy
    ? []
    : [
        {
          filename: SHARED_MAP_FILE,
          projectId: null,
          projectName: '全局 WebSocket 升级映射',
          domain: `*.${station.baseDomain}`,
          mode: 'shared',
          target: '$orbital_connection_upgrade',
          enabled: true,
          content: renderSharedMapConf(),
        },
      ];

  for (const p of projects) {
    if (p.managedByStation === false) continue;
    const content = useCaddy
      ? renderProjectCaddyConf(p, station)
      : renderProjectNginxConf(p, station);
    if (!content || !p.subdomain) continue;
    const mode = resolveEffectiveMode(p);
    const ext = useCaddy ? 'caddy' : 'conf';
    files.push({
      filename: `orbital-${p.id}.${ext}`,
      projectId: p.id,
      projectName: p.name,
      domain: `${p.subdomain}.${station.baseDomain}`,
      mode,
      target: mode === 'proxy' ? (p.upstream ?? '—') : (p.staticRoot ?? '—'),
      enabled: p.enabled !== false,
      content,
    });
  }

  return files;
}

function isManagedFile(filePath: string, filename: string): boolean {
  if (filename === SHARED_MAP_FILE) return true;
  if (
    !filename.startsWith('orbital-') ||
    (!filename.endsWith('.conf') && !filename.endsWith('.caddy'))
  ) {
    return false;
  }
  try {
    const head = fs.readFileSync(filePath, 'utf8').slice(0, 120);
    return head.startsWith(MANAGED_HEADER);
  } catch {
    return false;
  }
}

export async function syncNginxConfigs(
  projects: ProjectMeta[],
  station: StationMeta,
): Promise<{
  ok: boolean;
  sitesDir: string;
  managedCount: number;
  reloadMessage: string | null;
}> {
  const sitesDir = getNginxSitesDir();
  fs.mkdirSync(sitesDir, { recursive: true });

  const snapshot = new Map<string, string>();
  for (const name of fs.readdirSync(sitesDir)) {
    const full = path.join(sitesDir, name);
    if (fs.statSync(full).isFile() && isManagedFile(full, name)) {
      snapshot.set(name, fs.readFileSync(full, 'utf8'));
    }
  }

  const generated = buildGeneratedFiles(projects, station);
  const desiredNames = new Set(generated.map((f) => f.filename));

  for (const file of generated) {
    fs.writeFileSync(path.join(sitesDir, file.filename), file.content, 'utf8');
  }
  for (const oldName of snapshot.keys()) {
    if (!desiredNames.has(oldName)) {
      try {
        fs.unlinkSync(path.join(sitesDir, oldName));
      } catch {
        /* ignore */
      }
    }
  }

  const nowIso = new Date().toISOString();
  fs.writeFileSync(path.join(sitesDir, STAMP_FILE), `${nowIso}\n`, 'utf8');

  const managedCount = generated.filter((f) => f.projectId !== null).length;
  const serverCfg = loadServerConnection();

  try {
    // 1. 若通过远程 SSH 连接另一台服务器，推送配置文件并执行远端热重载
    if (serverCfg.mode === 'ssh') {
      const remoteMsg = await pushManagedConfigsToRemote(generated);
      lastSyncState = {
        at: nowIso,
        reloadOk: true,
        reloadMessage: remoteMsg ?? '已同步至远程服务器',
      };
      return {
        ok: true,
        sitesDir: serverCfg.remoteSitesDir || sitesDir,
        managedCount,
        reloadMessage: lastSyncState.reloadMessage,
      };
    }

    // 2. 若在服务器本机或容器内运行且配置了自定义重载命令
    const reloadCmd = getReloadCmd();
    if (reloadCmd) {
      const { stdout, stderr } = await execAsync(reloadCmd, { timeout: 10_000 });
      const msg = (stdout || stderr || '配置校验并重载成功').trim();
      lastSyncState = {
        at: nowIso,
        reloadOk: true,
        reloadMessage: msg || '配置校验并重载成功',
      };
      return { ok: true, sitesDir, managedCount, reloadMessage: lastSyncState.reloadMessage };
    }

    lastSyncState = {
      at: nowIso,
      reloadOk: true,
      reloadMessage:
        serverCfg.mode === 'local'
          ? '子域名路由已写入挂载目录并触发宿主机自动热重载'
          : '配置已生成（连接服务器后将自动推送并热重载）',
    };
    return { ok: true, sitesDir, managedCount, reloadMessage: lastSyncState.reloadMessage };
  } catch (err) {
    for (const file of generated) {
      if (!snapshot.has(file.filename)) {
        try {
          fs.unlinkSync(path.join(sitesDir, file.filename));
        } catch {
          /* ignore */
        }
      }
    }
    for (const [oldName, oldContent] of snapshot.entries()) {
      fs.writeFileSync(path.join(sitesDir, oldName), oldContent, 'utf8');
    }

    const detail =
      (err as { stderr?: string; message?: string })?.stderr?.trim() ||
      (err instanceof Error ? err.message : 'Nginx 重载失败');
    lastSyncState = {
      at: nowIso,
      reloadOk: false,
      reloadMessage: detail,
    };
    throw new Error(`Nginx 校验/重载失败（已自动回滚）：${detail}`);
  }
}

export function getNginxSyncSummary(projects: ProjectMeta[]): NginxSyncSummary {
  const serverCfg = loadServerConnection();
  const sitesDir =
    serverCfg.mode !== 'none' ? serverCfg.remoteSitesDir : getNginxSitesDir();
  const managedCount = projects.filter(
    (p) =>
      resolveEffectiveMode(p) !== 'external' &&
      Boolean(p.subdomain) &&
      p.managedByStation !== false,
  ).length;

  let syncedAt = lastSyncState.at;
  if (!syncedAt) {
    try {
      const stampPath = path.join(getNginxSitesDir(), STAMP_FILE);
      if (fs.existsSync(stampPath)) {
        syncedAt = fs.readFileSync(stampPath, 'utf8').trim() || null;
      }
    } catch {
      /* ignore */
    }
  }

  return {
    sitesDir,
    managedCount,
    reloadConfigured: serverCfg.mode !== 'none' || Boolean(getReloadCmd()),
    lastSyncedAt: syncedAt,
    lastReloadOk: lastSyncState.reloadOk,
    lastReloadMessage: lastSyncState.reloadMessage,
  };
}

export function renderHostBootstrapNginxConf(station: StationMeta): string {
  const sitesDir =
    process.platform === 'win32' ? '/etc/nginx/zzg-sites' : getNginxSitesDir();
  return [
    '# 1. 将本文件保存至服务器 /etc/nginx/conf.d/zzg-orbital-station.conf',
    `# 2. 创建子站点目录：sudo mkdir -p ${sitesDir}`,
    '# 3. 校验并重载：sudo nginx -t && sudo systemctl reload nginx',
    '',
    `include ${sitesDir}/*.conf;`,
    '',
    'server {',
    '    listen 80;',
    '    listen [::]:80;',
    `    server_name ${station.baseDomain};`,
    '    return 301 https://$host$request_uri;',
    '}',
    '',
    'server {',
    '    listen 443 ssl;',
    '    listen [::]:443 ssl;',
    `    server_name ${station.baseDomain};`,
    '',
    `    ssl_certificate     ${station.sslCert};`,
    `    ssl_certificate_key ${station.sslKey};`,
    '',
    '    location / {',
    '        proxy_pass http://127.0.0.1:3000;',
    '        proxy_http_version 1.1;',
    '        proxy_set_header Host $host;',
    '        proxy_set_header X-Real-IP $remote_addr;',
    '        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;',
    '        proxy_set_header X-Forwarded-Proto $scheme;',
    '    }',
    '}',
    '',
  ].join('\n');
}
