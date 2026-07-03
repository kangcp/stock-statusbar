# 贡献指南

感谢你对 **股票状态栏 (Stock Status Bar)** 的关注！欢迎任何形式的贡献。

## 开发环境

- Node.js >= 18
- VSCode >= 1.80

## 本地开发

```bash
# 1. 克隆仓库
git clone https://github.com/<your-github-username>/stock-statusbar.git
cd stock-statusbar

# 2. 安装依赖
npm install

# 3. 编译
npm run compile
# 或监听模式（自动重新编译）
npm run watch
```

## 调试

用 VSCode 打开本仓库，按 **F5** 启动「扩展开发主机」窗口，即可在新窗口中实时调试插件。

## 打包

```bash
npx vsce package
```

会在根目录生成 `stock-statusbar-<version>.vsix`。

## 提交规范

- 提交信息建议遵循 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/)，例如：
  - `feat: 新增 KDJ 技术指标`
  - `fix: 修复港股市净率解析错误`
  - `docs: 更新 README`
- 有功能变更时，请同步更新 `CHANGELOG.md` 的 `[Unreleased]` 段落。

## 目录结构

```
├── src/
│   ├── extension.ts      # 插件主入口：状态栏 + 命令 + 告警 + 定时刷新
│   ├── stockService.ts   # 行情 / K线 / 分时 / 智能探测 / 告警检测
│   └── stockPanel.ts     # Webview 详情面板（K线 / MA / MACD / 分时）
├── dist/                 # 编译产物（不提交）
├── package.json          # 插件清单（命令 + 配置项）
└── tsconfig.json
```

## 免责声明

本插件行情数据来自公开接口，仅供参考，不构成任何投资建议。

## License

贡献代码即表示你同意以 [MIT License](./LICENSE) 授权。
