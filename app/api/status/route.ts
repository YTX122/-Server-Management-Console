import { NextResponse, type NextRequest } from 'next/server';
import { getStatus, projectsFilePath } from '@/lib/status';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const force = req.nextUrl.searchParams.get('refresh') === '1';
    return NextResponse.json(await getStatus(force));
  } catch (err) {
    const message =
      err instanceof Error ? err.message : '读取项目清单时出现错误';
    return NextResponse.json(
      { error: message, hint: `当前配置路径：${projectsFilePath()}` },
      { status: 500 },
    );
  }
}
