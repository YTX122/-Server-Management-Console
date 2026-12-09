import { NextResponse, type NextRequest } from 'next/server';
import { isCaddyEngine, renderProjectCaddyConf, renderProjectNginxConf } from '@/lib/nginx';
import {
  fetchRemoteSnapshot,
  getServerContainerLogs,
  loadServerConnection,
  matchContainerForUpstream,
  readServerFile,
  restartServerContainer,
} from '@/lib/server-bridge';
import { invalidateStatusCache, loadProjects } from '@/lib/status';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const withLogs = req.nextUrl.searchParams.get('logs') === '1';
    const cfg = loadProjects();
    const project = cfg.projects.find((p) => p.id === id);
    if (!project) {
      return NextResponse.json({ error: '未找到该项目' }, { status: 404 });
    }

    const serverCfg = loadServerConnection();
    const snap = await fetchRemoteSnapshot();

    const container =
      (project.containerName
        ? snap.containers.find((c) => c.name === project.containerName) ?? null
        : null) ?? matchContainerForUpstream(project.upstream, snap.containers);

    let nginxFilePath: string | null = null;
    let nginxContent: string | null = null;

    if (project.managedByStation === false && project.serverConfigFile) {
      nginxFilePath = project.serverConfigFile;
      if (serverCfg.mode !== 'none' && snap.connected) {
        nginxContent = await readServerFile(project.serverConfigFile).catch(() => null);
      }
    } else {
      const useCaddy = isCaddyEngine();
      const rendered = useCaddy
        ? renderProjectCaddyConf(project, cfg.station)
        : renderProjectNginxConf(project, cfg.station);
      if (rendered) {
        const dir =
          serverCfg.mode !== 'none'
            ? serverCfg.remoteSitesDir
            : './nginx-sites';
        const ext = useCaddy ? 'caddy' : 'conf';
        nginxFilePath = `${dir.replace(/\/$/, '')}/orbital-${project.id}.${ext}`;
        nginxContent = rendered;
      }
    }

    let containerLogs: string | null = null;
    if (withLogs && container && serverCfg.mode !== 'none' && snap.connected) {
      containerLogs = await getServerContainerLogs(container.name, 120).catch(
        (err) => (err instanceof Error ? err.message : '读取容器日志失败'),
      );
    }

    return NextResponse.json({
      project,
      container,
      nginxFilePath,
      nginxContent,
      containerLogs,
      serverConnected: snap.connected,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '获取项目详情失败' },
      { status: 500 },
    );
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const body = (await req.json()) as { action?: string; containerName?: string };
    const cfg = loadProjects();
    const project = cfg.projects.find((p) => p.id === id);
    if (!project) {
      return NextResponse.json({ error: '未找到该项目' }, { status: 404 });
    }

    if (body.action === 'restart-container') {
      const targetName = body.containerName || project.containerName;
      if (!targetName) {
        return NextResponse.json({ error: '未找到关联的 Docker 容器' }, { status: 400 });
      }
      await restartServerContainer(targetName);
      invalidateStatusCache();
      return NextResponse.json({ ok: true, message: `容器 ${targetName} 已成功重启` });
    }

    return NextResponse.json({ error: '不支持的操作类型' }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '执行容器操作失败' },
      { status: 400 },
    );
  }
}
