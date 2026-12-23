
const dns = require('node:dns')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const axios = require('axios')
const http = require('node:http')
const https = require('node:https')

dns.setDefaultResultOrder('ipv4first')

const RANDOM_CDN_URL = 'https://media.savetube.vip/api/random-cdn'
const ORIGIN = 'https://save-tube.com'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36'
const AES_KEY_HEX = 'C5D58EF67A7584E4A29F6C35BBC4EB12'

const INFO_TIMEOUT_MS = 30000
const DOWNLOAD_TIMEOUT_MS = 300000

const TMP = path.join(process.cwd(), 'files')
if (!fs.existsSync(TMP)) fs.mkdirSync(TMP, { recursive: true })

const REQUEST_HEADERS = {
  'sec-ch-ua-platform': '"Windows"',
  'user-agent': UA,
  'accept': 'application/json, text/plain, */*',
  'sec-ch-ua': '"Google Chrome";v="159", "Not/A)Brand";v="8", "Chromium";v="159"',
  'content-type': 'application/json',
  'sec-ch-ua-mobile': '?0',
  'origin': ORIGIN,
  'sec-fetch-site': 'cross-site',
  'sec-fetch-mode': 'cors',
  'sec-fetch-dest': 'empty',
  'referer': ORIGIN + '/',
  'accept-language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
  'priority': 'u=1, i'
}

const client = axios.create({
  timeout: DOWNLOAD_TIMEOUT_MS,
  maxContentLength: Infinity,
  maxBodyLength: Infinity,
  httpAgent: new http.Agent({ keepAlive: true, maxSockets: 64 }),
  httpsAgent: new https.Agent({ keepAlive: true, maxSockets: 64 }),
  validateStatus: () => true
})

async function fetchWithRetry(url, opts = {}, ms = INFO_TIMEOUT_MS, retries = 2) {
  let lastErr

  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetch(url, {
        ...opts,
        signal: AbortSignal.timeout(ms)
      })

      const body = await res.text()
      return { res, body }
    } catch (err) {
      lastErr = err
      if (i < retries) await new Promise(r => setTimeout(r, 1000))
    }
  }

  const code = lastErr?.cause?.code || lastErr?.code || lastErr?.name || ''

  throw Object.assign(
    new Error(`Request falló ${url}: ${lastErr?.message || lastErr}${code ? ' (' + code + ')' : ''}`),
    { code: 502 }
  )
}

async function getSessionConfig() {
  const { res, body } = await fetchWithRetry(
    RANDOM_CDN_URL,
    {
      method: 'GET',
      headers: {
        'user-agent': UA,
        'accept': '*/*',
        'referer': ORIGIN + '/'
      }
    },
    15000
  )

  if (!res.ok) {
    throw Object.assign(
      new Error(`random-cdn HTTP ${res.status}: ${body.slice(0, 200)}`),
      { code: res.status }
    )
  }

  let cdn
  try {
    cdn = JSON.parse(body).cdn
  } catch {}

  if (!cdn || typeof cdn !== 'string') {
    throw Object.assign(
      new Error(`random-cdn no devolvió cdn: ${body.slice(0, 200)}`),
      { code: 502 }
    )
  }

  return { cdn, baseUrl: `https://${cdn}` }
}

function decryptInfo(data) {
  try {
    const buf = Buffer.from(String(data).replace(/\s/g, ''), 'base64')

    if (buf.length < 16) throw new Error('insufficient length')

    const iv = buf.subarray(0, 16)
    const ct = buf.subarray(16)

    const decipher = crypto.createDecipheriv(
      'aes-128-cbc',
      Buffer.from(AES_KEY_HEX, 'hex'),
      iv
    )

    const out = Buffer.concat([
      decipher.update(ct),
      decipher.final()
    ]).toString('utf8')

    return JSON.parse(out)
  } catch (err) {
    throw Object.assign(
      new Error(`Dekripsi data gagal: ${err.message}`),
      { code: 500 }
    )
  }
}

async function requestInfo(session, videoUrl) {
  const { res, body } = await fetchWithRetry(
    session.baseUrl + '/v2/info',
    {
      method: 'POST',
      headers: REQUEST_HEADERS,
      body: JSON.stringify({ url: videoUrl })
    },
    INFO_TIMEOUT_MS
  )

  let payload

  try {
    payload = JSON.parse(body)
  } catch {
    throw Object.assign(
      new Error(`/v2/info no es JSON (HTTP ${res.status}): ${body.slice(0, 300)}`),
      { code: res.status || 502 }
    )
  }

  if (!res.ok) {
    throw Object.assign(
      new Error(`/v2/info HTTP ${res.status}: ${body.slice(0, 300)}`),
      { code: res.status }
    )
  }

  if (payload?.status !== true || !payload?.data) {
    throw Object.assign(
      new Error(`/v2/info rechazado: ${payload?.message || body.slice(0, 300)}`),
      { code: 400 }
    )
  }

  return decryptInfo(payload.data)
}

