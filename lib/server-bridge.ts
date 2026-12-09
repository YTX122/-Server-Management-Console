import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { Client as SshClient } from 'ssh2';
import type {
  DockerContainerInfo,
  ProjectMeta,
  ServerConnectionPublic,
  StationMeta,
  SystemLoad,
  UnboundContainerPort,
} from './types';

const execAsync = promisify(exec);

const SERVER_CONFIG_FILE =
  process.env.SERVER_CONFIG_FILE ??
  path.join(process.cwd(), '.server-connection.json');

export interface ServerConnectionStored {
  mode: 'none' | 'ssh' | 'local';
  host: string;
  port: number;
  username: string;
  authType: 'password' | 'privateKey';
  password?: string;
  privateKey?: string;
  remoteSitesDir: string;
  lastScannedAt?: string | null;
}

interface RemoteSnapshotCache {
  at: number;
  connected: boolean;
  error: string | null;
  system: SystemLoad | null;
  containers: DockerContainerInfo[];
}

let remoteCache: RemoteSnapshotCache | null = null;
const REMOTE_CACHE_TTL = 12_000;

export function invalidateServerCache(): void {
  remoteCache = null;
}

export function loadServerConnection(): ServerConnectionStored {
  const defaultLocal =
    process.platform === 'linux' &&
    (fs.existsSync('/etc/caddy/Caddyfile') ||
      fs.existsSync('/etc/nginx') ||
      fs.existsSync('/var/run/docker.sock'));
  const defaultSitesDir =
    process.platform === 'linux' &&
    fs.existsSync('/etc/caddy/Caddyfile') &&
    !fs.existsSync('/etc/nginx/nginx.conf')
      ? '/etc/caddy/zzg-sites'
      : '/etc/nginx/zzg-sites';
  const fallback: ServerConnectionStored = {
    mode: defaultLocal ? 'local' : 'none',
    host: '192.168.2.147',
    port: 22,
    username: 'root',
    authType: 'password',
    remoteSitesDir: defaultSitesDir,
    lastScannedAt: null,
  };

  try {
    if (!fs.existsSync(SERVER_CONFIG_FILE)) return fallback;
    const raw = JSON.parse(
      fs.readFileSync(SERVER_CONFIG_FILE, 'utf8'),
    ) as Partial<ServerConnectionStored>;
    return {
      ...fallback,
      ...raw,
      port: Number(raw.port) || 22,
      remoteSitesDir: raw.remoteSitesDir?.trim() || '/etc/nginx/zzg-sites',
    };
  } catch {
    return fallback;
  }
}

