import { NextResponse, type NextRequest } from 'next/server';
import { resolveEffectiveMode, validateStationMeta } from '@/lib/nginx';
import { loadProjects, saveProjectsAndSync } from '@/lib/status';
import type { StationMeta } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PUT(req: NextRequest) {
  try {
    const body = (await req.json()) as Partial<StationMeta>;
    const current = loadProjects();
    const nextStation = validateStationMeta({
      ...current.station,
      ...body,
    });

    // 若根域名发生变更，同步更新所有托管子域名项目的访问 URL
    const nextProjects = current.projects.map((p) => {
      if (resolveEffectiveMode(p) !== 'external' && p.subdomain) {
        return {
          ...p,
          url: `https://${p.subdomain}.${nextStation.baseDomain}`,
        };
      }
      return p;
    });

    const nginx = await saveProjectsAndSync({
      station: nextStation,
      projects: nextProjects,
    });

    return NextResponse.json({ ok: true, station: nextStation, nginx });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '保存通信配置失败' },
      { status: 400 },
    );
  }
}
