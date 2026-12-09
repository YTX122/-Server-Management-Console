import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: '我的项目空间站 · zzg.zhili-edu.com',
  description: 'zzg.zhili-edu.com 与 *.zzg.zhili-edu.com 服务器项目可视化管理平台',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: '#f4f7fb',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
