'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle, ArrowRight, Globe, Lock } from 'lucide-react';

export default function LoginForm({
  stationName,
  baseDomain,
  configured,
}: {
  stationName: string;
  subtitle?: string;
  baseDomain: string;
  configured: boolean;
  demo?: boolean;
}) {
  const router = useRouter();
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!configured || loading) return;
    if (!password.trim()) {
      setError('请输入控制台管理密码');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(body.error ?? `登录失败 (${res.status})`);
        setLoading(false);
        return;
      }
      router.replace('/');
      router.refresh();
    } catch {
      setError('网络请求异常，请稍后重试');
      setLoading(false);
    }
  }

  return (
    <div className="login-page">
      <form className="login-box" onSubmit={handleSubmit}>
        <div className="brand">
          <div className="brand-logo">
            <Globe size={20} strokeWidth={2.1} />
          </div>
          <div className="brand-text">
            <div className="brand-title">{stationName}</div>
            <div className="brand-sub mono">*.{baseDomain} 统一项目管理后台</div>
          </div>
        </div>

        {!configured && (
          <div className="alert-bar" data-kind="error">
            <AlertCircle size={16} />
            <span>请先在 `.env.local` 或环境变量中设置 `STATION_PASSWORD`。</span>
          </div>
        )}

        {error && (
          <div className="alert-bar" data-kind="error">
            <AlertCircle size={16} />
            <span>{error}</span>
          </div>
        )}

        <label className="field">
          <span className="field-label">管理员密码</span>
          <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
            <Lock
              size={15}
              style={{ position: 'absolute', left: 12, color: 'var(--text-3)' }}
            />
            <input
              className="input"
              style={{ paddingLeft: 36 }}
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="输入管理密码进入控制台"
              autoFocus
              autoComplete="current-password"
              disabled={!configured || loading}
            />
          </div>
        </label>

        <button
          type="submit"
          className="btn btn-primary"
          style={{ width: '100%', padding: '10px 16px', fontSize: 14 }}
          disabled={!configured || loading}
        >
          <span>{loading ? '正在验证…' : '登录管理控制台'}</span>
          <ArrowRight size={15} />
        </button>
      </form>
    </div>
  );
}
