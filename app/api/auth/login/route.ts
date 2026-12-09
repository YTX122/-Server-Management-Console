import { NextResponse, type NextRequest } from 'next/server';
import {
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  createSessionToken,
  isPasswordConfigured,
  verifyPassword,
} from '@/lib/auth';

export const runtime = 'nodejs';

interface Bucket {
  fails: number;
  resetAt: number;
}

const WINDOW_MS = 5 * 60 * 1000;
const MAX_FAILS = 8;
const buckets = new Map<string, Bucket>();

function clientKey(req: NextRequest): string {
  const xff = req.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  return req.headers.get('x-real-ip') ?? 'local';
}

function shouldUseSecureCookie(req: NextRequest): boolean {
  if (process.env.COOKIE_SECURE === '1') return true;
  if (process.env.COOKIE_SECURE === '0') return false;
  const proto = req.headers.get('x-forwarded-proto');
  if (proto) return proto.split(',')[0].trim() === 'https';
  return req.nextUrl.protocol === 'https:';
}

export async function POST(req: NextRequest) {
  if (!isPasswordConfigured()) {
    return NextResponse.json(
      {
        error: '服务端尚未设置 STATION_PASSWORD 环境变量，请先配置访问口令',
      },
      { status: 503 },
    );
  }

  const ip = clientKey(req);
  const now = Date.now();
  const bucket = buckets.get(ip);
  if (bucket && now < bucket.resetAt && bucket.fails >= MAX_FAILS) {
    const waitSec = Math.ceil((bucket.resetAt - now) / 1000);
    return NextResponse.json(
      { error: `口令尝试次数过多，请 ${waitSec} 秒后再试` },
      { status: 429 },
    );
  }

  let password = '';
  try {
    const body = (await req.json()) as { password?: unknown };
    password = typeof body.password === 'string' ? body.password : '';
  } catch {
    return NextResponse.json({ error: '请求格式无效' }, { status: 400 });
  }

  const ok = await verifyPassword(password);
  if (!ok) {
    const active =
      bucket && now < bucket.resetAt
        ? { fails: bucket.fails + 1, resetAt: bucket.resetAt }
        : { fails: 1, resetAt: now + WINDOW_MS };
    buckets.set(ip, active);
    return NextResponse.json({ error: '通行口令不正确' }, { status: 401 });
  }

  buckets.delete(ip);
  const token = await createSessionToken();
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: shouldUseSecureCookie(req),
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  });
  return res;
}
