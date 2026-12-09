'use client';

import { useState, type FormEvent } from 'react';
import { AlertCircle, CheckCircle2, Save } from 'lucide-react';
import type { StationMeta } from '@/lib/types';

export default function SettingsPanel({
  station,
  onSaved,
}: {
  station: StationMeta;
  onSaved: () => void;
}) {
  const [name, setName] = useState(station.name);
  const [subtitle, setSubtitle] = useState(station.subtitle);
  const [baseDomain, setBaseDomain] = useState(station.baseDomain);
  const [sslCert, setSslCert] = useState(station.sslCert);
  const [sslKey, setSslKey] = useState(station.sslKey);

  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(
    null,
  );

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setNotice(null);

    try {
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name,
          subtitle,
          baseDomain,
          sslCert,
          sslKey,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setNotice({ kind: 'error', text: body.error ?? '保存失败' });
        setSaving(false);
        return;
      }
      setNotice({
        kind: 'ok',
        text: '全局域名与证书设置已保存，所有托管项目的域名及 Nginx 配置已同步更新。',
      });
      onSaved();
    } catch {
      setNotice({ kind: 'error', text: '网络异常，保存失败' });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {notice && (
        <div className="alert-bar" data-kind={notice.kind}>
          {notice.kind === 'ok' ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
          <span>{notice.text}</span>
        </div>
      )}

      <form className="surface-card" onSubmit={handleSubmit}>
        <div className="surface-head">
          <div className="surface-title">
            <b>全局泛域名与 SSL 证书设置</b>
            <span>修改根域名后，平台托管的所有子域名项目会自动批量切换至新根域名</span>
          </div>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            <Save size={15} />
            <span>{saving ? '保存中…' : '保存全局设置'}</span>
          </button>
        </div>

        <div style={{ padding: 22, display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div className="grid-2">
            <label className="field">
              <span className="field-label">我的主域名（泛域名根域名）*</span>
              <input
                className="input mono"
                type="text"
                value={baseDomain}
                onChange={(e) => setBaseDomain(e.target.value)}
                placeholder="zzg.zhili-edu.com"
                required
              />
              <span className="field-hint">
                子项目将统一使用 <code className="mono">https://xxx.{baseDomain || 'zzg.zhili-edu.com'}</code>
              </span>
            </label>

            <label className="field">
              <span className="field-label">控制台标题名称</span>
              <input
                className="input"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="我的项目空间站"
              />
            </label>
          </div>

          <div className="grid-2">
            <label className="field">
              <span className="field-label">服务器泛域名 SSL 证书路径 (fullchain.pem) *</span>
              <input
                className="input mono"
                type="text"
                value={sslCert}
                onChange={(e) => setSslCert(e.target.value)}
                placeholder="/etc/nginx/ssl/zzg.zhili-edu.com/fullchain.pem"
                required
              />
              <span className="field-hint">
                连接服务器扫描项目时，如果现有站点已配了证书，系统也会自动识别并填入真实路径
              </span>
            </label>

            <label className="field">
              <span className="field-label">服务器泛域名 SSL 私钥路径 (privkey.pem) *</span>
              <input
                className="input mono"
                type="text"
                value={sslKey}
                onChange={(e) => setSslKey(e.target.value)}
                placeholder="/etc/nginx/ssl/zzg.zhili-edu.com/privkey.pem"
                required
              />
            </label>
          </div>

          <label className="field">
            <span className="field-label">顶部副标题说明</span>
            <input
              className="input"
              type="text"
              value={subtitle}
              onChange={(e) => setSubtitle(e.target.value)}
            />
          </label>
        </div>
      </form>
    </div>
  );
}
