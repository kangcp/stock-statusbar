// 股票状态栏 VSCode 插件主入口
//
// 功能:
//   1. 从 VSCode 配置读取自选股代码列表
//   2. 在底部状态栏显示实时行情 (名称 + 价格 + 涨跌幅)
//   3. 点击状态栏可切换显示/隐藏
//   4. 交易时间内定时刷新

import * as vscode from 'vscode'
import {
  fetchQuotes,
  isMarketOpen,
  StockQuote,
  AlertRule,
  checkAlerts,
} from './stockService'
import { openStockPanel, refreshAllPanels } from './stockPanel'

let statusBarItems: vscode.StatusBarItem[] = []
let toggleItem: vscode.StatusBarItem
let refreshTimer: ReturnType<typeof setInterval> | undefined
let visible = true
let latestQuotes: Record<string, StockQuote | null> = {}
// 已触发过的告警 key 集合, 用于去重 (价格回到阈值另一侧后清除, 可再次触发)
let firedAlerts = new Set<string>()
// 当前处于告警状态的股票代码 (用于状态栏高亮)
let alertingCodes = new Set<string>()

const CONFIG_SECTION = 'stockStatusBar'
const VISIBLE_STATE_KEY = 'stockStatusBar.visible'

// ---------- 配置读取 ----------
function getConfig() {
  const cfg = vscode.workspace.getConfiguration(CONFIG_SECTION)
  return {
    codes: cfg.get<string[]>('codes', []),
    refreshInterval: cfg.get<number>('refreshInterval', 3),
    refreshOutsideTradingHours: cfg.get<boolean>('refreshOutsideTradingHours', false),
    maxDisplay: cfg.get<number>('maxDisplay', 5),
    colorEnabled: cfg.get<boolean>('colorEnabled', true),
    alerts: cfg.get<AlertRule[]>('alerts', []),
  }
}

// ---------- 涨跌计算 ----------
function calcChange(q: StockQuote): { amt: number; pct: number; trend: 'up' | 'down' | 'flat' } {
  if (q.prevClose <= 0 || q.price == null) {
    return { amt: 0, pct: 0, trend: 'flat' }
  }
  const amt = q.price - q.prevClose
  const pct = (amt / q.prevClose) * 100
  const trend = amt > 0 ? 'up' : amt < 0 ? 'down' : 'flat'
  return { amt, pct, trend }
}

// ---------- 市值格式化 (亿元): >= 10000 亿显示为 X.XX 万亿 ----------
function fmtCap(n?: number): string {
  if (n == null || isNaN(n)) return '--'
  if (n >= 10000) return (n / 10000).toFixed(2) + '万亿'
  return n.toFixed(2) + '亿'
}

// ---------- 市场标签 ----------
function marketTag(sinaCode?: string): string {
  if (!sinaCode) return ''
  if (sinaCode.startsWith('sh')) return '沪'
  if (sinaCode.startsWith('sz')) return '深'
  if (sinaCode.startsWith('bj')) return '京'
  if (sinaCode.startsWith('hk')) return '港'
  return ''
}

// ---------- 格式化单只股票的状态栏文本 ----------
function formatStock(code: string, q: StockQuote | null): string {
  if (!q) return `${code} --`
  const { amt, pct, trend } = calcChange(q)
  const arrow = trend === 'up' ? '▲' : trend === 'down' ? '▼' : ''
  const sign = amt >= 0 ? '+' : ''
  const price = q.price.toFixed(q.price >= 100 ? 2 : 3)
  return `${q.name} ${price} ${arrow}${sign}${pct.toFixed(2)}%`
}