export function saveServerConnection(next: ServerConnectionStored): void {
  fs.writeFileSync(SERVER_CONFIG_FILE, `${JSON.stringify(next, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  invalidateServerCache();
}

export function getPublicServerConnection(): ServerConnectionPublic {
  const cfg = loadServerConnection();
  const hasCredential =
    cfg.mode === 'local' ||
    (cfg.authType === 'password'
      ? Boolean(cfg.password)
      : Boolean(cfg.privateKey));
  const configured = cfg.mode === 'local' || (cfg.mode === 'ssh' && Boolean(cfg.host) && hasCredential);

  return {
    configured,
    mode: cfg.mode,
    host: cfg.host,
    port: cfg.port,
    username: cfg.username,
    authType: cfg.authType,
    hasCredential,
    remoteSitesDir: cfg.remoteSitesDir,
    connected: remoteCache?.connected ?? (cfg.mode === 'local'),
    lastError: remoteCache?.error ?? null,
    lastScannedAt: cfg.lastScannedAt ?? null,
  };
}

/* ------------------------------------------------------------------ */
/* 底层执行器：支持 SSH 远程服务器 或 Linux 本机直连                  */
/* ------------------------------------------------------------------ */

export async function execOnServer(
  command: string,
  overrideCfg?: ServerConnectionStored,
  timeoutMs = 15_000,
): Promise<{ stdout: string; stderr: string; code: number }> {
  const cfg = overrideCfg ?? loadServerConnection();

  if (cfg.mode === 'local') {
    try {
      const { stdout, stderr } = await execAsync(command, {
        timeout: timeoutMs,
        maxBuffer: 10 * 1024 * 1024,
      });
      return { stdout, stderr, code: 0 };
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string; code?: number; message?: string };
      return {
        stdout: e.stdout ?? '',
        stderr: e.stderr ?? e.message ?? 'Command failed',
        code: typeof e.code === 'number' ? e.code : 1,
      };
    }
  }

  if (cfg.mode !== 'ssh' || !cfg.host) {
    throw new Error('尚未配置服务器 SSH 连接');
  }

  return new Promise((resolve, reject) => {
    const conn = new SshClient();
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        conn.end();
        reject(new Error(`连接服务器 ${cfg.host}:${cfg.port} 超时`));
      }
    }, timeoutMs);

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        conn.end();
      } catch {
        /* ignore */
      }
      fn();
    };

    conn.on('ready', () => {
      conn.exec(command, (err, stream) => {
        if (err) {
          return finish(() => reject(err));
        }
        let stdout = '';
        let stderr = '';
        stream.on('data', (chunk: Buffer) => {
          stdout += chunk.toString('utf8');
        });
        stream.stderr.on('data', (chunk: Buffer) => {
          stderr += chunk.toString('utf8');
        });
        stream.on('close', (code: number | undefined) => {
          finish(() => resolve({ stdout, stderr, code: code ?? 0 }));
        });
      });
    });

    conn.on('error', (err) => {
      finish(() =>
        reject(
          new Error(
            err.message.includes('All configured authentication methods failed')
              ? 'SSH 用户名或密码/私钥认证失败，请检查后重试'
              : `SSH 连接失败：${err.message}`,
          ),
        ),
      );
    });

    conn.connect({
      host: cfg.host.trim(),
      port: cfg.port || 22,
      username: cfg.username.trim() || 'root',
      readyTimeout: 8_000,
      ...(cfg.authType === 'privateKey'
        ? { privateKey: cfg.privateKey }
        : { password: cfg.password }),
    });
  });
}

function shellBase64WriteCmd(remotePath: string, content: string, useSudo: boolean): string {
  const b64 = Buffer.from(content, 'utf8').toString('base64');
  const dir = path.posix.dirname(remotePath);
  const sudo = useSudo ? 'sudo -n ' : '';
  return `${sudo}mkdir -p '${dir}' && printf '%s' '${b64}' | base64 -d | ${sudo}tee '${remotePath}' >/dev/null`;
}

export async function readServerFile(filePath: string): Promise<string | null> {
  if (!/^\/[a-zA-Z0-9._/-]+$/.test(filePath) || filePath.includes('..')) {
    throw new Error('文件路径不合法');
  }
  const res = await execOnServer(
    `cat '${filePath}' 2>/dev/null || sudo -n cat '${filePath}' 2>/dev/null`,
  );
  if (res.code !== 0 && !res.stdout) return null;
  return res.stdout;
}

/* ------------------------------------------------------------------ */
/* Nginx 与 Caddy 配置解析器：自动发现 *.zzg.zhili-edu.com 所有项目    */
/* ------------------------------------------------------------------ */

export interface DiscoveredSite {
  domain: string;
  subdomain: string;
  isRootDomain: boolean;
  mode: 'proxy' | 'static' | 'external';
  upstream?: string;
  staticRoot?: string;
  sslCert?: string;
  sslKey?: string;
  configFile: string;
  managedByStation: boolean;
  rawBlock: string;
}

interface FileChunk {
  file: string;
  body: string;
}

function splitNginxDumpIntoFiles(dump: string): FileChunk[] {
  const chunks: FileChunk[] = [];
  const lines = dump.split(/\r?\n/);
  let currentFile = '/etc/nginx/nginx.conf';
  let buf: string[] = [];

  for (const line of lines) {
    // nginx -T 格式: # configuration file /etc/nginx/conf.d/shipin.conf:
    const m1 = line.match(/^#\s*configuration file\s+(.+?):\s*$/);
    // head -v 格式: ==> /etc/nginx/conf.d/shipin.conf <==
    const m2 = line.match(/^==>\s*(.+?)\s*<==\s*$/);
    if (m1 || m2) {
      if (buf.length > 0) {
        chunks.push({ file: currentFile, body: buf.join('\n') });
        buf = [];
      }
      currentFile = (m1 ? m1[1] : m2![1]).trim();
      continue;
    }
    buf.push(line);
  }
  if (buf.length > 0) {
    chunks.push({ file: currentFile, body: buf.join('\n') });
  }
  return chunks;
}

function extractServerBlocks(text: string): string[] {
  const blocks: string[] = [];
  // 去掉单行注释（保留文件头判断在外部做），避免注释里的花括号干扰配对
  const cleaned = text
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('#')) return '';
      return line;
    })
    .join('\n');

  const re = /\bserver\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(cleaned)) !== null) {
    const start = match.index;
    let depth = 0;
    let end = -1;
    for (let i = start; i < cleaned.length; i++) {
      const ch = cleaned[i];
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    if (end > start) {
      blocks.push(cleaned.slice(start, end));
      re.lastIndex = end;
    }
  }
  return blocks;
}

export function parseNginxDumpForBaseDomain(
  dump: string,
  baseDomain: string,
): {
  sites: DiscoveredSite[];
  detectedSslCert?: string;
  detectedSslKey?: string;
} {
  const targetBase = baseDomain.toLowerCase().trim();
  const suffix = `.${targetBase}`;
  const fileChunks = splitNginxDumpIntoFiles(dump);

  const byDomain = new Map<string, DiscoveredSite>();
  let detectedSslCert: string | undefined;
  let detectedSslKey: string | undefined;

  // 解析 upstream 块映射，例如 upstream shipin_backend { server 127.0.0.1:3000; }
  const upstreamMap = new Map<string, string>();
  for (const chunk of fileChunks) {
    const upRe = /\bupstream\s+([a-zA-Z0-9_-]+)\s*\{([^}]*)\}/g;
    let um: RegExpExecArray | null;
    while ((um = upRe.exec(chunk.body)) !== null) {
      const name = um[1];
      const srv = um[2].match(/\bserver\s+([^\s;]+)\s*;/);
      if (srv?.[1]) {
        upstreamMap.set(name, srv[1]);
      }
    }
  }

  for (const chunk of fileChunks) {
    const managedByStation = chunk.body.includes('# Managed by ORBITAL STATION');
    const blocks = extractServerBlocks(chunk.body);

    for (const block of blocks) {
      const serverNameMatches = [...block.matchAll(/\bserver_name\s+([^;]+);/g)];
      if (!serverNameMatches.length) continue;

      const domains = serverNameMatches
        .flatMap((m) => m[1].trim().split(/\s+/))
        .map((d) => d.toLowerCase().trim())
        .filter(Boolean);

      const sslCertMatch = block.match(/\bssl_certificate\s+([^;\s]+)\s*;/);
      const sslKeyMatch = block.match(/\bssl_certificate_key\s+([^;\s]+)\s*;/);
      const sslCert = sslCertMatch?.[1];
      const sslKey = sslKeyMatch?.[1];

      // 优先从 location / 块拿 proxy_pass，否则取整个 server 块里的第一个 proxy_pass
      let proxyPass: string | undefined;
      const locRootMatch = block.match(/location\s+\/\s*\{([\s\S]*?)\}/);
      const proxySource = locRootMatch ? locRootMatch[1] : block;
      const pm =
        proxySource.match(/\bproxy_pass\s+([^;\s]+)\s*;/) ??
        block.match(/\bproxy_pass\s+([^;\s]+)\s*;/);
      if (pm?.[1]) {
        let rawTarget = pm[1].trim();
        // 如果指向了 upstream 名称（如 http://shipin_backend），还原为真实 IP:端口
        try {
          const u = new URL(rawTarget);
          if (upstreamMap.has(u.hostname)) {
            rawTarget = `${u.protocol}//${upstreamMap.get(u.hostname)}`;
          } else if (u.pathname === '/') {
            rawTarget = `${u.protocol}//${u.host}`;
          }
        } catch {
          /* keep raw */
        }
        proxyPass = rawTarget;
      }

      // 提取静态 root（排除纯 80->443 跳转块）
      const isPureRedirect =
        /\breturn\s+30[1278]\s+https:/i.test(block) && !proxyPass && !sslCert;
      const rootMatch = !isPureRedirect
        ? block.match(/(?:^|\s)root\s+([^;\s]+)\s*;/)
        : null;
      const staticRoot = rootMatch?.[1];

      for (const domain of domains) {
        if (domain.startsWith('*.')) {
          if (domain === `*.${targetBase}` && sslCert && sslKey) {
            detectedSslCert = detectedSslCert ?? sslCert;
            detectedSslKey = detectedSslKey ?? sslKey;
          }
          continue;
        }

        const isRoot = domain === targetBase;
        const isSub = domain.endsWith(suffix);
        if (!isRoot && !isSub) continue;

        const sub = isRoot ? '' : domain.slice(0, -suffix.length);
        // 仅跳过多级泛子域名之外的不合法空值
        if (!isRoot && !sub) continue;

        if (sslCert && sslKey) {
          detectedSslCert = detectedSslCert ?? sslCert;
          detectedSslKey = detectedSslKey ?? sslKey;
        }

        const mode: 'proxy' | 'static' | 'external' = proxyPass
          ? 'proxy'
          : staticRoot
            ? 'static'
            : 'external';

        const candidate: DiscoveredSite = {
          domain,
          subdomain: sub,
          isRootDomain: isRoot,
          mode,
          upstream: proxyPass,
          staticRoot,
          sslCert,
          sslKey,
          configFile: chunk.file,
          managedByStation,
          rawBlock: block,
        };

        // 如果同一个域名同时有 80 跳转块和 443 真实业务块，保留带 proxy/static/ssl 的业务块！
        const prev = byDomain.get(domain);
        if (
          !prev ||
          (prev.mode === 'external' && candidate.mode !== 'external') ||
          (!prev.sslCert && Boolean(candidate.sslCert))
        ) {
          byDomain.set(domain, candidate);
        }
      }
    }
  }

  return {
    sites: [...byDomain.values()],
    detectedSslCert,
    detectedSslKey,
  };
}

