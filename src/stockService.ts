// 行情核心逻辑 (从 server/index.cjs 迁移而来)
// VSCode 插件运行在 Node 环境, 无浏览器 CORS 限制, 可直接请求新浪接口。
//
// 三个核心能力:
//   requestSina  - 请求新浪接口 + GBK 解码
//   parseOne     - 解析单条行情
//   candidatesFor - 智能前缀探测 (sh/sz/bj/hk)

import * as http from 'http'
import * as https from 'https'
import * as iconv from 'iconv-lite'

export interface StockQuote {
  name: string
  open: number
  prevClose: number
  price: number
  high: number
  low: number
  volume: string
  turnover?: string
  date: string
  time: string
  sinaCode?: string // 最终命中的新浪代码 (如 sh600519)
  // ---- 估值 / 财务指标 (来自腾讯接口 qt.gtimg.cn) ----
  pe?: number // 市盈率(TTM), ETF/无数据时为 undefined
  pb?: number // 市净率, 港股因字段错位不提供
  marketCap?: number // 总市值 (亿元)
  circMarketCap?: number // 流通市值 (亿元)
  turnoverRate?: number // 换手率 (%)
  amplitude?: number // 振幅 (%)
  volumeRatio?: number // 量比, 港股不提供
}

// ---------- 价格告警 ----------

export interface AlertRule {
  code: string
  condition: 'above' | 'below'
  price: number
}

// 告警触发结果
export interface AlertHit {
  rule: AlertRule
  quote: StockQuote
  // 唯一键, 用于去重 (同一规则同一方向只提醒一次)
  key: string
}

// 检测一批告警规则是否触发
// quotes: 原始代码 -> StockQuote|null 映射 (来自 fetchQuotes)
// 返回所有当前处于"已触发"状态的告警
export function checkAlerts(
  rules: AlertRule[],
  quotes: Record<string, StockQuote | null>
): AlertHit[] {
  const hits: AlertHit[] = []
  for (const rule of rules) {
    if (!rule || !rule.code || typeof rule.price !== 'number') continue
    const quote = quotes[rule.code.trim()]
    if (!quote || quote.price == null || quote.price <= 0) continue

    const triggered =
      rule.condition === 'above'
        ? quote.price >= rule.price
        : quote.price <= rule.price

    if (triggered) {
      hits.push({
        rule,
        quote,
        key: `${rule.code}|${rule.condition}|${rule.price}`,
      })
    }
  }
  return hits
}

// 向新浪接口请求一批代码, 返回解码后的原始文本
function requestSina(codes: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const options: http.RequestOptions = {
      hostname: 'hq.sinajs.cn',
      path: `/list=${codes}`,
      headers: {
        Referer: 'https://finance.sina.com.cn',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
    }

    http
      .get(options, (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk))
        response.on('end', () => {
          const buffer = Buffer.concat(chunks)
          resolve(iconv.decode(buffer, 'gbk'))
        })
      })
      .on('error', reject)
  })
}

// 解析单条新浪数据 (sinaCode -> quote 对象或 null)
function parseOne(text: string, code: string): StockQuote | null {
  const regex = new RegExp(`var hq_str_${code}="(.*?)";`)
  const match = text.match(regex)
  if (!match || !match[1]) return null

  const fields = match[1].split(',')
  if (fields.length < 4) return null // 数据太短, 视为无效

  if (code.startsWith('hk')) {
    const q: StockQuote = {
      name: fields[1] || '',
      open: parseFloat(fields[2]) || 0,
      prevClose: parseFloat(fields[3]) || 0,
      high: parseFloat(fields[4]) || 0,
      low: parseFloat(fields[5]) || 0,
      price: parseFloat(fields[6]) || 0,
      volume: fields[12] || '0',
      date: fields[17] || '',
      time: fields[18] || '',
    }
    return q.name ? q : null
  }

  // A股 / ETF / 可转债 / 北交所 等
  const q: StockQuote = {
    name: fields[0] || '',
    open: parseFloat(fields[1]) || 0,
    prevClose: parseFloat(fields[2]) || 0,
    price: parseFloat(fields[3]) || 0,
    high: parseFloat(fields[4]) || 0,
    low: parseFloat(fields[5]) || 0,
    volume: fields[8] || '0',
    turnover: fields[9] || '0',
    date: fields[30] || '',
    time: fields[31] || '',
  }
  // 名称为空视为无效 (前缀猜错时新浪会返回空字符串)
  return q.name ? q : null
}