// ---------- 渲染状态栏 ----------
function render() {
  const { codes, maxDisplay, colorEnabled } = getConfig()

  // 清理旧的股票状态栏项
  statusBarItems.forEach((item) => item.dispose())
  statusBarItems = []

  if (!visible) {
    // 隐藏时只保留一个切换按钮
    toggleItem.text = '$(eye-closed) 股票'
    toggleItem.tooltip = '点击显示股票行情'
    toggleItem.show()
    return
  }

  // 显示切换按钮
  toggleItem.text = '$(eye) 股票'
  toggleItem.tooltip = '点击隐藏股票行情'
  toggleItem.show()

  const shown = codes.slice(0, maxDisplay)

  shown.forEach((code, idx) => {
    const q = latestQuotes[code] || null
    const item = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Left,
      1000 - idx
    )
    item.text = formatStock(code, q)

    // 告警高亮优先: 触发告警的股票用高亮背景
    if (alertingCodes.has(code)) {
      item.backgroundColor = new vscode.ThemeColor(
        'statusBarItem.warningBackground'
      )
    }

    // 涨跌着色
    if (colorEnabled && q) {
      const { trend } = calcChange(q)
      if (trend === 'up') {
        item.color = new vscode.ThemeColor('charts.red')
      } else if (trend === 'down') {
        item.color = new vscode.ThemeColor('charts.green')
      }
    }

    // Tooltip 显示详细信息
    if (q) {
      const { amt, pct } = calcChange(q)
      const tag = marketTag(q.sinaCode)
      const md = new vscode.MarkdownString()
      md.appendMarkdown(`**${q.name}** ${tag ? `(${tag})` : ''} \`${code}\`\n\n`)
      md.appendMarkdown(`| 项目 | 数值 |\n|------|------|\n`)
      md.appendMarkdown(`| 现价 | ${q.price} |\n`)
      md.appendMarkdown(`| 涨跌 | ${amt >= 0 ? '+' : ''}${amt.toFixed(2)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%) |\n`)
      md.appendMarkdown(`| 今开 | ${q.open} |\n`)
      md.appendMarkdown(`| 昨收 | ${q.prevClose} |\n`)
      md.appendMarkdown(`| 最高 | ${q.high} |\n`)
      md.appendMarkdown(`| 最低 | ${q.low} |\n`)
      if (q.pe != null) md.appendMarkdown(`| 市盈率(TTM) | ${q.pe} |\n`)
      if (q.pb != null) md.appendMarkdown(`| 市净率 | ${q.pb} |\n`)
      if (q.marketCap != null) md.appendMarkdown(`| 总市值 | ${fmtCap(q.marketCap)} |\n`)
      if (q.circMarketCap != null) md.appendMarkdown(`| 流通市值 | ${fmtCap(q.circMarketCap)} |\n`)
      if (q.turnoverRate != null) md.appendMarkdown(`| 换手率 | ${q.turnoverRate}% |\n`)
      if (q.amplitude != null) md.appendMarkdown(`| 振幅 | ${q.amplitude}% |\n`)
      if (q.volumeRatio != null) md.appendMarkdown(`| 量比 | ${q.volumeRatio} |\n`)
      md.appendMarkdown(`| 时间 | ${q.date} ${q.time} |\n`)
      item.tooltip = md
    } else {
      item.tooltip = `${code} 暂无数据`
    }

    // 点击单只股票打开详情面板
    item.command = {
      title: '打开详情',
      command: 'stockStatusBar.openDetail',
      arguments: [code],
    }
    item.show()
    statusBarItems.push(item)
  })

  // 若配置了超过 maxDisplay 只股票, 在切换按钮 tooltip 里提示
  if (codes.length > maxDisplay) {
    toggleItem.tooltip = `点击隐藏股票行情 (共 ${codes.length} 只, 状态栏显示前 ${maxDisplay} 只)`
  }
}

// ---------- 刷新行情 ----------
async function refresh() {
  const { codes } = getConfig()
  if (codes.length === 0) {
    latestQuotes = {}
    render()
    return
  }

  try {
    latestQuotes = await fetchQuotes(codes)
  } catch (err) {
    console.error('股票行情刷新失败:', err)
  }
  // 检测价格告警
  detectAlerts()
  render()
  // 同步刷新已打开的详情面板
  refreshAllPanels()
}

// ---------- 价格告警检测 ----------
function detectAlerts() {
  const { alerts } = getConfig()
  if (!alerts || alerts.length === 0) {
    alertingCodes.clear()
    return
  }

  const hits = checkAlerts(alerts, latestQuotes)
  const currentKeys = new Set(hits.map((h) => h.key))

  // 更新当前处于告警状态的股票代码 (用于状态栏高亮)
  alertingCodes = new Set(hits.map((h) => h.rule.code.trim()))

  // 弹通知: 只对本轮"新触发"(之前未触发过)的告警弹一次
  for (const hit of hits) {
    if (!firedAlerts.has(hit.key)) {
      firedAlerts.add(hit.key)
      const dir = hit.rule.condition === 'above' ? '涨破' : '跌破'
      vscode.window.showWarningMessage(
        `⚠️ ${hit.quote.name} (${hit.rule.code}) ${dir}阈值 ${hit.rule.price}，现价 ${hit.quote.price}`
      )
    }
  }

  // 清除已不再触发的告警 key, 使其价格再次触及时可重新提醒
  for (const key of [...firedAlerts]) {
    if (!currentKeys.has(key)) {
      firedAlerts.delete(key)
    }
  }
}

// ---------- 启动/重启定时器 ----------
function restartTimer() {
  if (refreshTimer) {
    clearInterval(refreshTimer)
    refreshTimer = undefined
  }

  const { refreshInterval, refreshOutsideTradingHours } = getConfig()

  // 立即拉取一次
  refresh()

  refreshTimer = setInterval(() => {
    if (refreshOutsideTradingHours || isMarketOpen()) {
      refresh()
    }
  }, Math.max(1, refreshInterval) * 1000)
}

