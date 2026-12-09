/** @type {import('next').NextConfig} */
const nextConfig = {
  // Linux / Docker 构建自动开启 standalone；Windows 下避免 pnpm 符号链接无管理员权限时报 EPERM
  ...(process.platform !== 'win32' || process.env.STANDALONE === '1'
    ? { output: 'standalone' }
    : {}),
  serverExternalPackages: ['ssh2'],
  reactStrictMode: true,
};

export default nextConfig;
