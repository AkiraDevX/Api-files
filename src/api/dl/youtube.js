// src/api/download/savenow.js
const axios = require('axios')
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const https = require('node:https')

const BASE = 'https://p.savenow.to'
const APIKEY = 'dfcb6d76f2f6a9894gjkege8a4ab232222'

const AUDIO_FORMATS = [
  'mp3', 'm4a', 'webm', 'aac',
  'flac', 'opus', 'ogg', 'vorbis', 'wav'
]

const VIDEO_FORMATS = [
  '144', '240', '360', '480', '720',
  '1080', '1440', 'MOV360', 'MOV480',
  'MOV720', 'MOV1080', 'MOV1440',
  '4k', '8k', 'mp44k', 'mp48k'
]

const FORMATS = [...AUDIO_FORMATS, ...VIDEO_FORMATS]

const TMP = path.join(process.cwd(), 'tmp_savenow')
if (!fs.existsSync(TMP)) fs.mkdirSync(TMP, { recursive: true })

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:152.0) Gecko/20100101 Firefox/152.0',
  Accept: '*/*',
  'Accept-Language': 'es-ES,es;q=0.9,en-US;q=0.8,en;q=0.7',
  Referer: 'https://y2down.cc/',
  Origin: 'https://y2down.cc'
}

const client = axios.create({
  timeout: 300000,
  maxContentLength: Infinity,
  maxBodyLength: Infinity,
  httpAgent: new http.Agent({ keepAlive: true, maxSockets: 64 }),
  httpsAgent: new https.Agent({ keepAlive: true, maxSockets: 64 }),
  validateStatus: () => true
})

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// ─── CACHE 1h ────────────────────────────────────────────────
const CACHE_TTL = 60 * 60 * 1000 // 1 hora
const cache = new Map() // key: id|format → { data, ts }

function cacheGet(key) {
  const entry = cache.get(key)
  if (!entry) return null
  if (Date.now() - entry.ts > CACHE_TTL) {
    cache.delete(key)
    return null
  }
  return entry.data
}

function cacheSet(key, data) {
  cache.set(key, { data, ts: Date.now() })
}

// limpia entradas expiradas cada 10 min
setInterval(() => {
  const now = Date.now()
  for (const [k, v] of cache) {
    if (now - v.ts > CACHE_TTL) cache.delete(k)
  }
}, 10 * 60 * 1000).unref()

function clearTmp(keepFilename = null) {
  try {
    for (const f of fs.readdirSync(TMP)) {
      if (keepFilename && f === keepFilename) continue
      const fp = path.join(TMP, f)
      try {
        const st = fs.statSync(fp)
        if (st.isFile()) fs.unlinkSync(fp)
      } catch {}
    }
  } catch {}
}
// ─────────────────────────────────────────────────────────────

function parseUrl(url) {
  try {
    const u = new URL(url)
    const id = u.hostname === 'youtu.be'
      ? u.pathname.slice(1)
      : u.searchParams.get('v') || u.pathname.split('/').pop()
    return /^[\w-]{11}$/.test(id) ? id : null
  } catch { return null }
}

function getExtension(format) {
  const f = format.toLowerCase()
  if (f === 'mp3') return 'mp3'
  if (f === 'm4a') return 'm4a'
  if (f === 'aac') return 'aac'
  if (f === 'flac') return 'flac'
  if (f === 'opus') return 'opus'
  if (f === 'ogg' || f === 'vorbis') return 'ogg'
  if (f === 'wav') return 'wav'
  if (f === 'webm' || f === '8k') return 'webm'
  if (format.startsWith('MOV')) return 'mov'
  return 'mp4'
}

function getMime(format) {
  const ext = getExtension(format)
  const types = {
    mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac',
    flac: 'audio/flac', opus: 'audio/opus', ogg: 'audio/ogg',
    wav: 'audio/wav',
    webm: format === 'webm' ? 'audio/webm' : 'video/webm',
    mov: 'video/quicktime', mp4: 'video/mp4'
  }
  return types[ext] || 'application/octet-stream'
}

function safeName(name) {
  return String(name || 'video')
    .replace(/[\\/:*?"<>|]/g, '')
    .trim()
    .slice(0, 80) || 'video'
}

// slug tipo "hola_remix_720p" — minúsculas, espacios/símbolos → _
function slugName(title, quality, type) {
  const base = String(title || 'video')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '') // quita tildes
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60) || 'video'
  const q = String(quality || '').replace(/[^\w]/g, '')
  return `${base}_${q}_${type}`
}

async function initialize(url, format) {
  const params = new URLSearchParams({ format, url, apikey: APIKEY })
  if (format === 'mp3') params.set('audio_quality', '320')

  const r = await client.get(`${BASE}/api/v2/download?${params}`, { headers: HEADERS })
  if (r.status < 200 || r.status >= 300) throw new Error(`Init HTTP ${r.status}: ${JSON.stringify(r.data)}`)
  if (!r.data?.success || !r.data?.id) throw new Error(r.data?.message || JSON.stringify(r.data))
  return r.data
}

async function getProgress(id) {
  const r = await client.get(`${BASE}/api/progress?id=${encodeURIComponent(id)}`, { headers: HEADERS })
  if (r.status < 200 || r.status >= 300) throw new Error(`Progress HTTP ${r.status}`)
  return r.data || {}
}

async function resolveDownload(id) {
  let progress = {}
  for (let i = 0; i < 60; i++) {
    await sleep(1000)
    progress = await getProgress(id)
    if (progress.progress >= 1000) {
      if ((progress.success === true || progress.success === 1) && progress.download_url) return progress
      throw new Error(progress.error || progress.message || progress.text || 'SaveNow no pudo generar el archivo')
    }
  }
  throw new Error('Tardó demasiado, intenta de nuevo')
}