// ---------- 插件激活 ----------
export function activate(context: vscode.ExtensionContext) {
  // 恢复上次的显示/隐藏状态
  visible = context.globalState.get<boolean>(VISIBLE_STATE_KEY, true)

  // 创建切换按钮 (最左侧)
  toggleItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Left,
    1001
  )
  toggleItem.command = 'stockStatusBar.toggle'
  context.subscriptions.push(toggleItem)

  // 命令: 显示/隐藏切换
  context.subscriptions.push(
    vscode.commands.registerCommand('stockStatusBar.toggle', () => {
      visible = !visible
      context.globalState.update(VISIBLE_STATE_KEY, visible)
      render()
    })
  )

  // 命令: 立即刷新
  context.subscriptions.push(
    vscode.commands.registerCommand('stockStatusBar.refresh', () => {
      refresh()
    })
  )

  // 命令: 打开单只股票详情面板
  context.subscriptions.push(
    vscode.commands.registerCommand('stockStatusBar.openDetail', (code: string) => {
      if (code) {
        openStockPanel(code)
      }
    })
  )

  // 命令: 配置自选股 (跳转到设置)
  context.subscriptions.push(
    vscode.commands.registerCommand('stockStatusBar.configure', () => {
      vscode.commands.executeCommand(
        'workbench.action.openSettings',
        'stockStatusBar.codes'
      )
    })
  )

  // 命令: 配置价格告警 (跳转到设置)
  context.subscriptions.push(
    vscode.commands.registerCommand('stockStatusBar.configureAlerts', () => {
      vscode.commands.executeCommand(
        'workbench.action.openSettings',
        'stockStatusBar.alerts'
      )
    })
  )

  // 命令: 添加自选股 (命令面板输入代码)
  context.subscriptions.push(
    vscode.commands.registerCommand('stockStatusBar.addStock', async () => {
      const input = await vscode.window.showInputBox({
        title: '添加自选股',
        prompt: '输入股票/ETF/可转债代码 (A股6位, 港股5位, 北交所8/4开头)',
        placeHolder: '如: 600519, 510300, 00700',
        validateInput: (value) => {
          const v = (value || '').trim().toLowerCase()
          if (!v) return '代码不能为空'
          if (/^(sh|sz|bj|hk)\d+$/.test(v)) return null
          if (/^\d{5}$/.test(v) || /^\d{6}$/.test(v)) return null
          return '代码格式不正确 (应为5位或6位数字, 或带 sh/sz/bj/hk 前缀)'
        },
      })
      if (!input) return

      const code = input.trim()
      const cfg = vscode.workspace.getConfiguration(CONFIG_SECTION)
      const codes = cfg.get<string[]>('codes', [])
      if (codes.includes(code)) {
        vscode.window.showInformationMessage(`${code} 已在自选股列表中`)
        return
      }

      const next = [...codes, code]
      await cfg.update('codes', next, vscode.ConfigurationTarget.Global)
      // 立即拉取一次, 确认能查到
      const quotes = await fetchQuotes([code])
      const q = quotes[code]
      if (q) {
        vscode.window.showInformationMessage(
          `已添加 ${q.name} (${code})，现价 ${q.price}`
        )
      } else {
        vscode.window.showWarningMessage(
          `已添加 ${code}，但暂未查到行情，请确认代码是否正确`
        )
      }
    })
  )

  // 命令: 删除自选股 (从列表选择)
  context.subscriptions.push(
    vscode.commands.registerCommand('stockStatusBar.removeStock', async () => {
      const cfg = vscode.workspace.getConfiguration(CONFIG_SECTION)
      const codes = cfg.get<string[]>('codes', [])
      if (codes.length === 0) {
        vscode.window.showInformationMessage('自选股列表为空')
        return
      }

      // 用当前行情构造带名称的选项, 方便识别
      const items: vscode.QuickPickItem[] = codes.map((code) => {
        const q = latestQuotes[code]
        return {
          label: code,
          description: q ? `${q.name}  ${q.price}` : '(暂无行情)',
        }
      })

      const picked = await vscode.window.showQuickPick(items, {
        title: '删除自选股',
        placeHolder: '选择要删除的股票 (可多选)',
        canPickMany: true,
      })
      if (!picked || picked.length === 0) return

      const removeSet = new Set(picked.map((p) => p.label))
      const next = codes.filter((c) => !removeSet.has(c))
      await cfg.update('codes', next, vscode.ConfigurationTarget.Global)
      vscode.window.showInformationMessage(
        `已删除 ${picked.length} 只自选股`
      )
    })
  )

  // 监听配置变化, 自动重启定时器
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration(CONFIG_SECTION)) {
        restartTimer()
      }
    })
  )

  // 启动
  restartTimer()
}

// ---------- 插件停用 ----------
export function deactivate() {
  if (refreshTimer) {
    clearInterval(refreshTimer)
    refreshTimer = undefined
  }
  statusBarItems.forEach((item) => item.dispose())
  statusBarItems = []
  if (toggleItem) {
    toggleItem.dispose()
  }
}
