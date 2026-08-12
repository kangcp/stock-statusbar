// 股票详情 Webview 面板
//
// 点击状态栏某只股票时打开: 展示实时行情 + 多周期图表 (ECharts CDN)。
// 支持: 分时 / 日K / 周K / 月K 切换; K线叠加 MA5/10/20/60 均线; 底部 MACD 副图。
// 同一只股票复用同一个面板; 不同股票各开一个面板。

import * as vscode from 'vscode'
import {
  fetchKline,
  fetchIntraday,
  fetchQuotes,
  StockQuote,
  KlineBar,
  IntradayPoint,
  KlinePeriod,
} from './stockService'

// 已打开的面板缓存: code -> WebviewPanel
const panels = new Map<string, vscode.WebviewPanel>()
// 每个面板当前选中的周期: code -> 'minute'|'day'|'week'|'month'
const panelPeriods = new Map<string, string>()

// 打开或聚焦某只股票的详情面板
export async function openStockPanel(code: string): Promise<void> {
  // 已存在则聚焦
  const existing = panels.get(code)
  if (existing) {
    existing.reveal(vscode.ViewColumn.Active)
    await refreshPanel(code)
    return
  }

  const panel = vscode.window.createWebviewPanel(
    'stockDetail',
    `股票 ${code}`,
    vscode.ViewColumn.Active,
    {
      enableScripts: true,
      retainContextWhenHidden: true,
    }
  )

  panels.set(code, panel)
  if (!panelPeriods.has(code)) panelPeriods.set(code, 'day')

  panel.onDidDispose(() => {
    panels.delete(code)
    panelPeriods.delete(code)
  })

  // 处理来自 Webview 的消息 (手动刷新 / 切换周期)
  panel.webview.onDidReceiveMessage(async (msg) => {
    if (msg?.type === 'refresh') {
      await refreshPanel(code)
    } else if (msg?.type === 'switchPeriod' && msg.period) {
      panelPeriods.set(code, msg.period)
      await refreshPanel(code)
    }
  })

  // 初次渲染骨架 HTML
  panel.webview.html = getHtml(code)

  // 拉取数据并推送到 Webview
  await refreshPanel(code)
}

// 刷新指定面板的数据 (按当前周期)
async function refreshPanel(code: string): Promise<void> {
  const panel = panels.get(code)
  if (!panel) return

  const period = panelPeriods.get(code) || 'day'
  const showSignals = vscode.workspace
    .getConfiguration('stockStatusBar')
    .get<boolean>('showSignals', true)

  try {
    // 顶部行情始终拉取
    const quotes = await fetchQuotes([code])
    const quote = quotes[code]
    if (quote?.name) {
      panel.title = `${quote.name} ${code}`
    }

    if (period === 'minute') {
      // 分时数据
      const intraday = await fetchIntraday(code)
      panel.webview.postMessage({
        type: 'intraday',
        quote,
        name: quote?.name || intraday?.name || code,
        prevClose: intraday?.prevClose ?? quote?.prevClose ?? 0,
        points: intraday?.points || [],
        period,
      })
    } else {
      // K 线数据 (日/周/月)
      const kline = await fetchKline(code, period as KlinePeriod, 120)
      panel.webview.postMessage({
        type: 'kline',
        quote,
        name: quote?.name || kline?.name || code,
        bars: kline?.bars || [],
        period,
        showSignals,
      })
    }
  } catch (err) {
    panel.webview.postMessage({
      type: 'error',
      message: err instanceof Error ? err.message : '数据获取失败',
    })
  }
}

// 供外部 (定时器) 刷新所有已打开面板
export async function refreshAllPanels(): Promise<void> {
  for (const code of panels.keys()) {
    await refreshPanel(code)
  }
}