/* ------------------------------------------------------------------ */
/* Docker 容器与宿主机实时指标采集                                     */
/* ------------------------------------------------------------------ */

const DOCKER_SOCK = '/var/run/docker.sock';

function dockerSocketRequest(
  method: 'GET' | 'POST',
  apiPath: string,
  timeoutMs = 8_000,
): Promise<{ statusCode: number; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { socketPath: DOCKER_SOCK, path: apiPath, method, timeout: timeoutMs },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({ statusCode: res.statusCode ?? 500, body: Buffer.concat(chunks) }),
        );
      },
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Docker socket request timed out'));
    });
    req.end();
  });
}

async function listContainersViaLocalSocket(): Promise<DockerContainerInfo[] | null> {
  if (process.platform !== 'linux' || !fs.existsSync(DOCKER_SOCK)) return null;
  try {
    const res = await dockerSocketRequest('GET', '/containers/json?all=1');
    if (res.statusCode !== 200) return null;
    const arr = JSON.parse(res.body.toString('utf8')) as Array<{
      Id?: string;
      Names?: string[];
      Image?: string;
      State?: string;
      Status?: string;
      Ports?: Array<{ IP?: string; PrivatePort?: number; PublicPort?: number; Type?: string }>;
      Labels?: Record<string, string>;
    }>;
    return arr.map((item) => {
      const portsStr = (item.Ports ?? [])
        .map((p) =>
          p.PublicPort
            ? `${p.IP || '0.0.0.0'}:${p.PublicPort}->${p.PrivatePort}/${p.Type || 'tcp'}`
            : `${p.PrivatePort}/${p.Type || 'tcp'}`,
        )
        .join(', ');
      return {
        id: (item.Id ?? '').slice(0, 12),
        name: (item.Names?.[0] ?? '').replace(/^\//, ''),
        image: item.Image ?? '',
        state: item.State ?? '',
        status: item.Status ?? '',
        ports: portsStr,
        composeProject: item.Labels?.['com.docker.compose.project'],
        workingDir: item.Labels?.['com.docker.compose.project.working_dir'],
      };
    });
  } catch {
    return null;
  }
}

function stripDockerMultiplexHeaders(buf: Buffer): string {
  // Docker Engine multiplexed stream: [streamType(1), 0, 0, 0, sizeBE(4), payload...]
  let offset = 0;
  const parts: string[] = [];
  while (offset + 8 <= buf.length) {
    const type = buf[offset];
    if (type !== 0 && type !== 1 && type !== 2) {
      return buf.toString('utf8');
    }
    const size = buf.readUInt32BE(offset + 4);
    if (offset + 8 + size > buf.length) break;
    parts.push(buf.subarray(offset + 8, offset + 8 + size).toString('utf8'));
    offset += 8 + size;
  }
  return parts.length > 0 ? parts.join('') : buf.toString('utf8');
}

function parsePublishedPortMap(portsStr: string): Array<{ hostPort: number; containerPort: number }> {
  const results: Array<{ hostPort: number; containerPort: number }> = [];
  if (!portsStr) return results;
  // 示例: "127.0.0.1:3000->3000/tcp, 0.0.0.0:8080->80/tcp"
  const re = /(?:\d+\.\d+\.\d+\.\d+|\[::\]|:::?):(\d+)->(\d+)\/tcp/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(portsStr)) !== null) {
    results.push({ hostPort: Number(m[1]), containerPort: Number(m[2]) });
  }
  return results;
}

