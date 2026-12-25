# Flare Manga Plugins

面向 Flare（Host API v2 / `flare-plugin-sdk@0.1.0-beta.14`）的漫画扩展源合集仓库，按 Flare 官方多插件仓库规范组织，每个插件位于独立子目录且运行时完全自包含。

## 包含插件

| 插件目录 | Plugin ID | `manifest.version` | 支持站点 | Flare GitHub 安装链接 |
| --- | --- | --- | --- | --- |
| [`plugins/manhuagui`](plugins/manhuagui/README.md) | `moe.tlaster.manhuagui` | `0.1.0` | 漫画柜（主站 / 台湾站 / 备用镜像，免登录游客） | `https://github.com/Tlaster/flare-manga-plugins?path=/plugins/manhuagui` |
| [`plugins/ehentai`](plugins/ehentai/README.md) | `moe.tlaster.ehentai` | `0.1.0` | E-Hentai（表站游客/账号）与 ExHentai（里站账号） | `https://github.com/Tlaster/flare-manga-plugins?path=/plugins/ehentai` |

## 开发、测试与打包

在仓库根目录一次管理全部插件（使用 npm workspaces 统一依赖）：

```bash
npm install
npm run check     # 对全部插件执行 TypeScript 严格检查
npm run build     # 重新构建全部插件的 plugin.js
npm test          # 构建并运行全部插件测试（含 beta.14 Schema 校验）
npm run package   # 为每个插件生成独立 plugin.fpp（位于各自插件目录内）
```

如需单独操作某个插件，可传 `-w` 参数：

```bash
npm run test -w plugins/manhuagui
npm run test -w plugins/ehentai
npm run package -w plugins/ehentai
```

## GitHub 发布与安装方式

1. 确保所有插件已完成 `npm test` 且每个插件目录下的 `plugin.js`、`manifest.json`、`assets/icon.png`、`locales/`、`settings/` 均为最新构建并纳入 Git 跟踪（`node_modules/` 和 `*.fpp` 不入库）。
2. 推送到公开 GitHub 仓库并打稳定 SemVer 仓库快照标签（例如 `v0.1.0`）：
   ```bash
   git tag v0.1.0
   git push origin main --tags
   ```
3. 在 Flare 的 **设置 → 插件 → 添加** 中填入对应子目录 URL 安装：
   - 漫画柜：`https://github.com/Tlaster/flare-manga-plugins?path=/plugins/manhuagui`
   - E-Hentai / ExHentai：`https://github.com/Tlaster/flare-manga-plugins?path=/plugins/ehentai`
4. 后续仅更新其中某一个插件时，递增该插件的 `manifest.version` 并打一个新的仓库快照标签（如 `v0.1.1`），Flare 会按文件 blob hash 仅提示有变动的插件升级。
