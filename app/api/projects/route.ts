import { NextResponse, type NextRequest } from 'next/server';
import { validateAndNormalizeProject } from '@/lib/nginx';
import { loadProjects, saveProjectsAndSync } from '@/lib/status';
import type { ProjectMeta } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const cfg = loadProjects();
    return NextResponse.json(cfg);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '读取项目列表失败' },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Partial<ProjectMeta>;
    const current = loadProjects();
    const created = validateAndNormalizeProject(
      body,
      current.station,
      current.projects,
    );

    const nextProjects = created.hub
      ? [...current.projects.map((p) => ({ ...p, hub: false })), created]
      : [...current.projects, created];

    const nginx = await saveProjectsAndSync({
      station: current.station,
      projects: nextProjects,
    });

    return NextResponse.json({ ok: true, project: created, nginx });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '创建舱室失败' },
      { status: 400 },
    );
  }
}