async function downloadFile(url, dest) {
  const r = await client.get(url, {
    responseType: 'stream',
    headers: { 'User-Agent': HEADERS['User-Agent'], Accept: '*/*' }
  })
  if (r.status < 200 || r.status >= 300) {
    r.data.destroy()
    throw new Error(`Download HTTP ${r.status}`)
  }
  await new Promise((resolve, reject) => {
    const writer = fs.createWriteStream(dest)
    r.data.pipe(writer)
    writer.on('finish', resolve)
    writer.on('error', reject)
    r.data.on('error', reject)
  }).catch(err => {
    if (fs.existsSync(dest)) fs.unlinkSync(dest)
    throw err
  })
  const size = fs.statSync(dest).size
  if (!size) { fs.unlinkSync(dest); throw new Error('Archivo vacío') }
  return size
}

module.exports = function (app) {

  app.get('/api/dl/youtube', async (req, res) => {
    let dest = null

    try {
      const { url, format = 'mp3' } = req.query

      if (!url) return res.status(400).json({ status: false, message: 'Falta ?url=' })

      const id = parseUrl(url)
      if (!id) return res.status(400).json({ status: false, message: 'URL de YouTube inválida' })

      const fmt = String(format).trim()
      const selected = FORMATS.find(f => f.toLowerCase() === fmt.toLowerCase())
      if (!selected) {
        return res.status(400).json({
          status: false,
          message: `Formato ${fmt} no disponible`,
          audio: AUDIO_FORMATS,
          video: VIDEO_FORMATS
        })
      }

      // ─── CACHE 1h ───────────────────────────────────────
      const cacheKey = `${id}|${selected.toLowerCase()}`
      const cached = cacheGet(cacheKey)

      if (cached) {
        // si el archivo sigue en tmp, devolvemos cache
        const cachedPath = path.join(TMP, cached.filename)
        if (fs.existsSync(cachedPath)) {
          return res.json({
            status: true,
            creator: "Nexu's Light (I'am Shadow)",
            cached: true,
            data: cached
          })
        }
        // si no existe el archivo, borramos cache y regeneramos
        cache.delete(cacheKey)
      }
      // ────────────────────────────────────────────────────

      const ytUrl = `https://www.youtube.com/watch?v=${id}`
      const start = Date.now()

      const init = await initialize(ytUrl, selected)
      const progress = await resolveDownload(init.id)

      const title = progress.title || init.title || 'video'
      const ext = getExtension(selected)
      const type = AUDIO_FORMATS.includes(selected.toLowerCase()) ? 'audio' : 'video'
      const quality = type === 'audio' ? selected.toUpperCase() : `${selected}p`

      // filename tipo "hola_remix_720p" / "hola_remix_MP3_audio"
      const slug = slugName(title, quality, type)
      const filename = `${slug}.${ext}`

      dest = path.join(TMP, filename)
      const size = await downloadFile(progress.download_url, dest)

      // ─── limpiar tmp (dejando solo el archivo recién creado) ───
      clearTmp(filename)
      // ───────────────────────────────────────────────────────────

      const payload = {
        title,
        id,
        format: selected,
        type,
        quality,
        extension: ext,
        mimetype: getMime(selected),
        size,
        filename,
        duration_ms: Date.now() - start,
        thumbnail: init.thumbnail_url || init.info?.image || null,
        dl: `${req.protocol}://${req.get('host')}/stream/${encodeURIComponent(filename)}`
      }

      // ─── guardar en cache 1h ───
      cacheSet(cacheKey, payload)

      return res.json({
        status: true,
        creator: "Nexu's Light (I'am Shadow)",
        data: payload
      })

    } catch (err) {
      if (dest && fs.existsSync(dest)) fs.unlinkSync(dest)
      return res.status(500).json({
        status: false,
        creator: "Nexu's Light (I'am Shadow)",
        message: err.message || 'SaveNow falló'
      })
    }
  })

  app.get('/stream/:file', (req, res) => {
    try {
      const file = path.basename(req.params.file)
      const fp = path.join(TMP, file)
      if (!fs.existsSync(fp)) {
        return res.status(404).json({ status: false, message: 'Archivo no encontrado' })
      }

      const stat = fs.statSync(fp)
      const ext = path.extname(file).slice(1).toLowerCase()
      const mimeTypes = {
        mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac',
        flac: 'audio/flac', opus: 'audio/opus', ogg: 'audio/ogg',
        wav: 'audio/wav', webm: 'video/webm',
        mov: 'video/quicktime', mp4: 'video/mp4'
      }

      res.setHeader('Content-Type', mimeTypes[ext] || 'application/octet-stream')
      res.setHeader('Accept-Ranges', 'bytes')
      res.setHeader('Content-Disposition', `inline; filename="${file}"`)

      const range = req.headers.range
      if (range) {
        const parts = range.replace(/bytes=/, '').split('-')
        const start = Number(parts[0])
        const end = parts[1] ? Number(parts[1]) : stat.size - 1

        if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end >= stat.size) {
          return res.status(416).end()
        }
        res.status(206)
        res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`)
        res.setHeader('Content-Length', end - start + 1)
        return fs.createReadStream(fp, { start, end }).pipe(res)
      }

      res.setHeader('Content-Length', stat.size)
      return fs.createReadStream(fp).pipe(res)
    } catch (err) {
      return res.status(500).json({ status: false, message: err.message })
    }
  })

}