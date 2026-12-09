import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { performance } from 'node:perf_hooks';
import {
  getNginxSitesDir,
  getNginxSyncSummary,
  resolveEffectiveMode,
  syncNginxConfigs,
} from './nginx';
import {
  fetchRemoteSnapshot,
  findUnboundContainerPorts,
  getPublicServerConnection,
  matchContainerForUpstream,
} from './server-bridge';
import type {
  DockerContainerInfo,
  Health,
  ProjectMeta,
  ProjectState,
  StationMeta,
  StatusPayload,
  SystemLoad,
} from './types';

const PROBE_TIMEOUT = Number(process.env.PROBE_TIMEOUT ?? 6500);
const PROJECTS_FILE =
  process.env.PROJECTS_FILE ?? path.join(process.cwd(), 'projects.json');

const RESULT_TTL = 8_000;
const CERT_TTL = 30 * 60 * 1000;

type Cache<T> = { value: T; at: number };
type CertInfo = { days: number | null; issuer: string | null };

let resultCache: Cache<StatusPayload> | null = null;
let projectsCache: Cache<ProjectsFile> | null = null;
const certCache = new Map<string, Cache<CertInfo>>();
let bootstrappedSync = false;

export interface ProjectsFile {
  station: StationMeta;
  projects: ProjectMeta[];
}

export function isDemo(): boolean {
  return process.env.DEMO === '1' || process.env.DEMO === 'true';
}

export function invalidateStatusCache(): void {
  projectsCache = null;
  resultCache = null;
}

export function defaultStationMeta(): StationMeta {
  const baseDomain = (process.env.BASE_DOMAIN || 'zzg.zhili-edu.com')
    .trim()
    .toLowerCase();
  return {
    name: '我的项目空间站',
    subtitle: `${baseDomain} 可视化管理控制台`,
    version: 'v3.0',
    commander: '管理员',
    baseDomain,
    sslCert:
      process.env.NGINX_SSL_CERT?.trim() ||
      `/etc/nginx/ssl/${baseDomain}/fullchain.pem`,
    sslKey:
      process.env.NGINX_SSL_KEY?.trim() ||
      `/etc/nginx/ssl/${baseDomain}/privkey.pem`,
  };
}

export function loadProjects(): ProjectsFile {
  if (projectsCache && Date.now() - projectsCache.at < 3_000) {
    return projectsCache.value;
  }
  const raw = fs.readFileSync(PROJECTS_FILE, 'utf8');
  const parsed = JSON.parse(raw) as {
    station?: Partial<StationMeta>;
    projects?: ProjectMeta[];
  };
  if (!Array.isArray(parsed.projects)) {
    throw new Error('projects.json 里缺少 projects 数组');
  }

  const defaults = defaultStationMeta();
  const station: StationMeta = {
    ...defaults,
    ...(parsed.station ?? {}),
    baseDomain: (parsed.station?.baseDomain || defaults.baseDomain)
      .trim()
      .toLowerCase(),
    sslCert: (parsed.station?.sslCert || defaults.sslCert).trim(),
    sslKey: (parsed.station?.sslKey || defaults.sslKey).trim(),
  };

  const suffix = `.${station.baseDomain}`;

  const projects = parsed.projects
    .filter((p) => p && (typeof p.url === 'string' || typeof p.subdomain === 'string'))
    .map((p, i) => {
      const mode = resolveEffectiveMode(p);
      let subdomain = p.subdomain?.trim().toLowerCase() || undefined;
      if (!subdomain && p.url) {
        try {
          const h = new URL(p.url).hostname.toLowerCase();
          if (h.endsWith(suffix)) {
            subdomain = h.slice(0, -suffix.length);
          }
        } catch {
          /* ignore */
        }
      }
      const url =
        subdomain && (mode !== 'external' || !p.url)
          ? `https://${subdomain}.${station.baseDomain}`
          : (p.url ?? '').trim();

      return {
        ...p,
        id: p.id || subdomain || `project-${i + 1}`,
        name: p.name || subdomain || p.id || `项目 ${i + 1}`,
        via: p.via || subdomain || p.id || `project-${i + 1}`,
        url,
        mode,
        subdomain,
        enabled: p.enabled !== false,
      };
    })
    .filter((p) => p.url !== '');

  const normalized: ProjectsFile = { station, projects };
  projectsCache = { value: normalized, at: Date.now() };
  return normalized;
}

