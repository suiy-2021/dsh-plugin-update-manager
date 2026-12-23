# 插件更新管理

检查当前 dsh profile 中的第三方插件，更新注册表安装的插件，直接显示更新说明，并可导出/导入插件及其配置。

**Compatible with: dsh 0.2.3 / 0.3.0-rc.4**

[English](README.md)

## 安装

把 `web` 换成你实际使用的 profile：

```sh
dsh plugin --profile web add github:suiy-2021/dsh-plugin-update-manager
```

从本地目录安装：

```sh
dsh plugin --profile web add /path/to/dsh-plugin-update-manager
```

安装后，**插件**页面会多出**插件更新管理**页签。

## 功能

- 列出当前 profile 中从 npm 注册表安装的每个第三方插件，并逐个检查新版本。
- 每行可单独勾选，也支持全选，然后用**更新所选**或**全部更新**。
- 检测到新版本时，直接抓取更新说明（先 GitHub Releases，后 npm README 的更新日志）并原样显示在插件下方；不做 AI 摘要，不需要模型、API Key 或设置。
- 每行显示更新结果、是否需要重启与失败原因；抓取说明失败可在行内重试。
- 勾选任意已安装插件，用**导出所选**下载 `.tar.gz`，包含插件文件、当前 profile 的行配置覆盖与启用状态。
- 用**导入插件**选择该归档：先预览，再安装尚未安装的插件并恢复其行配置；已安装的插件跳过。

## 兼容性

- `package.json` 声明 `engines.dsh: ^0.2.3-alpha.3 || ^0.3.0-rc.1 || ^0.4.0-alpha.1`，不满足该范围的宿主会拒绝安装或启动本组合包。
- 已在 dsh 0.2.3-alpha.4 与 dsh 0.3.0-rc.1/rc.2/rc.4 的 Web profile 上加载。dsh 0.4.0-alpha.1 的升级指南与本插件使用的 DSH 接口已核对、无需改动，但尚未在 0.4.0-alpha.1 上完整运行验证。范围放行 0.4.0-alpha.1 起的 0.4 预发布线（alpha.2、beta、rc）与 0.4.x；0.4.0-alpha.0 与 0.5.x 不在范围内。
- dsh 0.3.0-alpha.x 与 0.3.0-beta.x 不在该范围内。
- 通过 `pluginManager` Remote 注册 `plugins.tab` 页签，需要带 `@deepseek-ai/dsh-web-app` 的 Web 组合。

## 更新说明

- 来源顺序：GitHub Releases 中 `from < version <= to` 的正文，其次 npm README 的更新日志段（`Changelog` / `更新日志` / `更新说明`），最多 12000 字符。
- 不做 AI 摘要，不调用模型或外部 AI 服务，不需要 API Key 或任何设置；页签没有摘要设置面板。
- 抓取失败时行内显示原因并可重试；无说明时显示提示；Host 缓存同一版本范围的说明 5 分钟（最多 50 条）。

## 导出与导入

- **导出所选**生成 gzip tar：`manifest.json`（`format: "dsh-plugin-bundle"`、`formatVersion: 1`）、`plugins/<index>/` 包文件、bundle 声明的行在 profile/home 层的配置覆盖，以及 `enabled`。来源只记录可复现形式（插件自身注册表 spec 且版本完全一致，或固定在 40 位完整 commit 的 Git spec），其余忽略。
- **导入插件**校验归档，把每个包解到 `<profile>/.dsh-plugin-imports/`，安装前先预览。只有可复现来源会直接安装；其他来源使用归档内包文件（本地来源，不参与自动更新）。已安装的插件跳过，插件自身不会被导出或导入。
- 行配置通过 DSH 配置编辑器恢复，只修改已安装 bundle 声明的行。导出时禁用的插件会先安装、恢复配置、再禁用（恢复期间会短暂启用）；需要重启后才生效的行会报告未恢复。
- 凭据存储不会导出。包文件按安装目录原样复制（跳过 `node_modules`、`.git` 与符号链接），因此 `.env`、`*.pem`、`*.key` 等文件与行配置中的明文值可能随归档带走，分享前请检查。
- 上限：导出 100 个插件 / 128 MiB（单包 128 MiB）/ 60000 文件；上传 160 MiB 压缩、384 MiB 解压、每插件 200 条配置。读取器拒绝链接、绝对路径、`..`、重复路径、`node_modules`，以及与 `manifest.json` 不一致的包。
- 清理只删除 `.dsh-plugin-imports/` 下未被 `file:`/`link:` 依赖引用的 `pkg-*` 目录；无法归类的依赖写法 fail-closed；导入中断可能遗留目录。
- pnpm 的构建脚本不会被自动批准；被拦下时提供与更新相同的显式“允许并重试”操作。

## 安全与隐私

- 仓库不含任何密钥，插件不调用模型或外部 AI 服务；更新说明只从 `registry.npmjs.org` 与 GitHub 获取。
- Host 不再读写 `dsh-update-manager.json`（旧文件可删除）；导入会把包解到 `<profile>/.dsh-plugin-imports/`。
- 所有路由仅限 owner，响应 `no-store`，抓取有 15 秒超时与大小上限；安装经 DSH 插件管理器执行，并以清单名称和版本作为期望包；配置编辑只允许已安装 bundle 声明的行。

## 范围与限制

- 只有注册表安装的插件能在这里自动更新；Git、本地目录或压缩包安装的插件会列出但标记为不可自动更新，仍可导出。随 dsh 发布的官方组合包不显示。
- 插件不会更新或导入自身。
- pnpm 拦下某个包的构建脚本时，按提示在 profile 中允许后重试。

## 开发

```sh
npm run check   # 语法 + 未声明标识符检查 + Host/Client 单测
npm test
```

## 文档

- [docs/DETAIL.md](docs/DETAIL.md) - 英文详情页
- [docs/DETAIL.zh.md](docs/DETAIL.zh.md) - 中文详情页

## 许可证

MIT
