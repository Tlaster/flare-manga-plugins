# Flare E-Hentai / ExHentai Plugin

独立开发的 Flare 漫画源插件（`moe.tlaster.ehentai`），基于 `flare-plugin-sdk@0.1.0-beta.15`（Host API v2），单插件同时支持 **E-Hentai（表站，含游客）** 与 **ExHentai（里站）**。

## 核心能力与映射

| 能力 | Flare Capability | 说明 |
| --- | --- | --- |
| 公共列表（首页 / 热门 / 排行榜） | `flare.datasource.timeline/v1` | 游客与账号均可用；排行榜固定拉取 `e-hentai.org/toplist.php` 并重写 host 到当前源 |
| 收藏夹与动态可固定目录 | `flare.datasource.tab-catalog/v1` | 仅登录账号暴露：全部收藏、实时拉取的 10 个自定义命名收藏夹（`fav0..fav9`）、Watched、分周期排行榜、10 大分类 |
| 标签 / 分类 / 上传者临时页 | `flare.datasource.timeline-page/v1` | 点击详情页任意命名空间标签直接浏览对应画廊列表 |
| 搜索与直链导入 | `flare.datasource.search/v1` (`searchPage`) | 画廊搜索（13 项分类/汉化筛选、原生搜索语法、粘贴 `/g/` 或 `/s/` 链接直达）与上传者搜索 |
| 上传者与本人主页 | `flare.datasource.profile/v1` | 上传者作品列表 + 本人主页 `selfOnly` 收藏/关注 Tab |
| 画廊详情、分段阅读与评论 | `flare.datasource.manga/v1` | Range 模式懒加载（`?p=0,1...`）、3-Worker 并发安全 `flare.storage` 缓存、`imageLoadFailed` 自动带 `?nl=` 切 H@H 节点、可选原图与 MPV、画廊版本章节、`#cdiv` 评论区 |
| 收藏夹写入 | `flare.datasource.post/v1` (`mutate`) | 详情页与列表卡片一键收藏/取消收藏，返回 `updatedPost` 就地同步状态且不误删首页卡片 |
| 双轨登录与风控恢复 | `WebCookie` + `CredentialImport` + `session-challenge/v1` + `account-capabilities/v1` | 论坛登录后 `HEAD` 自动换取 `igneous`，支持手贴 Cookie，Sad Panda 静默自愈 + 原生重登，Cloudflare 质询全端无 `seedCookies` 恢复 |
| 离线设置页 | `settings/index.html` (`bridgeVersion: 1`) | 分类屏蔽（`f_cats`）、默认收藏槽位（自动读取已同步的真实槽位名）、日文标题偏好、`nw=1` 跳过警告、阅读方向、原图/MPV 开关、缓存清理 |

## 本地开发、测试与打包

```bash
npm install
npm run check     # TypeScript 严格类型检查
npm run build     # 打包纯 ES2020 plugin.js
npm test          # 运行全部单元、Schema 校验与多 VM 集成测试
npm run package   # 生成可直接导入 Flare 的 plugin.fpp
```

## 安装到 Flare

- **方式 1（本地导入）**：运行 `npm run package` 生成 `plugin.fpp`，在 Flare 插件管理中直接导入。
- **方式 2（GitHub 仓库直装）**：将本仓库根目录（包含 `manifest.json`、已构建的 `plugin.js`、`assets/icon.png`、`locales/`、`settings/`）推送到公开 GitHub 仓库并打 SemVer Tag（如 `v0.1.0`），在 Flare 中通过仓库地址安装。

## 实机人工验证清单

以下涉及真实网络与客户端容器的行为需在真实设备上确认：
1. 在 iOS / Android / macOS / Desktop 上测试游客浏览 E-Hentai 首页、搜索与阅读。
2. 使用真实账号分别测试 `WebCookie`（论坛登录 + 自动获取 `igneous`）与 `CredentialImport` 登录 E-Hentai 与 ExHentai。
3. 在 ExHentai 下确认 `s.exhentai.org` 封面加载、收藏/取消收藏写回、10 个自定义收藏夹在 `tabCatalog` 中正确显示。
4. 触发一次图片加载失败以确认 `?nl=` 切 H@H 节点重试，并在需要时测试原图 / MPV 开关与 509 限额提示。
5. 在 iOS / Android / macOS 上打开「更多 → 设置」验证离线设置页读写与清除缓存功能。