export function writeProjectsFileOnly(next: ProjectsFile): void {
  fs.writeFileSync(PROJECTS_FILE, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  invalidateStatusCache();
}

export async function saveProjectsAndSync(next: ProjectsFile): Promise<{
  sitesDir: string;
  managedCount: number;
  reloadMessage: string | null;
}> {
  let previousRaw: string | null = null;
  try {
    if (fs.existsSync(PROJECTS_FILE)) {
      previousRaw = fs.readFileSync(PROJECTS_FILE, 'utf8');
    }
  } catch {
    previousRaw = null;
  }

  writeProjectsFileOnly(next);

  try {
    const syncRes = await syncNginxConfigs(next.projects, next.station);
    invalidateStatusCache();
    return syncRes;
  } catch (err) {
    if (previousRaw !== null) {
      try {
        fs.writeFileSync(PROJECTS_FILE, previousRaw, 'utf8');
      } catch {
        /* ignore */
      }
    }
    invalidateStatusCache();
    throw err;
  }
}

/* ------------------------------------------------------------------ */
/* 本机负载回退（当未连接远端服务器时使用）                            */
/* ------------------------------------------------------------------ */

let prevTimes = os.cpus().map((c) => ({ ...c.times }));

function cpuPercent(): number | null {
  const cur = os.cpus().map((c) => ({ ...c.times }));
  let idle = 0;
  let total = 0;
  for (let i = 0; i < cur.length; i++) {
    const a = prevTimes[i] ?? cur[i];
    const b = cur[i];
    const dIdle = b.idle - a.idle;
    const dTotal =
      b.user - a.user + (b.nice - a.nice) + (b.sys - a.sys) + dIdle + (b.irq - a.irq);
    idle += dIdle;
    total += dTotal;
  }
  prevTimes = cur;
  if (total <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((1 - idle / total) * 100)));
}

function diskPercent(): number | null {
  try {
    const statfs = (
      fs as unknown as { statfsSync?: (p: string) => Record<string, number> }
    ).statfsSync;
    if (typeof statfs !== 'function') return null;
    const s = statfs('/');
    const total = Number(s.blocks);
    const free = Number(s.bfree);
    if (!total) return null;
    return Math.round(((total - free) / total) * 100);
  } catch {
    return null;
  }
}

function readLocalSystem(): SystemLoad {
  const totalMem = os.totalmem();
  const memPct = totalMem
    ? Math.round(((totalMem - os.freemem()) / totalMem) * 100)
    : null;
  const load1 = os.loadavg()[0];
  return {
    cpu: cpuPercent(),
    mem: memPct,
    disk: diskPercent(),
    cores: os.cpus().length,
    uptime: Math.round(os.uptime()),
    load1: Number.isFinite(load1) && load1 > 0 ? Number(load1.toFixed(2)) : null,
    hostname: os.hostname(),
    source: 'local-host',
    nginxActive: null,
  };
}

/* ------------------------------------------------------------------ */
/* TLS 证书检测                                                        */
/* ------------------------------------------------------------------ */

