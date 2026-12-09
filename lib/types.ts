export type Health = 'ok' | 'fault' | 'idle';

/**
 * 路由托管模式：
 * - proxy    : Nginx 反向代理（xxx.zzg.zhili-edu.com -> 本机端口/内网地址）
 * - static   : Nginx 静态站点（xxx.zzg.zhili-edu.com -> 服务器静态文件目录）
 * - external : 仅在线监控与跳转，不自动生成子域名 Nginx 配置
 */
export type RouteMode = 'proxy' | 'static' | 'external';

export interface StationMeta {
  name: string;
  subtitle: string;
  version: string;
  commander: string;
  /** 空间站根域名，如 zzg.zhili-edu.com */
  baseDomain: string;
  /** 泛域名证书公钥路径（宿主机 Nginx 视角） */
  sslCert: string;
  /** 泛域名证书私钥路径（宿主机 Nginx 视角） */
  sslKey: string;
}

export interface DockerContainerInfo {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  ports: string;
  composeProject?: string;
  workingDir?: string;
}

export interface ProjectMeta {
  id: string;
  name: string;
  via: string;
  url: string;
  /** 是否为主控台自身或核心入口 */
  hub?: boolean;
  /** 图标类型：gateway | database | users | app | compute | queue | video */
  icon?: string;
  /** 路由托管模式 */
  mode?: RouteMode;
  /** 子域名前缀（不含根域名，如 shipin） */
  subdomain?: string;
  /** 反向代理上游地址，如 http://127.0.0.1:3000 */
  upstream?: string;
  /** 静态文件目录，如 /srv/www/docs */
  staticRoot?: string;
  /** 单页应用 History 路由回退 */
  spaFallback?: boolean;
  /** 是否支持 WebSocket 升级（默认 true） */
  websocket?: boolean;
  /** Nginx 上传请求体上限（默认 50m） */
  maxBodySize?: string;
  /** 是否开启对外访问（false 时返回 503 维护页） */
  enabled?: boolean;
  /** 项目备注说明 */
  note?: string;
  /** 来源：'manual' 手动创建 | 'server-nginx' 服务器扫描发现 | 'ct-log' 证书记录发现 */
  source?: 'manual' | 'server-nginx' | 'ct-log';
  /** 服务器上原始 Nginx 配置文件路径（如果是从现有 Nginx 扫描出来的） */
  serverConfigFile?: string;
  /** 是否由本平台生成 orbital-*.conf 托管（false 表示来自服务器原有 Nginx 配置文件） */
  managedByStation?: boolean;
  /** 服务器上项目所在目录（自动从 Docker Compose 或静态目录识别） */
  projectDir?: string;
  /** 关联的 Docker 容器名 */
  containerName?: string;
}

export interface ProjectState extends ProjectMeta {
  health: Health;
  /** HTTP 状态码，网络层失败时为 null */
  code: number | null;
  /** 首字节耗时（毫秒） */
  latency: number | null;
  /** 失败原因，例如 "无响应" / "DNS 解析失败" */
  error: string | null;
  /** TLS 证书剩余天数 */
  certDays: number | null;
  /** TLS 证书颁发机构 */
  certIssuer?: string | null;
  /** 自动抓取的网页 <title> 标题 */
  pageTitle?: string | null;
  /** 自动识别的网站真实图标地址 (Favicon) */
  favicon?: string | null;
  /** 实时关联的服务器 Docker 容器信息 */
  container?: DockerContainerInfo | null;
}

export interface SystemLoad {
  cpu: number | null;
  mem: number | null;
  disk: number | null;
  memDetail?: string | null;
  diskDetail?: string | null;
  cores: number;
  uptime: number | null;
  load1: number | null;
  hostname?: string | null;
  source?: 'remote-server' | 'local-host';
  nginxActive?: boolean | null;
}

export interface NginxSyncSummary {
  sitesDir: string;
  managedCount: number;
  reloadConfigured: boolean;
  lastSyncedAt: string | null;
  lastReloadOk: boolean | null;
  lastReloadMessage: string | null;
}

export interface ServerConnectionPublic {
  configured: boolean;
  mode: 'none' | 'ssh' | 'local';
  host: string;
  port: number;
  username: string;
  authType: 'password' | 'privateKey';
  hasCredential: boolean;
  remoteSitesDir: string;
  connected: boolean;
  lastError: string | null;
  lastScannedAt: string | null;
}

export interface UnboundContainerPort {
  containerName: string;
  image: string;
  hostPort: number;
  containerPort: number;
  workingDir?: string;
}

export interface StatusPayload {
  at: string;
  demo: boolean;
  station: StationMeta;
  system: SystemLoad;
  nginx: NginxSyncSummary;
  server: ServerConnectionPublic;
  projects: ProjectState[];
  unboundPorts?: UnboundContainerPort[];
}

export interface GeneratedNginxFile {
  filename: string;
  projectId: string | null;
  projectName: string;
  domain: string;
  mode: RouteMode | 'shared';
  target: string;
  enabled: boolean;
  content: string;
}
