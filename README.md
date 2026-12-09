# ORBITAL STATION · 空间站控制台 (v2.0)

挂在 `https://zzg.zhili-edu.com` 上的个人独立空间站控制台。既能实时可视化探活所有 `*.zzg.zhili-edu.com` 子域名项目，又能在网页上一键增删改项目、暂停/启用对外访问，并自动生成宿主机 **Nginx** 子站点配置（方案 A：控制面与业务流量解耦，空间站自身重启绝不影响子项目在线）。

---

## 核心能力

- **控制台登录门禁**：基于 Web Crypto (HMAC-SHA256) 的无状态 `HttpOnly` 签名会话，未登录拦截所有页面与管理接口，内置防爆破限流。
- **网页端可视化项目管理**：
  - **端口反向代理**：输入子域名前缀（如 `project-a`）与本机端口（如 `3001`），自动绑定 `https://project-a.zzg.zhili-edu.com` → `http://127.0.0.1:3001`，默认支持 WebSocket。
  - **静态站点目录**：直接绑定子域名到服务器静态打包目录（支持 Vue/React SPA History 路由回退）。
  - **一键暂停/恢复路由**：无需停止后端或删配置，点击卡片「暂停」即可将对应子域名切换为 503 太空舱休眠维护页。
- **Nginx 路由矩阵**：内置可视化 `.conf` 配置预览器、一键全量同步以及宿主机首次接入模板生成。
- **外部真实探活 + 星图拓扑**：实时监测 HTTP 状态码、首字节响应延迟曲线、TLS 证书剩余天数以及宿主机 CPU / 内存 / 磁盘负载。

---

## 本地快速体验

```bash
cd orbital-station
npm install
npm run dev
```

打开 `http://localhost:3000`：
- 本地默认通行口令在 `.env.local` 中配置为：`orbital2026`
- 在网页中点击「新建项目」或「配置」修改任意舱室后，会自动在 `./nginx-sites/` 目录写出真实的 `orbital-*.conf` 配置文件，也可在左侧 **「路由矩阵」** 中直接预览。

---

## 公司服务器上线指南（只需一次接入）

### 1. 配置泛域名解析与泛域名证书
1. 在 DNS 服务商添加两条 A 记录指向服务器 IP：
   - `zzg.zhili-edu.com`
   - `*.zzg.zhili-edu.com`
2. 申请包含上述两个域名的泛域名 SSL 证书，放置于：
   - `/etc/nginx/ssl/zzg.zhili-edu.com/fullchain.pem`
   - `/etc/nginx/ssl/zzg.zhili-edu.com/privkey.pem`
   （若路径不同，可在部署后进入空间站左侧「通信配置」在线修改。）

### 2. 安装宿主机 Nginx 目录监听与主域名入口
在服务器上执行：

```bash
# 1) 创建 /etc/nginx/zzg-sites 目录并开启 systemd.path 自动校验重载
sudo bash deploy/install-nginx-watcher.sh /etc/nginx/zzg-sites

# 2) 放入主域名控制台反代与 include 配置
sudo cp deploy/zzg-orbital-station.nginx.conf /etc/nginx/conf.d/zzg-orbital-station.conf
sudo nginx -t && sudo systemctl reload nginx
```

### 3. 启动空间站容器

在项目根目录创建 `.env`：

```env
STATION_PASSWORD=设置一个强密码
BASE_DOMAIN=zzg.zhili-edu.com
DEMO=0
HOST_NGINX_SITES_DIR=/etc/nginx/zzg-sites
```

启动服务：

```bash
docker compose up -d --build
```

打开 `https://zzg.zhili-edu.com` 输入密码解锁，即可在网页上随时停靠并管理 `https://xxx.zzg.zhili-edu.com` 下的每一个项目！