function certInfoFor(hostname: string): Promise<CertInfo> {
  const hit = certCache.get(hostname);
  if (hit && Date.now() - hit.at < CERT_TTL) return Promise.resolve(hit.value);

  return new Promise((resolve) => {
    let settled = false;
    const done = (value: CertInfo) => {
      if (settled) return;
      settled = true;
      if (value.days !== null) certCache.set(hostname, { value, at: Date.now() });
      resolve(value);
    };

    const socket = tls.connect(
      {
        host: hostname,
        port: 443,
        servername: hostname,
        rejectUnauthorized: false,
        timeout: 5000,
      },
      () => {
        try {
          const cert = socket.getPeerCertificate();
          socket.end();
          if (!cert?.valid_to) return done({ days: null, issuer: null });
          const ms = new Date(cert.valid_to).getTime() - Date.now();
          const days = Number.isFinite(ms) ? Math.floor(ms / 86_400_000) : null;
          const issuerRaw = cert.issuer?.O || cert.issuer?.CN || null;
          const issuer = Array.isArray(issuerRaw) ? issuerRaw[0] : issuerRaw;
          done({ days, issuer: issuer ?? null });
        } catch {
          done({ days: null, issuer: null });
        }
      },
    );
    socket.on('error', () => done({ days: null, issuer: null }));
    socket.on('timeout', () => {
      socket.destroy();
      done({ days: null, issuer: null });
    });
  });
}

/* ------------------------------------------------------------------ */
/* 真实 HTTP 探活 + 网页标题提取                                       */
/* ------------------------------------------------------------------ */

function describeError(err: unknown): string {
  const cause = (err as { cause?: { code?: string } })?.cause;
  const code = cause?.code ?? (err as { code?: string })?.code;
  const name = (err as { name?: string })?.name;
  switch (code) {
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return '域名尚未解析 (DNS 未找到)';
    case 'ECONNREFUSED':
      return '端口拒绝连接';
    case 'ECONNRESET':
      return '连接被重置';
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return '网络不可达 (可能仅限办公内网访问)';
    case 'CERT_HAS_EXPIRED':
      return 'HTTPS 证书已过期';
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
    case 'DEPTH_ZERO_SELF_SIGNED_CERT':
    case 'SELF_SIGNED_CERT_IN_CHAIN':
      return '自签名或内网证书不受当前设备信任';
    case 'ETIMEDOUT':
      return '连接超时';
  }
  if (name === 'TimeoutError' || name === 'AbortError') return '访问响应超时';
  return '无法建立连接';
}

