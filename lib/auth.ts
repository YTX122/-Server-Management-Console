/**
 * 基于 Web Crypto (HMAC-SHA256) 的无状态会话鉴权。
 * 同时兼容 Next.js Edge Middleware 与 Node.js Route Handlers，零外部依赖。
 */

export const SESSION_COOKIE = 'orbital_session';
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 天

const encoder = new TextEncoder();

export function getConfiguredPassword(): string {
  return (process.env.STATION_PASSWORD ?? '').trim();
}

export function isPasswordConfigured(): boolean {
  return getConfiguredPassword().length > 0;
}

function getSigningSecret(): string {
  const pw = getConfiguredPassword();
  const extra = (process.env.STATION_SECRET ?? '').trim();
  // 未单独指定 STATION_SECRET 时将口令拼入密钥：修改口令即可自动使旧会话全部失效
  return extra ? `${extra}::${pw}` : `orbital-station-v1::${pw}`;
}

function toHex(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

/** 恒定时间字符串比对，防止计时侧信道 */
export function safeEqual(a: string, b: string): boolean {
  const ab = encoder.encode(a);
  const bb = encoder.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) {
    diff |= ab[i] ^ bb[i];
  }
  return diff === 0;
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return toHex(sig);
}

export async function verifyPassword(input: string): Promise<boolean> {
  const expected = getConfiguredPassword();
  if (!expected || !input) return false;
  // 对两边做同密钥 HMAC 后再等长比对，避免暴露口令长度
  const [a, b] = await Promise.all([
    hmacHex('orbital-pw-compare', input),
    hmacHex('orbital-pw-compare', expected),
  ]);
  return safeEqual(a, b);
}

export async function createSessionToken(): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  const nonceBytes = new Uint8Array(12);
  crypto.getRandomValues(nonceBytes);
  const nonce = toHex(nonceBytes.buffer);
  const payload = `${exp}.${nonce}`;
  const sig = await hmacHex(getSigningSecret(), payload);
  return `${payload}.${sig}`;
}

export async function verifySessionToken(token: string | undefined | null): Promise<boolean> {
  if (!token || !isPasswordConfigured()) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [expStr, nonce, sig] = parts;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp <= Math.floor(Date.now() / 1000)) {
    return false;
  }
  if (!nonce || !sig) return false;
  const expectedSig = await hmacHex(getSigningSecret(), `${expStr}.${nonce}`);
  return safeEqual(sig, expectedSig);
}
