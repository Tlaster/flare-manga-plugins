# Flare Manhuagui Plugin（漫画柜）

面向 **Flare Plugin API v2**（`flare-plugin-sdk@0.1.0-beta.14`）的漫画柜（Manhuagui）只读漫画源插件，支持跨平台（Android、iOS、原生 macOS、Compose Desktop）免登录游客浏览与阅读。

## 功能与能力映射

| 功能 | Flare Capability / 配置 | 说明 |
| --- | --- | --- |
| 游客免登录 + 4 个官方镜像站 | `platform.guest` + `recommendedOrigins` + `allowCustomOrigin: false` | 默认 `https://www.manhuagui.com`，可选 `tw.manhuagui.com`、`www.mhgui.com`、`tw.mhgui.com` |
| 网格榜单与排行榜 | `flare.datasource.timeline/v1` + `showGalleryContent: true` | 人气最旺、最新更新、最新发布、评分最高、连载中、已完结（网格带标题），以及日/周/月/总排行 |
| 站内搜索 & 直链搜索 | `flare.datasource.search/v1` (`searchPage` + `posts` + `discoverPosts`) + `platform.searchTabs` | 画廊网格搜索结果；支持直接粘贴漫画柜 `/comic/{id}/` 链接定位作品 |
| 点击题材 / 作者标签浏览 | `flare.datasource.timeline-page/v1` | 点击详情页题材标签进入分类列表，点击作者标签按作者搜索 |
| 漫画详情、章节分组与阅读 | `flare.datasource.manga/v1` (`detail`, `pages`, `pageImage`) | 支持单行本/单话/番外分组（升序阅读）、纯 JS 无 `eval` 的 `LZString` + `SMH.imgData` 解包、图片 `Referer` 防盗链、失败自动切换 CDN（`i.hamreus.com` ↔ `cf.hamreus.com`）与重签 `sl` |
| 离线设置页 | `settings` (`bridgeVersion: 1`) + `flare.storage` | 开关 R18 / 限制级作品（`isAdult=1` + `#__VIEWSTATE` 解码）、选择首选图片 CDN、配置默认阅读方向（Android / iOS / 原生 macOS 支持设置页 UI） |

## 权限说明

- `permissions.mediaNetwork: true`：用于加载封面与漫画章节图片（`i.hamreus.com`、`cf.hamreus.com` 等图片 CDN）。
- `permissions.httpOrigins`：仅允许请求四个漫画柜镜像站点（`www.manhuagui.com`、`tw.manhuagui.com`、`www.mhgui.com`、`tw.mhgui.com`），以便安全处理跨镜像跳转。

## 本地开发与调试

要求 Node.js 22+：

```sh
npm install
npm test        # 类型检查 + 构建 plugin.js + 运行全部夹具与契约测试
npm run package # 校验并生成本地安装包 plugin.fpp
```

在 Flare Desktop / 原生 macOS 实时调试：
1. 打开 **Settings → Plugins → More → Plugin development**，选择本目录并点击 **Start development**。
2. 如需改代码，运行 `npm run dev` 自动重建 `plugin.js`，在 Flare 中点击 **Reload plugin** 生效。
3. 在 Flare 全局代理设置中配置可访问 `www.manhuagui.com` 的代理（部分地区直连不可达），随后即可在游客标签或搜索中使用漫画柜。

## 通过 GitHub 分发安装

1. 确保 `npm test` 通过并已提交最新构建的根目录 `plugin.js`、`manifest.json`、`assets/icon.png`、`locales/`、`settings/`。
2. 推送到公开 GitHub 仓库并打稳定 SemVer 标签（如 `v0.1.0`）：
   ```sh
   git init
   git add manifest.json plugin.js assets locales settings src test package.json package-lock.json tsconfig.json build.mjs .gitignore README.md
   git commit -m "Initial Manhuagui Flare plugin"
   git branch -M main
   git tag v0.1.0
   ```
3. 在 Flare 的 **Settings → Plugins → Add → Install from GitHub** 输入仓库地址确认安装；也可使用 `npm run package` 生成的 `plugin.fpp` 本地导入。

## 验证范围与已知局限

- 仓库内测试覆盖：Manifest 规范/本地化完整性、无 `eval`/无动态 `import` 沙箱约束、纯 JS `LZString` 与 Dean Edwards `p,a,c,k,e,d` 解包、目录/搜索/排行/详情/隐藏章节/图片页解析、CDN 故障切换与签名刷新、HTTP 错误与跨镜像重定向。
- 实网联调（需要能访问漫画柜的网络/代理环境与真实 Flare 客户端）需在目标设备上完成。
- 游客模式下若网络触发站点 Cloudflare 人机验证，当前 Flare Host API v2 的 `session-challenge/v1` 仅支持已登录账号，需切换代理节点或待后续宿主支持游客过盾。
