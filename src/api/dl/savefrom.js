// src/api/download/savefrom.js
const crypto = require('node:crypto')
const fs = require('node:fs')
const vm = require('node:vm')
const { Impit } = require('impit')

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'
const ORIGIN = 'https://savefrom.co.id'
const FETCH_TIMEOUT_MS = 25000

const impit = new Impit({ browser: 'chrome' })

let _session = null
const TTL = 5 * 60 * 1000

function fetchTimed(url, opts = {}, ms = FETCH_TIMEOUT_MS) {
  return impit.fetch(url, { ...opts, timeout: opts.timeout ?? ms })
}

async function getSessionConfig() {
  if (_session && Date.now() < _session.exp) return _session

  const page = await fetchTimed(`${ORIGIN}/`, {
    headers: { 'user-agent': UA, 'accept-language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7' },
  })
  if (!page.ok) throw new Error(`SaveFrom page HTTP ${page.status}`)
  const html = await page.text()

  const apiMatch = html.match(/API_URL:\s*["']([^"']+)["']/)
  const apiUrl = apiMatch ? apiMatch[1].replace(/\/$/, '') : 'https://api-wh.savefrom.co.id'

  const appMatch = html.match(/<script[^>]*src="([^"]*\/js\/app\.js[^"]*)"/)
  if (!appMatch) throw new Error('app.js no encontrado')
  const appUrl = appMatch[1].startsWith('http') ? appMatch[1] : `${ORIGIN}${appMatch[1]}`

  const appRes = await fetchTimed(appUrl, { headers: { 'user-agent': UA, referer: `${ORIGIN}/` } })
  if (!appRes.ok) throw new Error(`app.js HTTP ${appRes.status}`)
  const appJs = await appRes.text()

  const idMatch = appJs.match(/(\d+):"link\.chunk"/)
  if (!idMatch) throw new Error('Chunk link.chunk no encontrado')
  const chunkId = idMatch[1]

  const hashMatch = appJs.match(new RegExp(`\\b${chunkId}:"([a-f0-9]{8,})"`))
  if (!hashMatch) throw new Error(`Hash chunk ${chunkId} no encontrado`)
  const chunkUrl = `${ORIGIN}/js/link.chunk.js?ch=${hashMatch[1]}.js`

  const chunkRes = await fetchTimed(chunkUrl, { headers: { 'user-agent': UA, referer: `${ORIGIN}/` } })
  if (!chunkRes.ok) throw new Error(`link.chunk.js HTTP ${chunkRes.status}`)
  const chunkCode = await chunkRes.text()

  const chunks = []
  const ctx = vm.createContext({
    location: { hostname: 'savefrom.co.id', protocol: 'https:', origin: ORIGIN, href: `${ORIGIN}/` },
    navigator: { userAgent: UA, webdriver: false },
    document: { createElement: () => ({}) },
    crypto: crypto.webcrypto,
    fetch: (url, opts) => {
      const full = String(url).startsWith('/') ? `${ORIGIN}${url}` : url
      return fetchTimed(full, {
        ...opts,
        headers: { ...(opts?.headers || {}), 'user-agent': UA, referer: `${ORIGIN}/` },
      })
    },
    AbortController, Headers, Request, Response,
    TextEncoder, TextDecoder, atob, btoa,
    Uint8Array, ArrayBuffer, URL, URLSearchParams,
    setTimeout, clearTimeout,
    setInterval: () => 0, clearInterval: () => {},
    console,
    webpackChunk: { push: (c) => chunks.push(c) },
  })
  ctx.self = ctx; ctx.window = ctx; ctx.top = ctx; ctx.global = ctx; ctx.globalThis = ctx

  vm.runInContext(chunkCode, ctx)

  const modules = Object.assign({}, ...chunks.map((c) => c[1]))
  const cache = {}
  const req = (id) => {
    if (cache[id]) return cache[id].exports
    const m = (cache[id] = { exports: {} })
    modules[id](m, m.exports, req)
    return m.exports
  }
  req.r = (e) => Object.defineProperty(e, '__esModule', { value: true })
  req.d = (e, d) => { for (const k in d) Object.defineProperty(e, k, { enumerable: true, get: d[k] }) }

  const modMatch = appJs.match(new RegExp(`\\.e\\(${chunkId}\\)\\.then\\([^,]+,(\\d+)\\)`))
  const candidateIds = modMatch ? [modMatch[1], ...Object.keys(modules).filter(k => k !== modMatch[1])] : Object.keys(modules)
  let signFn = null
  for (const id of candidateIds) {
    try {
      const exp = req(id)
      const val = exp && 'default' in exp ? await exp.default : exp
      if (typeof val === 'function') { signFn = val; break }
    } catch {}
  }
  if (typeof signFn !== 'function') throw new Error('Signer function falló')

  _session = { apiUrl, signFn, exp: Date.now() + TTL }
  return _session
}

const VIDEO_EXTS = ['mp4', 'webm', 'avi', 'mov', 'mkv', 'flv', 'wmv']
const AUDIO_EXTS = ['mp3', 'opus', 'm4a', 'aac', 'ogg', 'wav', 'flac']