// 生成某个用户输入代码的候选新浪代码列表 (按可能性排序)
function candidatesFor(rawCode: string): string[] {
  const code = String(rawCode).trim().toLowerCase()
  if (!code) return []

  // 已带前缀
  if (/^(sh|sz|bj|hk)\d+$/.test(code)) return [code]

  // 港股: 5 位数字
  if (/^\d{5}$/.test(code)) return ['hk' + code]

  // 6 位数字: A股/ETF/可转债/北交所, 按首位排优先级后仍全量兜底探测
  if (/^\d{6}$/.test(code)) {
    const first = code[0]
    let order: string[]
    if (first === '6' || first === '5' || first === '9' || first === '7') {
      order = ['sh', 'sz', 'bj'] // 沪市优先
    } else if (first === '8' || first === '4') {
      order = ['bj', 'sz', 'sh'] // 北交所优先
    } else {
      order = ['sz', 'sh', 'bj'] // 0/1/2/3 深市优先
    }
    return order.map((p) => p + code)
  }

  return []
}

// ---------- 腾讯行情接口 (含估值指标) ----------
// qt.gtimg.cn 一次返回价格 + 市盈率/市净率/市值/换手率等全部指标, GBK 编码。
// 字段索引 (已实测确认):
//   [1]名称 [3]现价 [4]昨收 [5]今开 [6]成交量(手)
//   [30]时间 [31]涨跌额 [32]涨跌幅 [33]最高 [34]最低 [37]成交额(万)
//   [38]换手率 [39]市盈率TTM [43]振幅 [44]流通市值(亿) [45]总市值(亿)
//   [46]市净率 [49]量比
// 注意: 港股(hk)从 [46] 起字段错位, 市净率/量比不可用 (置空)。

// 请求腾讯行情接口 (GBK 解码)
function requestTencentQuote(codes: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const options: https.RequestOptions = {
      hostname: 'qt.gtimg.cn',
      path: `/q=${codes}`,
      headers: {
        Referer: 'https://gu.qq.com',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
    }

    https
      .get(options, (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk))
        response.on('end', () => {
          resolve(iconv.decode(Buffer.concat(chunks), 'gbk'))
        })
      })
      .on('error', reject)
  })
}