function extractLabel(labelsStr: string, key: string): string | undefined {
  if (!labelsStr) return undefined;
  for (const part of labelsStr.split(',')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === key) {
      return part.slice(eq + 1).trim();
    }
  }
  return undefined;
}

export async function fetchRemoteSnapshot(
  overrideCfg?: ServerConnectionStored,
  force = false,
): Promise<{
  connected: boolean;
  error: string | null;
  system: SystemLoad | null;
  containers: DockerContainerInfo[];
}> {
  const cfg = overrideCfg ?? loadServerConnection();
  if (cfg.mode === 'none') {
    return { connected: false, error: null, system: null, containers: [] };
  }
  if (!force && !overrideCfg && remoteCache && Date.now() - remoteCache.at < REMOTE_CACHE_TTL) {
    return {
      connected: remoteCache.connected,
      error: remoteCache.error,
      system: remoteCache.system,
      containers: remoteCache.containers,
    };
  }

  const probeScript = [
    'echo "---HOST---"',
    'hostname 2>/dev/null || echo unknown',
    'echo "---CORES---"',
    'nproc 2>/dev/null || echo 1',
    'echo "---LOAD---"',
    'cat /proc/loadavg 2>/dev/null || echo ""',
    'echo "---CPU---"',
    'awk \'/^cpu /{print $2,$3,$4,$5,$6,$7,$8}\' /proc/stat 2>/dev/null; sleep 0.25; awk \'/^cpu /{print $2,$3,$4,$5,$6,$7,$8}\' /proc/stat 2>/dev/null',
    'echo "---UPTIME---"',
    'cat /proc/uptime 2>/dev/null || echo ""',
    'echo "---MEM---"',
    'awk \'/^MemTotal:/{t=$2} /^MemAvailable:/{a=$2} END{if(t>0) printf "%.0f %.2f %.2f\\n", ((t-a)/t)*100, (t-a)/1048576, t/1048576}\' /proc/meminfo 2>/dev/null',
    'echo "---DISK---"',
    'df -kP / 2>/dev/null | awk \'NR==2{printf "%s %.1f %.1f\\n", $5, $3/1048576, $2/1048576}\'',
    'echo "---NGINX---"',
    '(systemctl is-active nginx 2>/dev/null || (pgrep -x nginx >/dev/null && echo active)) || echo inactive',
    'echo "---DOCKER---"',
    '(docker ps -a --format "{{json .}}" 2>/dev/null || sudo -n docker ps -a --format "{{json .}}" 2>/dev/null) || true',
  ].join('; ');

  try {
    const { stdout } = await execOnServer(probeScript, cfg, 12_000);
    const section = (tag: string, nextTag?: string): string => {
      const startMarker = `---${tag}---`;
      const s = stdout.indexOf(startMarker);
      if (s === -1) return '';
      const contentStart = s + startMarker.length;
      const e = nextTag ? stdout.indexOf(`---${nextTag}---`, contentStart) : stdout.length;
      return stdout.slice(contentStart, e === -1 ? stdout.length : e).trim();
    };

    const hostname = section('HOST', 'CORES') || null;
    const cores = Math.max(1, Number(section('CORES', 'LOAD')) || 1);
    const load1Raw = Number(section('LOAD', 'CPU').split(/\s+/)[0]);
    const load1 = Number.isFinite(load1Raw) ? Number(load1Raw.toFixed(2)) : null;

    // 基于 /proc/stat 两次采样计算与 Proxmox 一致的真实瞬时 CPU 利用率
    let cpu: number | null = null;
    const cpuLines = section('CPU', 'UPTIME').split(/\r?\n/).filter(Boolean);
    if (cpuLines.length >= 2) {
      const s1 = cpuLines[0].trim().split(/\s+/).map(Number);
      const s2 = cpuLines[1].trim().split(/\s+/).map(Number);
      const tot1 = s1.reduce((a, b) => a + b, 0);
      const tot2 = s2.reduce((a, b) => a + b, 0);
      const idle1 = (s1[3] ?? 0) + (s1[4] ?? 0);
      const idle2 = (s2[3] ?? 0) + (s2[4] ?? 0);
      const dTot = tot2 - tot1;
      const dIdle = idle2 - idle1;
      if (dTot > 0) {
        cpu = Math.min(100, Math.max(0, Math.round(((dTot - dIdle) / dTot) * 100)));
      }
    }
    if (cpu === null && load1 !== null) {
      cpu = Math.min(100, Math.max(0, Math.round((load1 / cores) * 100)));
    }

    const uptimeSec = Number(section('UPTIME', 'MEM').split(/\s+/)[0]);
    const uptime = Number.isFinite(uptimeSec) && uptimeSec > 0 ? Math.round(uptimeSec) : null;

    // 基于 /proc/meminfo，彻底不受服务器中英文 Locale 影响
    const memTokens = section('MEM', 'DISK').split(/\s+/);
    let mem: number | null = null;
    let memDetail: string | null = null;
    if (memTokens.length >= 3 && Number.isFinite(Number(memTokens[0]))) {
      mem = Math.min(100, Math.max(0, Number(memTokens[0])));
      memDetail = `${memTokens[1]} / ${memTokens[2]} GiB`;
    }

    const diskTokens = section('DISK', 'NGINX').split(/\s+/);
    const diskPctStr = (diskTokens[0] ?? '').replace('%', '');
    const disk =
      diskPctStr !== '' && Number.isFinite(Number(diskPctStr))
        ? Number(diskPctStr)
        : null;
    const diskDetail =
      diskTokens.length >= 3 ? `${diskTokens[1]} / ${diskTokens[2]} GiB` : null;

    const nginxState = section('NGINX', 'DOCKER');
    const nginxActive = nginxState.includes('active');

    const dockerLines = section('DOCKER')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.startsWith('{') && l.endsWith('}'));

    const containers: DockerContainerInfo[] = [];
    for (const line of dockerLines) {
      try {
        const raw = JSON.parse(line) as Record<string, string>;
        const labels = raw.Labels ?? '';
        containers.push({
          id: raw.ID ?? '',
          name: (raw.Names ?? '').replace(/^\//, ''),
          image: raw.Image ?? '',
          state: raw.State ?? '',
          status: raw.Status ?? '',
          ports: raw.Ports ?? '',
          composeProject: extractLabel(labels, 'com.docker.compose.project'),
          workingDir: extractLabel(labels, 'com.docker.compose.project.working_dir'),
        });
      } catch {
        /* skip malformed line */
      }
    }

    // 若运行在挂载了 /var/run/docker.sock 的容器内（无 docker CLI），直接通过 Unix Socket 读取宿主机容器列表
    if (containers.length === 0 && cfg.mode === 'local') {
      const sockContainers = await listContainersViaLocalSocket();
      if (sockContainers) {
        containers.push(...sockContainers);
      }
    }

    const system: SystemLoad = {
      cpu,
      mem,
      disk,
      memDetail,
      diskDetail,
      cores,
      uptime,
      load1,
      hostname,
      source: 'remote-server',
      nginxActive,
    };

    const snap: RemoteSnapshotCache = {
      at: Date.now(),
      connected: true,
      error: null,
      system,
      containers,
    };
    if (!overrideCfg) remoteCache = snap;
    return snap;
  } catch (err) {
    const message = err instanceof Error ? err.message : '连接服务器失败';
    const failed: RemoteSnapshotCache = {
      at: Date.now(),
      connected: false,
      error: message,
      system: null,
      containers: [],
    };
    if (!overrideCfg) remoteCache = failed;
    return failed;
  }
}

