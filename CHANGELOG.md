# Changelog

本项目所有值得注意的变更都会记录在此文件中。

格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.0.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

## [0.1.1] - 2026-08-12

### 修复 (Fixed)

- **K 线缩放刷新被重置**：修复缩小查看长期 K 线后，每次定时刷新缩放位置被重置回默认视图的问题。现在同周期定时刷新会保持用户当前缩放位置不变，仅在切换周期（分时 / 日 / 周 / 月）时才重置缩放。

## [0.1.0] - 2026-07-03

### 新增 (Added)

- **状态栏实时行情**：在 VSCode 底部状态栏显示自选股（名称 + 价格 + 涨跌幅），支持涨红跌绿着色。
- **智能代码探测**：只需输入代码，自动识别沪 (sh) / 深 (sz) / 京 (bj) / 港 (hk) 市场，无需填写前缀。支持 A 股、ETF、可转债、北交所、港股。
- **显示/隐藏切换**：点击状态栏「股票」按钮一键切换显示/隐藏，状态持久化。
- **交易时间定时刷新**：交易时间内每 3 秒自动刷新（间隔可配置），非交易时间默认暂停。
- **K 线详情面板**：点击任意股票打开 Webview 详情面板，基于 ECharts 展示图表。
- **多周期图表**：详情面板支持分时 / 日K / 周K / 月K 切换。
- **技术指标**：K 线叠加 MA5 / MA10 / MA20 / MA60 均线，底部 MACD 副图（DIF / DEA / HIST）。
- **估值指标**：展示市盈率 (TTM)、市净率、总市值、流通市值、换手率、振幅、量比。
- **价格告警**：设置价格阈值，涨破/跌破时高亮状态栏并弹出通知（去重，回落后可再触发）。
- **命令面板快速增删**：通过命令面板输入代码即可增删自选股，无需手动改配置。

### 数据来源

- 实时行情与估值指标：腾讯财经 (`qt.gtimg.cn`)
- K 线与分时数据：腾讯财经 (`web.ifzq.gtimg.cn`)

[Unreleased]: https://github.com/kangcp/stock-statusbar/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/kangcp/stock-statusbar/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/kangcp/stock-statusbar/releases/tag/v0.1.0