async function readHtmlMeta(
  res: Response,
  baseUrl: string,
): Promise<{ title: string | null; favicon: string | null }> {
  let defaultFavicon: string | null = null;
  try {
    const u = new URL(baseUrl);
    defaultFavicon = `${u.origin}/favicon.ico`;
  } catch {
    defaultFavicon = null;
  }

  const ct = res.headers.get('content-type') ?? '';
  if (!ct.includes('text/html') || !res.body) {
    try {
      await res.body?.cancel();
    } catch {
      /* ignore */
    }
    return { title: null, favicon: defaultFavicon };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let chunkText = '';
  try {
    while (chunkText.length < 24_576) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      chunkText += decoder.decode(value, { stream: true });
      if (/<\/head>/i.test(chunkText)) break;
    }
  } catch {
    /* ignore */
  } finally {
    await reader.cancel().catch(() => null);
  }

  const titleMatch = chunkText.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch?.[1]
    ? titleMatch[1].replace(/\s+/g, ' ').trim().slice(0, 80) || null
    : null;

  let favicon = defaultFavicon;
  const linkTags = chunkText.match(/<link\b[^>]*>/gi) ?? [];
  for (const tag of linkTags) {
    if (!/\brel=["'][^"']*(?:icon|apple-touch-icon)[^"']*["']/i.test(tag)) continue;
    const hrefMatch = tag.match(/\bhref=["']([^"']+)["']/i);
    if (hrefMatch?.[1]) {
      try {
        favicon = new URL(hrefMatch[1].trim(), baseUrl).toString();
        break;
      } catch {
        /* keep fallback */
      }
    }
  }

  return { title, favicon };
}

async function probe(
  meta: ProjectMeta,
  containers: DockerContainerInfo[],
): Promise<ProjectState> {
  const container =
    (meta.containerName
      ? containers.find((c) => c.name === meta.containerName) ?? null
      : null) ?? matchContainerForUpstream(meta.upstream, containers);

  const enrichedMeta: ProjectMeta = {
    ...meta,
    containerName: container?.name ?? meta.containerName,
    projectDir:
      meta.projectDir ?? container?.workingDir ?? meta.staticRoot ?? undefined,
  };

  if (meta.enabled === false && resolveEffectiveMode(meta) !== 'external') {
    return {
      ...enrichedMeta,
      health: 'idle',
      code: 503,
      latency: null,
      error: '已手动停用对外访问',
      certDays: null,
      certIssuer: null,
      pageTitle: null,
      favicon: null,
      container,
    };
  }

  const base: ProjectState = {
    ...enrichedMeta,
    health: 'fault',
    code: null,
    latency: null,
    error: null,
    certDays: null,
    certIssuer: null,
    pageTitle: null,
    favicon: null,
    container,
  };

  let hostname = '';
  try {
    hostname = new URL(meta.url).hostname;
  } catch {
    return { ...base, error: 'URL 地址格式无效' };
  }

  const certPromise = meta.url.startsWith('https:')
    ? certInfoFor(hostname)
    : Promise.resolve({ days: null, issuer: null });

  const started = performance.now();
  let code: number | null = null;
  let error: string | null = null;
  let latency: number | null = null;
  let pageTitle: string | null = null;
  let favicon: string | null = null;

  try {
    const res = await fetch(meta.url, {
      method: 'GET',
      redirect: 'follow',
      cache: 'no-store',
      signal: AbortSignal.timeout(PROBE_TIMEOUT),
      headers: { 'user-agent': 'zzg-station-monitor/3.0' },
    });
    latency = Math.round(performance.now() - started);
    code = res.status;
    const htmlMeta = await readHtmlMeta(res, meta.url);
    pageTitle = htmlMeta.title;
    favicon = htmlMeta.favicon;
  } catch (err) {
    latency = Math.round(performance.now() - started);
    error = describeError(err);
  }

  let health: Health;
  if (error) {
    health = 'fault';
  } else if (code !== null && code >= 500) {
    health = 'fault';
    error = `服务器返回 HTTP ${code}`;
  } else if (code === 401 || code === 403) {
    health = 'idle';
    error = `在线 (需登录或限制访问 HTTP ${code})`;
  } else if (code !== null && code >= 400) {
    health = 'fault';
    error = `HTTP ${code}`;
  } else {
    health = 'ok';
  }

  const cert = await certPromise;
  return {
    ...base,
    health,
    code,
    latency,
    error,
    certDays: cert.days,
    certIssuer: cert.issuer,
    pageTitle,
    favicon,
  };
}

async function ensureInitialNginxSync(config: ProjectsFile): Promise<void> {
  if (bootstrappedSync) return;
  bootstrappedSync = true;
  try {
    const stamp = path.join(getNginxSitesDir(), '.orbital-sync-stamp');
    if (!fs.existsSync(stamp)) {
      await syncNginxConfigs(config.projects, config.station);
    }
  } catch {
    /* ignore initial sync error */
  }
}

export async function getStatus(forceRefresh = false): Promise<StatusPayload> {
  const config = loadProjects();
  await ensureInitialNginxSync(config);

  if (!forceRefresh && resultCache && Date.now() - resultCache.at < RESULT_TTL) {
    return resultCache.value;
  }

  const remoteSnap = await fetchRemoteSnapshot();
  const projects = await Promise.all(
    config.projects.map((p) => probe(p, remoteSnap.containers)),
  );

  const payload: StatusPayload = {
    at: new Date().toISOString(),
    demo: isDemo(),
    station: config.station,
    system: remoteSnap.system ?? readLocalSystem(),
    nginx: getNginxSyncSummary(config.projects),
    server: getPublicServerConnection(),
    projects,
    unboundPorts: findUnboundContainerPorts(config.projects, remoteSnap.containers),
  };
  resultCache = { value: payload, at: Date.now() };
  return payload;
}

export function projectsFilePath(): string {
  return PROJECTS_FILE;
}