// 把腾讯时间 20260703095442 (YYYYMMDDHHMMSS) 拆成 date + time
function parseTencentTime(raw: string): { date: string; time: string } {
  const s = String(raw || '').trim()
  // 港股格式: 2026/07/03 09:39:37
  if (s.includes('/') || s.includes(' ')) {
    const parts = s.split(' ')
    return { date: (parts[0] || '').replace(/\//g, '-'), time: parts[1] || '' }
  }
  // A股格式: 20260703095442
  if (/^\d{14}$/.test(s)) {
    const date = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`
    const time = `${s.slice(8, 10)}:${s.slice(10, 12)}:${s.slice(12, 14)}`
    return { date, time }
  }
  return { date: '', time: '' }
}

// 数值解析: 非法/空/NaN 返回 undefined
function toNum(v: string | undefined): number | undefined {
  if (v == null || v === '') return undefined
  const n = parseFloat(v)
  return isNaN(n) ? undefined : n
}

// 解析腾讯返回的单条数据 (v_sh600519="...")
function parseTencentQuote(text: string, code: string): StockQuote | null {
  const regex = new RegExp(`v_${code}="(.*?)";`)
  const match = text.match(regex)
  if (!match || !match[1]) return null

  const f = match[1].split('~')
  if (f.length < 10 || !f[1]) return null // 数据太短或无名称, 视为无效

  const isHk = code.startsWith('hk')
  const { date, time } = parseTencentTime(f[30])

  const q: StockQuote = {
    name: f[1] || '',
    price: parseFloat(f[3]) || 0,
    prevClose: parseFloat(f[4]) || 0,
    open: parseFloat(f[5]) || 0,
    high: parseFloat(f[33]) || 0,
    low: parseFloat(f[34]) || 0,
    volume: f[6] || '0',
    turnover: f[37] || '0',
    date,
    time,
    // 估值指标
    turnoverRate: toNum(f[38]),
    pe: toNum(f[39]),
    amplitude: toNum(f[43]),
    circMarketCap: toNum(f[44]),
    marketCap: toNum(f[45]),
    // 港股 [46]/[49] 字段错位, 不取市净率/量比
    pb: isHk ? undefined : toNum(f[46]),
    volumeRatio: isHk ? undefined : toNum(f[49]),
  }

  return q.name ? q : null
}

// 批量获取行情: 传入原始代码数组, 返回 原始代码 -> StockQuote|null 的映射
// 改用腾讯接口, 一次拿到价格 + 估值指标 (含市盈率/市净率/市值/换手率等)
export async function fetchQuotes(
  rawCodes: string[]
): Promise<Record<string, StockQuote | null>> {
  const codes = rawCodes.map((c) => c.trim()).filter(Boolean)
  if (codes.length === 0) return {}

  // 1) 为每个原始代码生成候选前缀列表 (复用智能探测)
  const candMap: Record<string, string[]> = {}
  const allSinaCodes = new Set<string>()
  codes.forEach((raw) => {
    const cands = candidatesFor(raw)
    candMap[raw] = cands
    cands.forEach((c) => allSinaCodes.add(c))
  })

  if (allSinaCodes.size === 0) return {}

  // 2) 一次性请求所有候选代码 (腾讯接口)
  const text = await requestTencentQuote([...allSinaCodes].join(','))

  // 3) 对每个原始代码, 按候选顺序取第一个有效结果
  const data: Record<string, StockQuote | null> = {}
  codes.forEach((raw) => {
    let hit: StockQuote | null = null
    for (const sinaCode of candMap[raw]) {
      const quote = parseTencentQuote(text, sinaCode)
      if (quote) {
        hit = { ...quote, sinaCode }
        break
      }
    }
    data[raw] = hit
  })

  return data
}

// ---------- K 线数据 ----------

export interface KlineBar {
  date: string
  open: number
  close: number
  high: number
  low: number
  volume: number
}

// 请求腾讯接口 (https, 返回 JSON 文本)
function requestTencent(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    https
      .get(url, (response) => {
        let data = ''
        response.on('data', (chunk) => (data += chunk))
        response.on('end', () => resolve(data))
      })
      .on('error', reject)
  })
}

// K 线周期
export type KlinePeriod = 'day' | 'week' | 'month'

// 分时数据点
export interface IntradayPoint {
  time: string // HH:MM
  price: number // 当时价格
  volume: number // 累计成交量 (手)
}

// 拉取 K 线数据 (前复权), 支持日/周/月周期
// rawCode: 原始代码 (如 600519), 内部会用智能探测确定最终 sinaCode
// period: 周期 day/week/month (默认 day)
// count: 拉取最近多少根 K 线 (默认 60)
export async function fetchKline(
  rawCode: string,
  period: KlinePeriod = 'day',
  count = 60
): Promise<{ sinaCode: string; name: string; bars: KlineBar[] } | null> {
  // 先用行情接口确定命中的 sinaCode 与名称
  const quotes = await fetchQuotes([rawCode])
  const quote = quotes[rawCode]
  if (!quote || !quote.sinaCode) return null

  const sinaCode = quote.sinaCode
  const url =
    `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get` +
    `?param=${sinaCode},${period},,,${count},qfq`

  try {
    const text = await requestTencent(url)
    const json = JSON.parse(text)
    const node = json?.data?.[sinaCode]
    // 前复权数据在 qfqday/qfqweek/qfqmonth, 无复权在 day/week/month
    const rows: string[][] =
      node?.[`qfq${period}`] || node?.[period] || []
    const bars: KlineBar[] = rows.map((r) => ({
      date: r[0],
      open: parseFloat(r[1]),
      close: parseFloat(r[2]),
      high: parseFloat(r[3]),
      low: parseFloat(r[4]),
      volume: parseFloat(r[5]),
    }))
    return { sinaCode, name: quote.name, bars }
  } catch (err) {
    console.error('K线数据获取失败:', err)
    return null
  }
}

// 拉取当日分时数据 (1 分钟走势)
// 返回分时点数组 + 昨收基准线
export async function fetchIntraday(
  rawCode: string
): Promise<{
  sinaCode: string
  name: string
  prevClose: number
  points: IntradayPoint[]
} | null> {
  // 先用行情接口确定命中的 sinaCode / 名称 / 昨收
  const quotes = await fetchQuotes([rawCode])
  const quote = quotes[rawCode]
  if (!quote || !quote.sinaCode) return null

  const sinaCode = quote.sinaCode
  const url = `https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=${sinaCode}`

  try {
    const text = await requestTencent(url)
    const json = JSON.parse(text)
    // 分时数据在 data.<code>.data.data, 每条 "0930 1205.24 390 47004360.12"
    const rows: string[] = json?.data?.[sinaCode]?.data?.data || []
    const points: IntradayPoint[] = rows.map((line) => {
      const parts = String(line).trim().split(/\s+/)
      const t = parts[0] || '' // HHMM
      const time =
        t.length === 4 ? `${t.slice(0, 2)}:${t.slice(2, 4)}` : t
      return {
        time,
        price: parseFloat(parts[1]) || 0,
        volume: parseFloat(parts[2]) || 0,
      }
    })
    return {
      sinaCode,
      name: quote.name,
      prevClose: quote.prevClose || 0,
      points,
    }
  } catch (err) {
    console.error('分时数据获取失败:', err)
    return null
  }
}

// A 股交易时间判断: 周一至周五 9:30-11:30, 13:00-15:00 (北京时间)
export function isMarketOpen(): boolean {
  const now = new Date()
  const utc = now.getTime() + now.getTimezoneOffset() * 60000
  const beijing = new Date(utc + 8 * 60 * 60000)

  const day = beijing.getDay()
  if (day === 0 || day === 6) return false // 周末休市

  const minutes = beijing.getHours() * 60 + beijing.getMinutes()
  const morningOpen = 9 * 60 + 30 // 09:30
  const morningClose = 11 * 60 + 30 // 11:30
  const afternoonOpen = 13 * 60 // 13:00
  const afternoonClose = 15 * 60 // 15:00

  return (
    (minutes >= morningOpen && minutes <= morningClose) ||
    (minutes >= afternoonOpen && minutes <= afternoonClose)
  )
}
