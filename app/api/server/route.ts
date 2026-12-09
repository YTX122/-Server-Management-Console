import { NextResponse, type NextRequest } from 'next/server';
import {
  fetchRemoteSnapshot,
  getPublicServerConnection,
  loadServerConnection,
  saveServerConnection,
  type ServerConnectionStored,
} from '@/lib/server-bridge';
import { invalidateStatusCache } from '@/lib/status';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json(getPublicServerConnection());
}

export async function PUT(req: NextRequest) {
  try {
    const body = (await req.json()) as Partial<ServerConnectionStored>;
    const prev = loadServerConnection();

    const mode =
      body.mode === 'local' || body.mode === 'ssh' || body.mode === 'none'
        ? body.mode
        : 'ssh';

    const authType = body.authType === 'privateKey' ? 'privateKey' : 'password';

    const next: ServerConnectionStored = {
      mode,
      host: (body.host ?? prev.host ?? '').trim(),
      port: Number(body.port) || 22,
      username: (body.username ?? prev.username ?? 'root').trim() || 'root',
      authType,
      password:
        authType === 'password'
          ? body.password && body.password.length > 0
            ? body.password
            : prev.password
          : undefined,
      privateKey:
        authType === 'privateKey'
          ? body.privateKey && body.privateKey.trim().length > 0
            ? body.privateKey
            : prev.privateKey
          : undefined,
      remoteSitesDir:
        (body.remoteSitesDir ?? prev.remoteSitesDir ?? '/etc/nginx/zzg-sites').trim() ||
        '/etc/nginx/zzg-sites',
      lastScannedAt: prev.lastScannedAt ?? null,
    };

    if (mode === 'ssh') {
      if (!next.host) {
        return NextResponse.json({ error: '请填写服务器 IP 或域名' }, { status: 400 });
      }
      if (authType === 'password' && !next.password) {
        return NextResponse.json({ error: '请填写 SSH 登录密码' }, { status: 400 });
      }
      if (authType === 'privateKey' && !next.privateKey) {
        return NextResponse.json({ error: '请粘贴 SSH 私钥内容' }, { status: 400 });
      }
    }

    // 保存前先实测连接是否畅通
    if (mode !== 'none') {
      const test = await fetchRemoteSnapshot(next, true);
      if (!test.connected) {
        return NextResponse.json(
          { error: test.error || '无法连接到服务器，请检查地址、端口和账号凭证' },
          { status: 400 },
        );
      }
    }

    saveServerConnection(next);
    invalidateStatusCache();

    return NextResponse.json({
      ok: true,
      server: getPublicServerConnection(),
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '保存服务器连接失败' },
      { status: 400 },
    );
  }
}

export async function DELETE() {
  const prev = loadServerConnection();
  saveServerConnection({
    ...prev,
    mode: 'none',
    password: '',
    privateKey: '',
  });
  invalidateStatusCache();
  return NextResponse.json({ ok: true, server: getPublicServerConnection() });
}
