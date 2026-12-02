# 插件更新管理

检查当前 dsh profile 中从 npm 注册表安装的每个插件是否有新版本，并一次性更新所选插件；检测到新版本时还会抓取并总结更新说明。

**Compatible with: dsh 0.2.3**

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

- 列出当前 profile 中从 npm 注册表安装的每个第三方插件，并逐个检查是否有新版本。
- 每行可单独勾选，也支持全选，然后用**更新所选**或**全部更新**。
- 检测到新版本时，用 OpenAI 兼容的模型 API 抓取并总结更新说明，显示在对应插件下方。
- 每行显示更新结果、是否需要重启，以及失败原因。

## 更新摘要

摘要可选，在页签内配置：

- 任意 OpenAI 兼容 API 的端点、模型和 API Key。
- 不填自定义密钥时，仅对 `https://api.deepseek.com` 使用环境变量 `DEEPSEEK_API_KEY`。
- **测试**可先验证配置是否有效；自定义密钥随时可清除。

密钥不会离开 Host：界面只显示掩码预览和来源。

## 范围与限制

- 只处理注册表安装的插件。随 dsh 发布的官方组合包，以及从 Git、本地目录或压缩包安装的插件不会列出。
- 插件不会更新自身。
- pnpm 拦下某个包的构建脚本时，按提示在 profile 中允许后重试。

## 开发

```sh
npm run check   # 语法 + 未声明标识符检查 + Host 单测
npm test
```

## 文档

- [docs/DETAIL.md](docs/DETAIL.md) - 英文详情页
- [docs/DETAIL.zh.md](docs/DETAIL.zh.md) - 中文详情页

## 许可证

MIT