async function requestDownload(session, info, quality, downloadType) {
  const bodyReq = {
    downloadType,
    quality: String(quality),
    key: info.key
  }

  const { res, body } = await fetchWithRetry(
    session.baseUrl + '/download',
    {
      method: 'POST',
      headers: REQUEST_HEADERS,
      body: JSON.stringify(bodyReq)
    },
    INFO_TIMEOUT_MS
  )

  let payload

  try {
    payload = JSON.parse(body)
  } catch {
    throw Object.assign(
      new Error(`/download no es JSON (HTTP ${res.status}): ${body.slice(0, 300)}`),
      { code: res.status || 502 }
    )
  }

  if (!res.ok || payload?.status !== true) {
    throw Object.assign(
      new Error(`/download falló (HTTP ${res.status}): ${payload?.message || body.slice(0, 300)}`),
      { code: res.ok ? 400 : res.status }
    )
  }

  return payload?.data?.downloadUrl || null
}

async function resolveUrl(session, info, format) {
  if (format.url) return { url: format.url, error: null }

  let lastErr

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const url = await requestDownload(
        session,
        info,
        format.quality,
        format.type
      )

      if (!url) throw new Error('URL vacía de /download')

      return { url, error: null }
    } catch (err) {
      lastErr = err
      if (attempt === 0) await new Promise(r => setTimeout(r, 800))
    }
  }

  return {
    url: null,
    error: lastErr?.message || 'Falló /download'
  }
}

function pickFormat(info, requested, type) {
  const list = type === 'audio'
    ? (info.audio_formats || [])
    : (info.video_formats || [])

  if (!list.length) return null

  const req = String(requested || '').toLowerCase().trim()

  const sorted = [...list].sort((a, b) =>
    (parseInt(b.quality) || 0) - (parseInt(a.quality) || 0)
  )

  if (!req || req === 'best') return sorted[0]

  const exact = list.find(f =>
    String(f.quality).toLowerCase() === req ||
    String(f.label || '').toLowerCase() === req
  )

  if (exact) return exact

  const reqNum = parseInt(
    req.replace(/p$|kbps$/i, ''),
    10
  )

  if (!isNaN(reqNum)) {
    return [...list].sort((a, b) =>
      Math.abs((parseInt(a.quality) || 0) - reqNum) -
      Math.abs((parseInt(b.quality) || 0) - reqNum)
    )[0]
  }

  return list[0]
}

function getExtension(format, type) {
  const ext = String(format?.ext || '').toLowerCase()

  if (ext && /^[a-z0-9]{2,5}$/.test(ext)) return ext

  if (type === 'audio') {
    return ext || 'mp3'
  }

  return 'mp4'
}

function getMime(ext) {
  const types = {
    mp3: 'audio/mpeg',
    m4a: 'audio/mp4',
    aac: 'audio/aac',
    flac: 'audio/flac',
    opus: 'audio/opus',
    ogg: 'audio/ogg',
    wav: 'audio/wav',
    webm: 'video/webm',
    mov: 'video/quicktime',
    mp4: 'video/mp4'
  }

  return types[ext] || 'application/octet-stream'
}

function slugName(title, quality, type) {
  const base = String(title || 'video')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60) || 'video'

  const q = String(quality || '')
    .replace(/[^\w]/g, '')

  return `${base}_${q}_${type}`
}

async function downloadFile(url, dest) {
  const response = await client.get(url, {
    responseType: 'stream',
    headers: {
      'User-Agent': UA,
      Accept: '*/*'
    }
  })

  if (response.status < 200 || response.status >= 300) {
    response.data.destroy()
    throw new Error(`Descarga HTTP ${response.status}`)
  }

  await new Promise((resolve, reject) => {
    const writer = fs.createWriteStream(dest)

    response.data.pipe(writer)

    writer.on('finish', resolve)
    writer.on('error', reject)
    response.data.on('error', reject)
  }).catch(err => {
    if (fs.existsSync(dest)) fs.unlinkSync(dest)
    throw err
  })

  const size = fs.statSync(dest).size

  if (!size) {
    fs.unlinkSync(dest)
    throw new Error('Archivo vacío')
  }

  return size
}