// 生成 Webview HTML (ECharts 从 CDN 加载)
function getHtml(code: string): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>股票详情 ${code}</title>
<script src="https://cdn.jsdelivr.net/npm/echarts@5/dist/echarts.min.js"></script>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Microsoft YaHei', sans-serif;
    background: #1e1e1e;
    color: #ccc;
    padding: 16px;
  }
  .header {
    display: flex;
    align-items: baseline;
    gap: 12px;
    margin-bottom: 4px;
  }
  .name { font-size: 22px; font-weight: 600; color: #fff; }
  .code { font-size: 14px; color: #888; }
  .price-row {
    display: flex;
    align-items: baseline;
    gap: 16px;
    margin-bottom: 16px;
  }
  .price { font-size: 32px; font-weight: 700; font-variant-numeric: tabular-nums; }
  .change { font-size: 16px; font-weight: 500; }
  .up { color: #ff5252; }
  .down { color: #00e676; }
  .flat { color: #888; }
  .stats {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 8px;
    margin-bottom: 16px;
  }
  .verdict {
    border-radius: 8px;
    padding: 10px 14px;
    margin-bottom: 16px;
    font-size: 14px;
    font-weight: 500;
    border: 1px solid #333;
    line-height: 1.5;
  }
  .verdict.verdict-buy { background: rgba(0,176,80,0.12); border-color: #00b050; color: #4ade80; }
  .verdict.verdict-sell { background: rgba(255,59,59,0.12); border-color: #ff3b3b; color: #ff8a8a; }
  .verdict.verdict-neutral { background: #252526; color: #aaa; }
  .stat {
    background: #252526;
    border: 1px solid #333;
    border-radius: 8px;
    padding: 8px 12px;
  }
  .stat .label { font-size: 12px; color: #888; }
  .stat .value { font-size: 16px; color: #fff; font-variant-numeric: tabular-nums; }
  .toolbar {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 12px;
  }
  .periods { display: flex; gap: 4px; }
  .periods button {
    background: #2d2d30;
    color: #bbb;
    border: 1px solid #3a3a3a;
    border-radius: 6px;
    padding: 5px 14px;
    cursor: pointer;
    font-size: 13px;
  }
  .periods button.active {
    background: #3a7bd5;
    color: #fff;
    border-color: #3a7bd5;
  }
  .periods button:hover:not(.active) { background: #37373a; }
  .spacer { flex: 1; }
  button.refresh {
    background: #3a7bd5;
    color: #fff;
    border: none;
    border-radius: 6px;
    padding: 6px 14px;
    cursor: pointer;
    font-size: 13px;
  }
  button.refresh:hover { opacity: 0.85; }
  #chart { width: 100%; height: 480px; }
  .loading { color: #888; padding: 20px 0; }
</style>
</head>
<body>
  <div class="header">
    <span class="name" id="name">加载中...</span>
    <span class="code" id="code">${code}</span>
  </div>
  <div class="price-row">
    <span class="price" id="price">--</span>
    <span class="change" id="change">--</span>
  </div>
  <div class="verdict" id="verdict" style="display:none"></div>
  <div class="stats" id="stats"></div>
  <div class="toolbar">
    <div class="periods" id="periods">
      <button data-period="minute">分时</button>
      <button data-period="day" class="active">日K</button>
      <button data-period="week">周K</button>
      <button data-period="month">月K</button>
    </div>
    <div class="spacer"></div>
    <button class="refresh" id="refreshBtn">刷新</button>
  </div>
  <div id="chart"></div>
  <div class="loading" id="loading">正在加载图表数据...</div>

<script>
  const vscode = acquireVsCodeApi()
  let chart = null
  let currentPeriod = 'day'
  // 记录当前缩放位置 (dataZoom 的 start/end), 用于刷新时保持不变
  let zoomStart = 50
  let zoomEnd = 100
  // 记录上次渲染的图表类型与周期, 用于区分"同周期刷新"和"切换周期"
  let lastChartKind = null // 'kline' | 'intraday'
  let lastPeriod = null

  // 初始化图表并挂载 dataZoom 事件监听(仅一次), 实时记录用户缩放位置
  function ensureChart() {
    if (!chart) {
      chart = echarts.init(document.getElementById('chart'), 'dark')
      chart.on('dataZoom', function() {
        const opt = chart.getOption()
        if (opt && opt.dataZoom && opt.dataZoom[0]) {
          const dz = opt.dataZoom[0]
          if (typeof dz.start === 'number') zoomStart = dz.start
          if (typeof dz.end === 'number') zoomEnd = dz.end
        }
      })
    }
  }

  // ---------- 周期切换按钮 ----------
  document.querySelectorAll('#periods button').forEach(function(btn) {
    btn.addEventListener('click', function() {
      const period = btn.getAttribute('data-period')
      if (period === currentPeriod) return
      currentPeriod = period
      document.querySelectorAll('#periods button').forEach(function(b) {
        b.classList.toggle('active', b === btn)
      })
      document.getElementById('loading').style.display = 'block'
      document.getElementById('loading').textContent = '正在加载图表数据...'
      vscode.postMessage({ type: 'switchPeriod', period: period })
    })
  })

  document.getElementById('refreshBtn').addEventListener('click', function() {
    vscode.postMessage({ type: 'refresh' })
  })

  // ---------- 格式化 ----------
  function fmtNum(n) {
    if (n == null || isNaN(n)) return '--'
    return Number(n).toFixed(Number(n) >= 100 ? 2 : 3)
  }
  function fmtVal(n) {
    if (n == null || isNaN(n)) return '--'
    return Number(n).toFixed(2)
  }
  function fmtPct(n) {
    if (n == null || isNaN(n)) return '--'
    return Number(n).toFixed(2) + '%'
  }
  function fmtCap(n) {
    if (n == null || isNaN(n)) return '--'
    const v = Number(n)
    if (v >= 10000) return (v / 10000).toFixed(2) + '万亿'
    return v.toFixed(2) + '亿'
  }

  // ---------- 顶部行情 + 估值 ----------
  function renderQuote(quote, name) {
    document.getElementById('name').textContent = name || '--'
    if (!quote) {
      document.getElementById('price').textContent = '--'
      return
    }
    const price = quote.price
    const prev = quote.prevClose
    const amt = price - prev
    const pct = prev > 0 ? (amt / prev) * 100 : 0
    const cls = amt > 0 ? 'up' : amt < 0 ? 'down' : 'flat'
    const arrow = amt > 0 ? '▲' : amt < 0 ? '▼' : ''
    const sign = amt >= 0 ? '+' : ''

    const priceEl = document.getElementById('price')
    priceEl.textContent = fmtNum(price)
    priceEl.className = 'price ' + cls

    const changeEl = document.getElementById('change')
    changeEl.textContent = arrow + ' ' + sign + amt.toFixed(2) + ' (' + sign + pct.toFixed(2) + '%)'
    changeEl.className = 'change ' + cls

    const stats = [
      ['今开', fmtNum(quote.open)],
      ['昨收', fmtNum(quote.prevClose)],
      ['最高', fmtNum(quote.high)],
      ['最低', fmtNum(quote.low)],
      ['市盈率(TTM)', fmtVal(quote.pe)],
      ['市净率', fmtVal(quote.pb)],
      ['总市值', fmtCap(quote.marketCap)],
      ['流通市值', fmtCap(quote.circMarketCap)],
      ['换手率', fmtPct(quote.turnoverRate)],
      ['振幅', fmtPct(quote.amplitude)],
      ['量比', fmtVal(quote.volumeRatio)],
    ]
    document.getElementById('stats').innerHTML = stats.map(function(s) {
      return '<div class="stat"><div class="label">' + s[0] + '</div><div class="value">' + s[1] + '</div></div>'
    }).join('')
  }

  // ---------- 计算 MA 均线 ----------
  function calcMA(closes, n) {
    const res = []
    for (let i = 0; i < closes.length; i++) {
      if (i < n - 1) { res.push('-'); continue }
      let sum = 0
      for (let j = 0; j < n; j++) sum += closes[i - j]
      res.push(+(sum / n).toFixed(3))
    }
    return res
  }

  // ---------- 计算 MACD (EMA12/26, DIF, DEA, HIST) ----------
  function calcMACD(closes) {
    const ema = function(arr, n) {
      const k = 2 / (n + 1)
      const out = []
      let prev = arr[0]
      for (let i = 0; i < arr.length; i++) {
        prev = i === 0 ? arr[0] : arr[i] * k + prev * (1 - k)
        out.push(prev)
      }
      return out
    }
    const ema12 = ema(closes, 12)
    const ema26 = ema(closes, 26)
    const dif = closes.map(function(_, i) { return +(ema12[i] - ema26[i]).toFixed(3) })
    const dea = ema(dif, 9).map(function(v) { return +v.toFixed(3) })
    const hist = dif.map(function(d, i) { return +((d - dea[i]) * 2).toFixed(3) })
    return { dif: dif, dea: dea, hist: hist }
  }

  // ---------- 计算买卖信号 (均线金叉/死叉 + MACD 双重确认) ----------
  // 买入 B: MA5 上穿 MA10(金叉) 且 近 lookback 根内 MACD 也金叉(DIF 上穿 DEA)
  // 卖出 S: MA5 下穿 MA10(死叉) 且 近 lookback 根内 MACD 也死叉(DIF 下穿 DEA)
  // dates: 日期数组; candle: [open, close, low, high]; macd: {dif, dea, hist}
  function calcSignals(dates, ma5, ma10, candle, macd) {
    const markData = []
    const dif = macd.dif, dea = macd.dea
    const lookback = 3
    // 判断窗口 [i-lookback, i] 内 MACD 是否发生金叉(up=true)/死叉(up=false)
    function macdCross(i, up) {
      for (let k = Math.max(1, i - lookback); k <= i; k++) {
        const d0 = dif[k - 1], d1 = dif[k], e0 = dea[k - 1], e1 = dea[k]
        if (typeof d0 !== 'number' || typeof d1 !== 'number' ||
            typeof e0 !== 'number' || typeof e1 !== 'number') continue
        if (up && d0 <= e0 && d1 > e1) return true
        if (!up && d0 >= e0 && d1 < e1) return true
      }
      return false
    }
    for (let i = 1; i < ma5.length; i++) {
      const a0 = ma5[i - 1], a1 = ma5[i]
      const b0 = ma10[i - 1], b1 = ma10[i]
      // 任一均线值无效('-'或非数字)时跳过
      if (typeof a0 !== 'number' || typeof a1 !== 'number' ||
          typeof b0 !== 'number' || typeof b1 !== 'number') continue

      if (a0 <= b0 && a1 > b1 && macdCross(i, true)) {
        // 金叉买入: 标在当日最低价(candle[i][2])下方, 绿色 B
        markData.push({
          name: 'B',
          coord: [dates[i], candle[i][2]],
          value: 'B',
          symbol: 'pin',
          symbolSize: 28,
          symbolOffset: [0, '70%'],
          itemStyle: { color: '#00b050' },
          label: { show: true, color: '#fff', fontSize: 11, fontWeight: 'bold', formatter: 'B' },
        })
      } else if (a0 >= b0 && a1 < b1 && macdCross(i, false)) {
        // 死叉卖出: 标在当日最高价(candle[i][3])上方, 红色 S
        markData.push({
          name: 'S',
          coord: [dates[i], candle[i][3]],
          value: 'S',
          symbol: 'pin',
          symbolSize: 28,
          symbolRotate: 180,
          symbolOffset: [0, '-70%'],
          itemStyle: { color: '#ff3b3b' },
          label: { show: true, color: '#fff', fontSize: 11, fontWeight: 'bold', formatter: 'S', rotate: 180 },
        })
      }
    }
    return markData
  }

  // ---------- 生成当前研判横幅 (当天要不要买) ----------
  // 综合: 最近信号方向/日期 + 均线多空(MA5 vs MA10) + MACD 多空(DIF vs DEA)
  function renderVerdict(dates, ma5, ma10, macd, signalPoints, showSignals) {
    const el = document.getElementById('verdict')
    if (!el) return
    if (showSignals === false || !dates || dates.length === 0) {
      el.style.display = 'none'
      return
    }
    el.style.display = 'block'

    // 从数组末尾取最后一个有效数字
    function lastValid(arr) {
      for (let i = arr.length - 1; i >= 0; i--) {
        if (typeof arr[i] === 'number') return arr[i]
      }
      return null
    }
    const lastDate = dates[dates.length - 1]
    const last = signalPoints.length ? signalPoints[signalPoints.length - 1] : null
    const ma5v = lastValid(ma5), ma10v = lastValid(ma10)
    const maBull = (ma5v != null && ma10v != null) ? ma5v > ma10v : null
    const difv = lastValid(macd.dif), deav = lastValid(macd.dea)
    const macdBull = (difv != null && deav != null) ? difv > deav : null
    const maTxt = maBull == null ? '' : (' · 均线' + (maBull ? '多头(MA5>MA10)' : '空头(MA5<MA10)'))
    const macdTxt = macdBull == null ? '' : (' · MACD' + (macdBull ? '多头' : '空头'))

    let text, cls
    if (!last) {
      text = '📊 当前研判：观望（近期无金叉/死叉双重确认信号）' + maTxt + macdTxt
      cls = 'verdict-neutral'
    } else {
      const isBuy = last.name === 'B'
      const sigDate = last.coord[0]
      const today = (sigDate === lastDate)
      cls = isBuy ? 'verdict-buy' : 'verdict-sell'
      const head = today
        ? (isBuy ? '⚡ 最新一根出现【买入 B】信号！' : '⚡ 最新一根出现【卖出 S】信号！')
        : ('📊 当前研判：' + (isBuy ? '买入/持有区' : '卖出/观望区'))
      text = head + ' · 最近信号 ' + (isBuy ? '买入B' : '卖出S') + ' @ ' + sigDate + maTxt + macdTxt
    }
    el.textContent = text
    el.className = 'verdict ' + cls
  }

  // ---------- 渲染 K 线图 (日/周/月) + MA + MACD ----------
  function renderKline(bars, period, showSignals) {
    const loading = document.getElementById('loading')
    if (!bars || bars.length === 0) {
      loading.style.display = 'block'
      loading.textContent = '暂无 K 线数据'
      return
    }
    loading.style.display = 'none'

    ensureChart()
    // 仅在"切换周期"或"图表类型变化"时清空并重置缩放;
    // 同周期定时刷新则保持用户当前缩放位置不变
    if (lastChartKind !== 'kline' || lastPeriod !== period) {
      zoomStart = 50
      zoomEnd = 100
      chart.clear()
    }
    lastChartKind = 'kline'
    lastPeriod = period

    const dates = bars.map(function(b) { return b.date })
    const closes = bars.map(function(b) { return b.close })
    // ECharts K 线数据格式: [open, close, low, high]
    const candle = bars.map(function(b) { return [b.open, b.close, b.low, b.high] })
    const volumes = bars.map(function(b) { return b.volume })
    const ma5 = calcMA(closes, 5)
    const ma10 = calcMA(closes, 10)
    const ma20 = calcMA(closes, 20)
    const ma60 = calcMA(closes, 60)
    const macd = calcMACD(closes)
    // 买卖信号 (均线金叉/死叉 + MACD 双重确认), showSignals 关闭时为空数组
    const signalPoints = showSignals !== false ? calcSignals(dates, ma5, ma10, candle, macd) : []
    // 顶部研判横幅 (当天要不要买)
    renderVerdict(dates, ma5, ma10, macd, signalPoints, showSignals)

    chart.setOption({
      backgroundColor: 'transparent',
      animation: false,
      legend: {
        top: 0,
        textStyle: { color: '#aaa' },
        data: ['MA5', 'MA10', 'MA20', 'MA60'],
      },
      tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      grid: [
        { left: 55, right: 20, top: 30, height: '52%' },
        { left: 55, right: 20, top: '66%', height: '12%' },
        { left: 55, right: 20, top: '82%', height: '13%' },
      ],
      xAxis: [
        { type: 'category', data: dates, boundaryGap: true, axisLine: { lineStyle: { color: '#555' } } },
        { type: 'category', gridIndex: 1, data: dates, axisLabel: { show: false }, axisLine: { lineStyle: { color: '#555' } } },
        { type: 'category', gridIndex: 2, data: dates, axisLabel: { show: false }, axisLine: { lineStyle: { color: '#555' } } },
      ],
      yAxis: [
        { scale: true, splitLine: { lineStyle: { color: '#333' } } },
        { gridIndex: 1, splitNumber: 2, axisLabel: { show: false }, splitLine: { show: false }, name: '量' },
        { gridIndex: 2, splitNumber: 2, axisLabel: { show: false }, splitLine: { show: false }, name: 'MACD' },
      ],
      dataZoom: [
        { type: 'inside', xAxisIndex: [0, 1, 2], start: zoomStart, end: zoomEnd },
        { show: true, xAxisIndex: [0, 1, 2], type: 'slider', bottom: 0, start: zoomStart, end: zoomEnd },
      ],
      series: [
        {
          name: 'K线', type: 'candlestick', data: candle,
          itemStyle: {
            color: '#ff5252', color0: '#00e676',
            borderColor: '#ff5252', borderColor0: '#00e676',
          },
          markPoint: {
            silent: true,
            data: signalPoints,
          },
        },
        { name: 'MA5', type: 'line', data: ma5, smooth: true, symbol: 'none', lineStyle: { width: 1, color: '#e6a23c' } },
        { name: 'MA10', type: 'line', data: ma10, smooth: true, symbol: 'none', lineStyle: { width: 1, color: '#409eff' } },
        { name: 'MA20', type: 'line', data: ma20, smooth: true, symbol: 'none', lineStyle: { width: 1, color: '#f56cff' } },
        { name: 'MA60', type: 'line', data: ma60, smooth: true, symbol: 'none', lineStyle: { width: 1, color: '#67c23a' } },
        {
          name: '成交量', type: 'bar', xAxisIndex: 1, yAxisIndex: 1, data: volumes,
          itemStyle: { color: '#5a7bb5' },
        },
        {
          name: 'MACD', type: 'bar', xAxisIndex: 2, yAxisIndex: 2, data: macd.hist,
          itemStyle: {
            color: function(p) { return p.data >= 0 ? '#ff5252' : '#00e676' },
          },
        },
        { name: 'DIF', type: 'line', xAxisIndex: 2, yAxisIndex: 2, data: macd.dif, symbol: 'none', lineStyle: { width: 1, color: '#e6a23c' } },
        { name: 'DEA', type: 'line', xAxisIndex: 2, yAxisIndex: 2, data: macd.dea, symbol: 'none', lineStyle: { width: 1, color: '#409eff' } },
      ],
    })
  }

  // ---------- 渲染分时图 ----------
  function renderIntraday(points, prevClose) {
    const loading = document.getElementById('loading')
    if (!points || points.length === 0) {
      loading.style.display = 'block'
      loading.textContent = '暂无分时数据'
      return
    }
    loading.style.display = 'none'

    ensureChart()
    // 分时图不显示买卖研判横幅
    const vEl = document.getElementById('verdict')
    if (vEl) vEl.style.display = 'none'
    // 分时图无缩放; 仅在从 K 线切换过来时清空一次
    if (lastChartKind !== 'intraday') {
      chart.clear()
    }
    lastChartKind = 'intraday'

    const times = points.map(function(p) { return p.time })
    const prices = points.map(function(p) { return p.price })
    // 分时量为累计量, 转为每分钟增量
    const vols = points.map(function(p, i) {
      if (i === 0) return p.volume
      return Math.max(0, p.volume - points[i - 1].volume)
    })
    const base = prevClose || prices[0]

    chart.setOption({
      backgroundColor: 'transparent',
      animation: false,
      tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      grid: [
        { left: 55, right: 55, top: 20, height: '62%' },
        { left: 55, right: 55, top: '78%', height: '16%' },
      ],
      xAxis: [
        { type: 'category', data: times, boundaryGap: false, axisLine: { lineStyle: { color: '#555' } } },
        { type: 'category', gridIndex: 1, data: times, axisLabel: { show: false }, axisLine: { lineStyle: { color: '#555' } } },
      ],
      yAxis: [
        {
          scale: true,
          splitLine: { lineStyle: { color: '#333' } },
        },
        { gridIndex: 1, splitNumber: 2, axisLabel: { show: false }, splitLine: { show: false } },
      ],
      series: [
        {
          name: '价格', type: 'line', data: prices, symbol: 'none', smooth: false,
          lineStyle: { width: 1.5, color: '#e6a23c' },
          areaStyle: { color: 'rgba(230,162,60,0.08)' },
          markLine: base ? {
            silent: true, symbol: 'none',
            lineStyle: { color: '#888', type: 'dashed' },
            data: [{ yAxis: base, label: { formatter: '昨收 ' + base } }],
          } : undefined,
        },
        {
          name: '成交量', type: 'bar', xAxisIndex: 1, yAxisIndex: 1, data: vols,
          itemStyle: { color: '#5a7bb5' },
        },
      ],
    })
  }

  // ---------- 接收数据 ----------
  window.addEventListener('message', function(event) {
    const msg = event.data
    if (msg.type === 'kline') {
      renderQuote(msg.quote, msg.name)
      renderKline(msg.bars, msg.period, msg.showSignals)
    } else if (msg.type === 'intraday') {
      renderQuote(msg.quote, msg.name)
      renderIntraday(msg.points, msg.prevClose)
    } else if (msg.type === 'error') {
      const loading = document.getElementById('loading')
      loading.style.display = 'block'
      loading.textContent = '错误: ' + msg.message
    }
  })

  window.addEventListener('resize', function() {
    if (chart) chart.resize()
  })
</script>
</body>
</html>`
}
