import { NextResponse, type NextRequest } from 'next/server';
import { validateAndNormalizeProject } from '@/lib/nginx';
import { updateExistingRemoteNginxSite } from '@/lib/server-bridge';
import { loadProjects, saveProjectsAndSync } from '@/lib/status';
import type { ProjectMeta } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PUT(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const body = (await req.json()) as Partial<ProjectMeta>;
    const current = loadProjects();
    const idx = current.projects.findIndex((p) => p.id === id);
    if (idx === -1) {
      return NextResponse.json({ error: '未找到该项目' }, { status: 404 });
    }

    const previous = current.projects[idx];
    const merged: Partial<ProjectMeta> = {
      ...previous,
      ...body,
      id,
    };

    const updated = validateAndNormalizeProject(
      merged,
      current.station,
      current.projects,
      id,
    );

    // 若该项目来自服务器原有独立 Nginx 配置文件（非平台新建的 orbital-*.conf），且修改了泛域名前缀或转发地址：
    // 先在服务器上自动备份原文件、替换域名/端口并校验 nginx -t && reload
    let remoteDirectMsg: string | null = null;
    if (updated.managedByStation === false && updated.serverConfigFile) {
      const oldDomain = new URL(previous.url).hostname;
      const newDomain = new URL(updated.url).hostname;
      remoteDirectMsg = await updateExistingRemoteNginxSite({
        configFile: updated.serverConfigFile,
        oldDomain,
        newDomain,
        oldUpstream: previous.upstream,
        newUpstream: updated.upstream,
      });
    }

    const nextProjects = current.projects.map((p, i) => {
      if (i === idx) return updated;
      if (updated.hub && p.hub) return { ...p, hub: false };
      return p;
    });

    const nginx = await saveProjectsAndSync({
      station: current.station,
      projects: nextProjects,
    });

    return NextResponse.json({
      ok: true,
      project: updated,
      nginx: remoteDirectMsg
        ? { ...nginx, reloadMessage: remoteDirectMsg }
        : nginx,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '保存项目配置失败' },
      { status: 400 },
    );
  }
}

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const current = loadProjects();
    const exists = current.projects.some((p) => p.id === id);
    if (!exists) {
      return NextResponse.json({ error: '未找到该项目' }, { status: 404 });
    }

    const nextProjects = current.projects.filter((p) => p.id !== id);
    const nginx = await saveProjectsAndSync({
      station: current.station,
      projects: nextProjects,
    });

    return NextResponse.json({ ok: true, nginx });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '删除项目失败' },
      { status: 400 },
    );
  }
}
