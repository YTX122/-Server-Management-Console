import { NextResponse, type NextRequest } from 'next/server';
import { slugifyId } from '@/lib/nginx';
import {
  discoverSubdomainsFromCtLogs,
  findUnboundContainerPorts,
  loadServerConnection,
  matchContainerForUpstream,
  saveServerConnection,
  scanServerProjects,
} from '@/lib/server-bridge';
import { loadProjects, writeProjectsFileOnly } from '@/lib/status';
import type { ProjectMeta } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function friendlyTitleFromSubdomain(sub: string): string {
  const map: Record<string, string> = {
    shipin: '视频项目 (ShiPin)',
    api: 'API 接口服务',
    admin: '管理后台',
    app: 'Web 主应用',
    auth: '统一认证中心',
    docs: '文档中心',
    test: '测试环境',
    dev: '开发环境',
    demo: '演示站点',
    blog: '技术博客',
    ai: 'AI 服务平台',
    files: '文件存储服务',
  };
  const key = sub.toLowerCase();
  if (map[key]) return map[key];
  return `${sub} 项目`;
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as { type?: 'server' | 'ct' };
    const scanType = body.type ?? 'server';
    const current = loadProjects();
    const baseDomain = current.station.baseDomain.toLowerCase();

    if (scanType === 'ct') {
      const subs = await discoverSubdomainsFromCtLogs(baseDomain);
      let addedCount = 0;
      const nextProjects = [...current.projects];

      for (const sub of subs) {
        const fullUrl = `https://${sub}.${baseDomain}`;
        const exists = nextProjects.some(
          (p) =>
            p.subdomain?.toLowerCase() === sub ||
            p.url.toLowerCase().replace(/\/$/, '') === fullUrl,
        );
        if (exists) continue;

        let id = slugifyId(sub);
        if (nextProjects.some((p) => p.id === id)) {
          id = `${id}-${Date.now().toString(36).slice(-3)}`;
        }
        nextProjects.push({
          id,
          name: friendlyTitleFromSubdomain(sub),
          via: sub,
          url: fullUrl,
          subdomain: sub,
          mode: 'external',
          enabled: true,
          source: 'ct-log',
          managedByStation: false,
          icon: 'app',
        });
        addedCount++;
      }

      if (addedCount > 0) {
        writeProjectsFileOnly({
          station: current.station,
          projects: nextProjects,
        });
      }

      return NextResponse.json({
        ok: true,
        type: 'ct',
        totalFound: subs.length,
        addedCount,
        updatedCount: 0,
      });
    }

    // 默认：通过 SSH 或本机深度扫描服务器 Nginx + Caddy + Docker
    const srvCfg = loadServerConnection();
    if (srvCfg.mode === 'none') {
      return NextResponse.json(
        { error: '请先连接公司服务器（点击顶部「连接服务器」配置 SSH）' },
        { status: 400 },
      );
    }

    const scan = await scanServerProjects(baseDomain, srvCfg);
    const nextProjects: ProjectMeta[] = [...current.projects];
    let addedCount = 0;
    let updatedCount = 0;

    for (const site of scan.discovered) {
      const url = `https://${site.domain}`;
      const matchedContainer = matchContainerForUpstream(site.upstream, scan.containers);

      const existingIdx = nextProjects.findIndex((p) => {
        if (!site.isRootDomain && p.subdomain?.toLowerCase() === site.subdomain) {
          return true;
        }
        try {
          return new URL(p.url).hostname.toLowerCase() === site.domain;
        } catch {
          return false;
        }
      });

      if (existingIdx !== -1) {
        const prev = nextProjects[existingIdx];
        nextProjects[existingIdx] = {
          ...prev,
          url,
          subdomain: site.isRootDomain ? undefined : site.subdomain,
          mode: site.isRootDomain ? 'external' : site.mode,
          upstream: site.upstream ?? prev.upstream,
          staticRoot: site.staticRoot ?? prev.staticRoot,
          serverConfigFile: site.configFile,
          managedByStation: site.managedByStation,
          source: 'server-nginx',
          containerName: matchedContainer?.name ?? prev.containerName,
          projectDir:
            matchedContainer?.workingDir ?? site.staticRoot ?? prev.projectDir,
        };
        updatedCount++;
      } else {
        const baseSlug = site.isRootDomain ? 'station-root' : slugifyId(site.subdomain);
        let id = baseSlug;
        if (nextProjects.some((p) => p.id === id)) {
          id = `${baseSlug}-${Date.now().toString(36).slice(-3)}`;
        }
        nextProjects.push({
          id,
          name: site.isRootDomain
            ? '空间站主控台'
            : friendlyTitleFromSubdomain(site.subdomain),
          via: site.isRootDomain ? baseDomain : site.subdomain,
          url,
          hub: site.isRootDomain,
          icon: site.isRootDomain ? 'gateway' : 'app',
          mode: site.isRootDomain ? 'external' : site.mode,
          subdomain: site.isRootDomain ? undefined : site.subdomain,
          upstream: site.upstream,
          staticRoot: site.staticRoot,
          websocket: true,
          maxBodySize: '50m',
          enabled: true,
          source: 'server-nginx',
          serverConfigFile: site.configFile,
          managedByStation: site.managedByStation,
          containerName: matchedContainer?.name,
          projectDir: matchedContainer?.workingDir ?? site.staticRoot,
        });
        addedCount++;
      }
    }

    // 若从服务器现有站点自动探测到了真实的泛域名 SSL 证书路径，一并同步
    const nextStation = {
      ...current.station,
      sslCert: scan.detectedSslCert ?? current.station.sslCert,
      sslKey: scan.detectedSslKey ?? current.station.sslKey,
    };

    writeProjectsFileOnly({
      station: nextStation,
      projects: nextProjects,
    });

    saveServerConnection({
      ...srvCfg,
      lastScannedAt: new Date().toISOString(),
    });

    return NextResponse.json({
      ok: true,
      type: 'server',
      totalFound: scan.discovered.length,
      addedCount,
      updatedCount,
      unboundPorts: findUnboundContainerPorts(nextProjects, scan.containers),
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '扫描服务器项目失败' },
      { status: 400 },
    );
  }
}
