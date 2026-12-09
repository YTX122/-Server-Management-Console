import LoginForm from '@/components/LoginForm';
import { isPasswordConfigured } from '@/lib/auth';
import { isDemo, loadProjects } from '@/lib/status';

export const dynamic = 'force-dynamic';

export default function LoginPage() {
  let stationName = 'ORBITAL STATION';
  let subtitle = '空间站控制台';
  let baseDomain = process.env.BASE_DOMAIN ?? 'zzg.zhili-edu.com';

  try {
    const cfg = loadProjects();
    stationName = cfg.station.name || stationName;
    subtitle = cfg.station.subtitle || subtitle;
    if (cfg.station.baseDomain) baseDomain = cfg.station.baseDomain;
  } catch {
    /* 配置文件读取异常时使用默认标题，不阻塞登录页渲染 */
  }

  return (
    <LoginForm
      stationName={stationName}
      subtitle={subtitle}
      baseDomain={baseDomain}
      configured={isPasswordConfigured()}
      demo={isDemo()}
    />
  );
}