function parseQualityNum(q) {
  if (!q) return 0
  if (typeof q === 'number') return q
  const n = parseInt(String(q), 10)
  if (!Number.isNaN(n)) return n
  const m = String(q).toLowerCase().match(/(\d{3,4})p/)
  return m ? parseInt(m[1], 10) : 0
}

function formatPriority(e) {
  const t = String(e?.type || e?.ext || e?.name || '').toLowerCase()
  if (!e?.no_audio) {
    const v = VIDEO_EXTS.findIndex(x => t.includes(x))
    if (v !== -1) return v
  }
  const a = AUDIO_EXTS.findIndex(x => t.includes(x))
  if (a !== -1) return 100 + a
  if (e?.no_audio) {
    const v = VIDEO_EXTS.findIndex(x => t.includes(x))
    if (v !== -1) return 200 + v
  }
  return 999
}

function collectRawFormats(item) {
  const list = Array.isArray(item?.url) ? [...item.url] : []
  if (item?.hd?.url) list.push({ name: item.hd.name || 'MP4', ext: item.hd.ext || 'mp4', quality: item.hd.quality || 'HD', subname: 'HD', ...item.hd })
  if (item?.sd?.url) list.push({ name: item.sd.name || 'MP4', ext: item.sd.ext || 'mp4', quality: item.sd.quality || 'SD', subname: 'SD', ...item.sd })

  const seen = new Set()
  const deduped = list.filter(u => {
    if (!u || typeof u.url !== 'string' || !u.url.length) return false
    const k = [u.type || '', u.no_audio ? '1' : '0', u.ext || '', u.quality || '', u.name || '', u.subname || ''].join('|')
    if (seen.has(k)) return false
    seen.add(k); return true
  })

  return deduped.sort((a, b) => {
    const pa = formatPriority(a), pb = formatPriority(b)
    if (pa !== pb) return pa - pb
    const qa = a.qualityNumber ?? parseQualityNum(a.quality || a.subname)
    const qb = b.qualityNumber ?? parseQualityNum(b.quality || b.subname)
    return qb - qa
  })
}

async function resolveDirectUrl(raw) {
  let cur = raw, cookie = ''
  for (let i = 0; i < 6; i++) {
    const res = await fetchTimed(cur, {
      method: 'GET', redirect: 'manual',
      headers: { 'user-agent': UA, referer: `${ORIGIN}/`, ...(cookie ? { cookie } : {}) },
    })
    const sc = [...res.headers].filter(([k]) => k.toLowerCase() === 'set-cookie').map(([, v]) => v.split(';')[0])
    if (sc.length) cookie = sc.join('; ')
    const loc = res.headers.get('location')
    try { await res.body?.cancel() } catch {}
    if (!loc || res.status < 300 || res.status >= 400) return cur
    cur = new URL(loc, cur).toString()
    const u = new URL(cur)
    if (!/\/(convert|go)$/.test(u.pathname)) return cur
  }
  return cur
}

async function requestConvert(session, targetUrl) {
  const signed = await session.signFn(targetUrl)
  const res = await fetchTimed(`${session.apiUrl}/api/convert`, {
    method: 'POST',
    headers: {
      'user-agent': UA,
      accept: 'application/json, text/plain, */*',
      'accept-language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
      'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
      origin: ORIGIN, referer: `${ORIGIN}/`,
    },
    body: new URLSearchParams(signed).toString(),
  })
  if (!res.ok) throw new Error(`/api/convert HTTP ${res.status}`)
  return res.json()
}

async function formatItem(item, queryUrl) {
  const raw = collectRawFormats(item)
  const urls = await Promise.all(raw.map(async u => {
    let direct = u.url
    if (u.isConverterUI) { try { direct = await resolveDirectUrl(u.url) } catch {} }
    return { ...u, direct_url: direct }
  }))
  return {
    ...item,
    query: queryUrl,
    available_qualities: raw.map(u => `${u.ext || u.name || 'file'}:${u.quality ?? u.subname ?? 'default'}${u.no_audio ? '(no-audio)' : ''}`),
    urls,
  }
}

async function convertUrl(session, targetUrl) {
  const data = await requestConvert(session, targetUrl)
  if (data && data.success === false) throw new Error(data.message || 'No se pudo procesar')

  const items = Array.isArray(data) ? data : [data]
  const out = []
  for (const it of items) {
    const raw = collectRawFormats(it)
    if (raw.length === 0 && it?.meta?.source && it.meta.source !== targetUrl) {
      const sub = await requestConvert(session, it.meta.source)
      const subItems = Array.isArray(sub) ? sub : [sub]
      for (const si of subItems) out.push(await formatItem(si, targetUrl))
    } else {
      out.push(await formatItem(it, targetUrl))
    }
  }
  return out
}

module.exports = function (app) {
  // GET /dl/savefrom?url=https://...
  app.get('/dl/savefrom', async (req, res) => {
    try {
      const { url } = req.query
      if (!url) return res.status(400).json({ status: false, message: 'Falta ?url=' })

      const session = await getSessionConfig()
      const result = await convertUrl(session, String(url))
      return res.json({ status: true, data: result })
    } catch (e) {
      return res.status(500).json({ status: false, message: e.message })
    }
  })
}