module.exports = function (app) {

  app.get('/dl/savetube', async (req, res) => {
    let dest = null

    try {
      const { url, format = 'mp3', type } = req.query

      if (!url) {
        return res.status(400).json({
          status: false,
          creator: "Nexu's Light",
          message: 'Falta el parámetro ?url='
        })
      }

      const formatType = type
        ? String(type).toLowerCase()
        : /^(mp3|m4a|opus|ogg|wav|aac|flac)$/i.test(String(format))
          ? 'audio'
          : 'video'

      if (!['audio', 'video'].includes(formatType)) {
        return res.status(400).json({
          status: false,
          creator: "Nexu's Light",
          message: 'Tipo inválido. Usa audio o video'
        })
      }

      const started = Date.now()

      const session = await getSessionConfig()
      const info = await requestInfo(session, url)

      const selected = pickFormat(info, format, formatType)

      if (!selected) {
        return res.status(404).json({
          status: false,
          creator: "Nexu's Light",
          message: `No hay formatos de ${formatType} disponibles`
        })
      }

      const quality = selected.quality ?? selected.height
      const resolved = await resolveUrl(session, info, {
        type: formatType,
        quality,
        url: selected.url
      })

      if (!resolved.url) {
        throw new Error(resolved.error || 'No se pudo obtener el link')
      }

      const title = info.title || 'video'
      const ext = getExtension(selected, formatType)
      const qualityLabel = formatType === 'audio'
        ? String(quality)
        : `${quality}p`

      const filename = `${slugName(title, qualityLabel, formatType)}.${ext}`

      dest = path.join(TMP, filename)

      // Evita reutilizar un archivo incompleto
      if (fs.existsSync(dest)) fs.unlinkSync(dest)

      const size = await downloadFile(resolved.url, dest)

      const thumbUrl = info.thumbnail ||
        info.thumbnail_formats?.[0]?.url ||
        null

      return res.json({
        status: true,
        creator: "Nexu's Light",
        data: {
          id: info.id || null,
          url: info.url || url,
          title,
          duration: info.durationLabel ||
            (info.duration ? `${info.duration}s` : null),
          thumbnail: thumbUrl,
          type: formatType,
          quality: String(quality),
          label: selected.label || '',
          format: ext,
          extension: ext,
          mimetype: getMime(ext),
          filename,
          size,
          downloadUrl: resolved.url,
          dl: `${req.protocol}://${req.get('host')}/youtube/${encodeURIComponent(filename)}`,
          available: {
            audio: (info.audio_formats || []).map(f => String(f.quality)),
            video: (info.video_formats || []).map(f => String(f.quality))
          },
          time_ms: Date.now() - started
        }
      })

    } catch (err) {
      if (dest && fs.existsSync(dest)) {
        try {
          fs.unlinkSync(dest)
        } catch {}
      }

      const status = typeof err?.code === 'number' &&
        err.code >= 400 && err.code < 600
        ? err.code
        : 500

      return res.status(status).json({
        status: false,
        creator: "Nexu's Light",
        message: err.message || 'SaveTube falló'
      })
    }
  })

  // STREAM PERSONALIZADO
  app.get('/youtube/:file', (req, res) => {
    try {
      const file = path.basename(req.params.file)
      const fp = path.join(TMP, file)

      if (!fs.existsSync(fp)) {
        return res.status(404).json({
          status: false,
          creator: "Nexu's Light",
          message: 'Archivo no encontrado'
        })
      }

      const stat = fs.statSync(fp)

      if (!stat.isFile()) {
        return res.status(404).end()
      }

      const ext = path.extname(file).slice(1).toLowerCase()

      res.setHeader('Content-Type', getMime(ext))
      res.setHeader('Accept-Ranges', 'bytes')
      res.setHeader('Content-Disposition', `inline; filename="${file}"`)
      res.setHeader('Cache-Control', 'public, max-age=3600')

      const range = req.headers.range

      if (range) {
        const parts = range.replace(/bytes=/, '').split('-')

        const start = Number(parts[0])
        const end = parts[1]
          ? Number(parts[1])
          : stat.size - 1

        if (
          !Number.isInteger(start) ||
          !Number.isInteger(end) ||
          start < 0 ||
          end < start ||
          end >= stat.size
        ) {
          res.setHeader('Content-Range', `bytes */${stat.size}`)
          return res.status(416).end()
        }

        res.status(206)
        res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`)
        res.setHeader('Content-Length', end - start + 1)

        const stream = fs.createReadStream(fp, { start, end })

        stream.on('error', () => {
          if (!res.headersSent) res.status(500).end()
          else res.destroy()
        })

        return stream.pipe(res)
      }

      res.setHeader('Content-Length', stat.size)

      const stream = fs.createReadStream(fp)

      stream.on('error', () => {
        if (!res.headersSent) res.status(500).end()
        else res.destroy()
      })

      return stream.pipe(res)

    } catch (err) {
      return res.status(500).json({
        status: false,
        creator: "Nexu's Light",
        message: err.message
      })
    }
  })

}
