import { NextResponse } from 'next/server';
import {
  buildGeneratedFiles,
  getNginxSyncSummary,
  renderHostBootstrapNginxConf,
  syncNginxConfigs,
} from '@/lib/nginx';
import { invalidateStatusCache, loadProjects } from '@/lib/status';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const cfg = loadProjects();
    return NextResponse.json({
      summary: getNginxSyncSummary(cfg.projects),
      files: buildGeneratedFiles(cfg.projects, cfg.station),
      bootstrapConf: renderHostBootstrapNginxConf(cfg.station),
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '生成 Nginx 配置预览失败' },
      { status: 500 },
    );
  }
}

export async function POST() {
  try {
    const cfg = loadProjects();
    const res = await syncNginxConfigs(cfg.projects, cfg.station);
    invalidateStatusCache();
    return NextResponse.json({
      ok: true,
      summary: getNginxSyncSummary(cfg.projects),
      reloadMessage: res.reloadMessage,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '同步 Nginx 配置失败' },
      { status: 400 },
    );
  }
}