export function matchContainerForUpstream(
  upstream: string | undefined,
  containers: DockerContainerInfo[],
): DockerContainerInfo | null {
  if (!upstream || !containers.length) return null;
  try {
    const u = new URL(upstream);
    const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
    if (!port) return null;
    for (const c of containers) {
      const mappings = parsePublishedPortMap(c.ports);
      if (mappings.some((m) => m.hostPort === port)) {
        return c;
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function findUnboundContainerPorts(
  projects: ProjectMeta[],
  containers: DockerContainerInfo[],
): UnboundContainerPort[] {
  const usedPorts = new Set<number>([80, 443, 22, 3000, 3100, 5432, 6379, 3306, 27017]);
  for (const p of projects) {
    if (p.upstream) {
      try {
        const u = new URL(p.upstream);
        if (u.port) usedPorts.add(Number(u.port));
      } catch {
        /* ignore */
      }
    }
  }

  const unbound: UnboundContainerPort[] = [];
  for (const c of containers) {
    if (c.name === 'orbital-station') continue;
    if (c.state && c.state !== 'running') continue;
    for (const m of parsePublishedPortMap(c.ports)) {
      if (!usedPorts.has(m.hostPort)) {
        usedPorts.add(m.hostPort);
        unbound.push({
          containerName: c.name,
          image: c.image,
          hostPort: m.hostPort,
          containerPort: m.containerPort,
          workingDir: c.workingDir,
        });
      }
    }
  }
  return unbound;
}

/* ------------------------------------------------------------------ */
/* 全量扫描服务器上的 *.zzg.zhili-edu.com 项目（Nginx + Caddy + Docker）*/
/* ------------------------------------------------------------------ */

export async function scanServerProjects(
  baseDomain: string,
  overrideCfg?: ServerConnectionStored,
): Promise<{
  discovered: DiscoveredSite[];
  detectedSslCert?: string;
  detectedSslKey?: string;
  containers: DockerContainerInfo[];
  system: SystemLoad | null;
}> {
  const cfg = overrideCfg ?? loadServerConnection();
  const snap = await fetchRemoteSnapshot(cfg, true);
  if (!snap.connected) {
    throw new Error(snap.error || '无法连接目标服务器');
  }

  const dumpCmd = [
    '(nginx -T 2>/dev/null || sudo -n nginx -T 2>/dev/null || ',
    'find /etc/nginx /www/server/panel/vhost/nginx /usr/local/nginx/conf -maxdepth 3 -type f ',
    '\\( -name "*.conf" -o -path "*/sites-enabled/*" \\) -exec head -n 500 -v {} + 2>/dev/null) || true',
  ].join('');

  const { stdout: nginxDump } = await execOnServer(dumpCmd, cfg, 20_000);
  const parsed = parseNginxDumpForBaseDomain(nginxDump, baseDomain);

  // 额外检查 Caddyfile（支持嵌套花括号块，如 handle @gateway { reverse_proxy ... }）
  const { stdout: caddyDump } = await execOnServer(
    'cat /etc/caddy/Caddyfile /etc/caddy/zzg-sites/*.caddy 2>/dev/null || sudo -n cat /etc/caddy/Caddyfile /etc/caddy/zzg-sites/*.caddy 2>/dev/null || true',
    cfg,
    8_000,
  );
  if (caddyDump.trim()) {
    const suffix = `.${baseDomain.toLowerCase()}`;
    const cleanedCaddy = caddyDump
      .split(/\r?\n/)
      .filter((l) => !l.trim().startsWith('#'))
      .join('\n');

    const headRe = /(?:https?:\/\/)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::\d+)?\s*\{/gi;
    let hm: RegExpExecArray | null;
    while ((hm = headRe.exec(cleanedCaddy)) !== null) {
      const host = hm[1].toLowerCase();
      const braceStart = cleanedCaddy.indexOf('{', hm.index);
      if (braceStart === -1) continue;
      let depth = 0;
      let endIdx = -1;
      for (let i = braceStart; i < cleanedCaddy.length; i++) {
        if (cleanedCaddy[i] === '{') depth++;
        else if (cleanedCaddy[i] === '}') {
          depth--;
          if (depth === 0) {
            endIdx = i + 1;
            break;
          }
        }
      }
      if (endIdx === -1) continue;
      const fullBlock = cleanedCaddy.slice(hm.index, endIdx);
      const body = cleanedCaddy.slice(braceStart + 1, endIdx - 1);
      headRe.lastIndex = endIdx;

      if (host !== baseDomain.toLowerCase() && !host.endsWith(suffix)) continue;
      if (parsed.sites.some((s) => s.domain === host)) continue;

      const rp = body.match(/\breverse_proxy\s+([^\s\n{}]+)/);
      const rt = body.match(/\broot\s+\*\s+([^\s\n{}]+)/);
      const isRoot = host === baseDomain.toLowerCase();
      const sub = isRoot ? '' : host.slice(0, -suffix.length);
      parsed.sites.push({
        domain: host,
        subdomain: sub,
        isRootDomain: isRoot,
        mode: rp ? 'proxy' : rt ? 'static' : 'external',
        upstream: rp
          ? rp[1].startsWith('http')
            ? rp[1]
            : `http://${rp[1]}`
          : undefined,
        staticRoot: rt?.[1],
        configFile: '/etc/caddy/Caddyfile',
        managedByStation: false,
        rawBlock: fullBlock,
      });
    }
  }

  return {
    discovered: parsed.sites,
    detectedSslCert: parsed.detectedSslCert,
    detectedSslKey: parsed.detectedSslKey,
    containers: snap.containers,
    system: snap.system,
  };
}

/* ------------------------------------------------------------------ */
/* 远端服务器 Nginx 写入、修改泛域名前缀与安全回滚                     */
/* ------------------------------------------------------------------ */

async function testAndReloadRemoteNginx(cfg: ServerConnectionStored): Promise<string> {
  const useSudo = cfg.username.trim() !== 'root';
  const sudo = useSudo ? 'sudo -n ' : '';
  const cmd = `${sudo}nginx -t 2>&1 && (${sudo}nginx -s reload 2>&1 || ${sudo}systemctl reload nginx 2>&1)`;
  const res = await execOnServer(cmd, cfg, 12_000);
  if (res.code !== 0) {
    throw new Error((res.stdout + '\n' + res.stderr).trim() || 'nginx -t 校验未通过');
  }
  return '服务器 Nginx 配置已校验通过并热重载生效';
}

/**
 * 将平台托管的所有 generated *.conf 同步到远端服务器的 remoteSitesDir，
 * 并自动确保主配置已 include 该目录，最后执行 nginx -t && reload。
 */
export async function pushManagedConfigsToRemote(
  files: Array<{ filename: string; content: string }>,
): Promise<string | null> {
  const cfg = loadServerConnection();
  if (cfg.mode === 'none') return null;

  const useSudo = cfg.mode === 'ssh' && cfg.username.trim() !== 'root';
  const sudo = useSudo ? 'sudo -n ' : '';
  const dir = cfg.remoteSitesDir || '/etc/nginx/zzg-sites';

  // 备份远端目录当前托管文件，失败时可完整恢复
  const backupDir = `/tmp/orbital-nginx-bak-${Date.now()}`;
  await execOnServer(
    `${sudo}mkdir -p '${dir}' '${backupDir}' && ${sudo}cp -a '${dir}/.' '${backupDir}/' 2>/dev/null || true`,
    cfg,
  );

  try {
    // 清理旧的 orbital-*.conf 再写入最新列表
    await execOnServer(`${sudo}rm -f '${dir}'/orbital-*.conf`, cfg);
    for (const f of files) {
      const fullPath = path.posix.join(dir, f.filename);
      const writeRes = await execOnServer(
        shellBase64WriteCmd(fullPath, f.content, useSudo),
        cfg,
      );
      if (writeRes.code !== 0) {
        throw new Error(`写入服务器文件 ${fullPath} 失败：${writeRes.stderr}`);
      }
    }

    // 检查宿主机 Nginx 是否已 include 该目录；若未 include 且存在 /etc/nginx/conf.d，自动补一条引入文件
    const checkInc = await execOnServer(
      `(${sudo}nginx -T 2>/dev/null || cat /etc/nginx/nginx.conf /etc/nginx/conf.d/*.conf 2>/dev/null) | grep -F '${dir}' || true`,
      cfg,
    );
    if (!checkInc.stdout.trim()) {
      const includeSnippet = `# Managed by ORBITAL STATION\ninclude ${dir}/*.conf;\n`;
      await execOnServer(
        shellBase64WriteCmd(
          '/etc/nginx/conf.d/00-orbital-include.conf',
          includeSnippet,
          useSudo,
        ),
        cfg,
      );
    }

    const msg = await testAndReloadRemoteNginx(cfg);
    await execOnServer(`${sudo}rm -rf '${backupDir}'`, cfg);
    return msg;
  } catch (err) {
    // 自动回滚到修改前状态
    await execOnServer(
      `${sudo}rm -f '${dir}'/orbital-*.conf '${dir}'/00-orbital-map.conf && ${sudo}cp -a '${backupDir}/.' '${dir}/' 2>/dev/null; ${sudo}rm -rf '${backupDir}'`,
      cfg,
    ).catch(() => null);
    throw err;
  }
}

/**
 * 针对从服务器原有 Nginx 扫描发现的非托管站点（如 /etc/nginx/conf.d/shipin.conf）：
 * 支持在界面上直接修改它的泛域名子前缀或转发端口，带自动备份与 nginx -t 失败回滚！
 */
export async function updateExistingRemoteNginxSite(opts: {
  configFile: string;
  oldDomain: string;
  newDomain: string;
  oldUpstream?: string;
  newUpstream?: string;
}): Promise<string | null> {
  const cfg = loadServerConnection();
  if (cfg.mode === 'none') return null;

  const { configFile, oldDomain, newDomain, oldUpstream, newUpstream } = opts;
  if (oldDomain === newDomain && oldUpstream === newUpstream) return null;

  const original = await readServerFile(configFile);
  if (!original) {
    throw new Error(`无法读取服务器配置文件 ${configFile}`);
  }

  let updated = original;
  if (oldDomain !== newDomain) {
    const escapedOld = oldDomain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    updated = updated.replace(new RegExp(`\\b${escapedOld}\\b`, 'gi'), newDomain);
  }
  if (oldUpstream && newUpstream && oldUpstream !== newUpstream) {
    const escapedUp = oldUpstream.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    updated = updated.replace(new RegExp(escapedUp, 'g'), newUpstream);
  }

  if (updated === original) {
    return null;
  }

  const useSudo = cfg.mode === 'ssh' && cfg.username.trim() !== 'root';
  const backupFile = `/var/backups/orbital-nginx/${path.posix.basename(configFile)}.${Date.now()}.bak`;
  await execOnServer(shellBase64WriteCmd(backupFile, original, useSudo), cfg);

  const writeRes = await execOnServer(
    shellBase64WriteCmd(configFile, updated, useSudo),
    cfg,
  );
  if (writeRes.code !== 0) {
    throw new Error(`更新 ${configFile} 失败：${writeRes.stderr}`);
  }

  try {
    return await testAndReloadRemoteNginx(cfg);
  } catch (err) {
    // 校验失败立即恢复原文件
    await execOnServer(shellBase64WriteCmd(configFile, original, useSudo), cfg).catch(
      () => null,
    );
    throw err;
  }
}

/* ------------------------------------------------------------------ */
/* 容器查看日志与一键重启                                              */
/* ------------------------------------------------------------------ */

export async function getServerContainerLogs(
  containerName: string,
  tail = 120,
): Promise<string> {
  if (!/^[a-zA-Z0-9_.-]+$/.test(containerName)) {
    throw new Error('容器名称格式不合法');
  }
  const cfg = loadServerConnection();
  if (cfg.mode === 'local' && process.platform === 'linux' && fs.existsSync(DOCKER_SOCK)) {
    try {
      const res = await dockerSocketRequest(
        'GET',
        `/containers/${encodeURIComponent(containerName)}/logs?stdout=1&stderr=1&tail=${Number(tail) || 120}`,
      );
      if (res.statusCode === 200) {
        return stripDockerMultiplexHeaders(res.body) || '（暂无日志输出）';
      }
    } catch {
      /* fallback to shell */
    }
  }
  const res = await execOnServer(
    `docker logs --tail ${Number(tail) || 120} '${containerName}' 2>&1 || sudo -n docker logs --tail ${Number(tail) || 120} '${containerName}' 2>&1`,
  );
  return res.stdout || res.stderr || '（暂无日志输出）';
}

export async function restartServerContainer(containerName: string): Promise<void> {
  if (!/^[a-zA-Z0-9_.-]+$/.test(containerName)) {
    throw new Error('容器名称格式不合法');
  }
  const cfg = loadServerConnection();
  if (cfg.mode === 'local' && process.platform === 'linux' && fs.existsSync(DOCKER_SOCK)) {
    const sockRes = await dockerSocketRequest(
      'POST',
      `/containers/${encodeURIComponent(containerName)}/restart?t=10`,
      25_000,
    );
    if (sockRes.statusCode === 204 || sockRes.statusCode === 200) {
      invalidateServerCache();
      return;
    }
  }
  const res = await execOnServer(
    `docker restart '${containerName}' 2>&1 || sudo -n docker restart '${containerName}' 2>&1`,
    undefined,
    25_000,
  );
  if (res.code !== 0) {
    throw new Error(`重启容器失败：${res.stderr || res.stdout}`);
  }
  invalidateServerCache();
}

/* ------------------------------------------------------------------ */
/* 公网证书透明度日志 (crt.sh) 辅助发现已签发过的 *.zzg.zhili-edu.com   */
/* ------------------------------------------------------------------ */

export async function discoverSubdomainsFromCtLogs(
  baseDomain: string,
): Promise<string[]> {
  const cleanBase = baseDomain.toLowerCase().trim();
  const suffix = `.${cleanBase}`;
  const subs = new Set<string>();

  const collectHost = (raw: string) => {
    const host = raw.trim().toLowerCase().replace(/^\*\./, '');
    if (host.endsWith(suffix)) {
      const sub = host.slice(0, -suffix.length);
      if (sub && /^[a-z0-9-]+$/.test(sub)) {
        subs.add(sub);
      }
    }
  };

  // 并行查询多个公网证书/DNS 数据源，解决国内网络单一 crt.sh 偶发超时的问题
  const tasks = [
    // 1. crt.sh
    fetch(`https://crt.sh/?q=${encodeURIComponent(`%.${cleanBase}`)}&output=json`, {
      signal: AbortSignal.timeout(7_000),
      headers: { 'user-agent': 'zzg-station/4.0' },
    }).then(async (r) => {
      if (!r.ok) throw new Error(`crt.sh ${r.status}`);
      const rows = (await r.json()) as Array<{ name_value?: string }>;
      for (const row of rows) {
        for (const line of (row.name_value ?? '').split(/\r?\n/)) collectHost(line);
      }
    }),
    // 2. CertSpotter
    fetch(
      `https://api.certspotter.com/v1/issuances?domain=${encodeURIComponent(cleanBase)}&include_subdomains=true&expand=dns_names`,
      {
        signal: AbortSignal.timeout(7_000),
        headers: { 'user-agent': 'zzg-station/4.0' },
      },
    ).then(async (r) => {
      if (!r.ok) throw new Error(`certspotter ${r.status}`);
      const rows = (await r.json()) as Array<{ dns_names?: string[] }>;
      for (const row of rows) {
        for (const name of row.dns_names ?? []) collectHost(name);
      }
    }),
    // 3. HackerTarget hostsearch
    fetch(
      `https://api.hackertarget.com/hostsearch/?q=${encodeURIComponent(cleanBase)}`,
      {
        signal: AbortSignal.timeout(7_000),
        headers: { 'user-agent': 'zzg-station/4.0' },
      },
    ).then(async (r) => {
      if (!r.ok) throw new Error(`hackertarget ${r.status}`);
      const text = await r.text();
      if (text.startsWith('error')) return;
      for (const line of text.split(/\r?\n/)) {
        const host = line.split(',')[0];
        if (host) collectHost(host);
      }
    }),
  ];

  const settled = await Promise.allSettled(tasks);
  const anySucceeded = settled.some((s) => s.status === 'fulfilled');
  if (!anySucceeded && subs.size === 0) {
    throw new Error(
      '公网证书源网络查询超时；若使用泛域名证书建议直接点「打通公司服务器」通过 SSH 扫描服务器 Nginx，可 100% 识别所有子项目',
    );
  }

  return [...subs].sort();
}
