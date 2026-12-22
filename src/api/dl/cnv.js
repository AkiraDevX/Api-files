
// src/api/download/cnv.js
const axios = require('axios')
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const https = require('node:https')
const crypto = require('node:crypto')
const { pipeline } = require('node:stream/promises')

const CNV = 'https://cnv.cx/v2'
const FRAME = 'https://frame.y2meta-uk.com'

const UA = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36'

const VIDEO_QUALITIES = ['1080', '720', '480', '360', '240', '144']
const AUDIO_QUALITIES = ['320', '256', '128']

const TMP = path.join(process.cwd(), 'files')

if (!fs.existsSync(TMP)) {
  fs.mkdirSync(TMP, { recursive: true })
}

const client = axios.create({
  timeout: 300000,
  maxContentLength: Infinity,
  maxBodyLength: Infinity,
  maxRedirects: 10,
  httpAgent: new http.Agent({ keepAlive: true, maxSockets: 64 }),
  httpsAgent: new https.Agent({ keepAlive: true, maxSockets: 64 }),
  validateStatus: () => true,
  headers: {
    'User-Agent': UA,
    Referer: FRAME + '/',
    Origin: FRAME
  }
})

const cache = new Map()
const CACHE_TTL = 60 * 60 * 1000

function parseUrl(url) {
  try {
    const u = new URL(url)

    const id = u.hostname === 'youtu.be'
      ? u.pathname.slice(1)
      : u.searchParams.get('v') || u.pathname.split('/').pop()

    return /^[\w-]{11}$/.test(id) ? id : null
  } catch {
    return null
  }
}

function cacheGet(key) {
  const item = cache.get(key)

  if (!item) return null

  if (Date.now() - item.ts > CACHE_TTL) {
    cache.delete(key)
    return null
  }

  return item.data
}

function cacheSet(key, data) {
  cache.set(key, {
    data,
    ts: Date.now()
  })
}

setInterval(() => {
  const now = Date.now()

  for (const [key, value] of cache) {
    if (now - value.ts > CACHE_TTL) cache.delete(key)
  }
}, 10 * 60 * 1000).unref()

function safeName(name) {
  return String(name || 'video')
    .replace(/[\\/:*?"<>|]/g, '')
    .trim()
    .slice(0, 80) || 'video'
}

async function convert(id, format, quality) {
  const keyResponse = await client.get(
    `${CNV}/sanity/key?id=${encodeURIComponent(id)}`
  )

  if (keyResponse.status < 200 || keyResponse.status >= 300 || !keyResponse.data?.key) {
    throw new Error('Error obteniendo key CNV: ' + JSON.stringify(keyResponse.data))
  }

  const response = await client.post(
    `${CNV}/converter`,
    new URLSearchParams({
      link: `https://youtu.be/${id}`,
      format,
      videoQuality: format === 'mp4' ? quality : '360',
      audioBitrate: format === 'mp3' ? quality : '128',
      filenameStyle: 'pretty',
      vCodec: 'h264'
    }).toString(),
    {
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        key: keyResponse.data.key
      }
    }
  )

  if (response.status < 200 || response.status >= 300) {
    throw new Error(`CNV HTTP ${response.status}: ${JSON.stringify(response.data)}`)
  }

  if (!response.data?.url) {
    throw new Error('CNV no devolvió enlace: ' + JSON.stringify(response.data))
  }

  return response.data
}

async function downloadFile(url, dest, format) {
  const response = await client.get(url, {
    responseType: 'stream',
    headers: {
      'User-Agent': UA,
      Referer: FRAME + '/',
      Accept: '*/*'
    }
  })

  if (response.status < 200 || response.status >= 300) {
    response.data.destroy()
    throw new Error(`Descarga CNV HTTP ${response.status}`)
  }

  try {
    await pipeline(
      response.data,
      fs.createWriteStream(dest)
    )
  } catch (err) {
    if (fs.existsSync(dest)) fs.unlinkSync(dest)
    throw new Error('Error descargando archivo CNV: ' + err.message)
  }

  const stat = fs.statSync(dest)

  if (!stat.size) {
    fs.unlinkSync(dest)
    throw new Error('CNV devolvió un archivo vacío')
  }

  const fd = fs.openSync(dest, 'r')
  const header = Buffer.alloc(12)

  try {
    fs.readSync(fd, header, 0, 12, 0)
  } finally {
    fs.closeSync(fd)
  }

  if (format === 'mp4') {
    if (header.toString('ascii', 4, 8) !== 'ftyp') {
      fs.unlinkSync(dest)
      throw new Error('CNV no devolvió un MP4 válido')
    }
  }

  if (format === 'mp3') {
    const validMp3 =
      header[0] === 0x49 &&
      header.toString('ascii', 0, 3) === 'ID3' ||
      header[0] === 0xff && (header[1] & 0xe0) === 0xe0

    if (!validMp3) {
      fs.unlinkSync(dest)
      throw new Error('CNV no devolvió un MP3 válido')
    }
  }

  return stat.size
}

module.exports = function (app) {

  app.get('/cnv.php', async (req, res) => {
    let dest = null

    try {
      const {
        url,
        format = 'mp4',
        quality
      } = req.query

      if (!url) {
        return res.status(400).json({
          status: false,
          creator: "Nexu's Light",
          message: 'Falta ?url='
        })
      }

      const id = parseUrl(url)

      if (!id) {
        return res.status(400).json({
          status: false,
          creator: "Nexu's Light",
          message: 'URL de YouTube inválida'
        })
      }

      const fmt = String(format).toLowerCase()

      if (!['mp4', 'mp3'].includes(fmt)) {
        return res.status(400).json({
          status: false,
          creator: "Nexu's Light",
          message: 'Formato no disponible',
          available: ['mp4', 'mp3']
        })
      }

      const q = String(
        quality || (fmt === 'mp4' ? '360' : '128')
      ).toLowerCase().replace(/p|kbps/g, '')

      const available = fmt === 'mp4'
        ? VIDEO_QUALITIES
        : AUDIO_QUALITIES

      if (!available.includes(q)) {
        return res.status(400).json({
          status: false,
          creator: "Nexu's Light",
          message: `Calidad ${quality} no disponible`,
          available: available.map(x => fmt === 'mp4' ? `${x}p` : `${x}kbps`)
        })
      }

      const cacheKey = `${id}|${fmt}|${q}`
      const cached = cacheGet(cacheKey)

      if (cached) {
        const fp = path.join(TMP, cached.fileId + '.' + fmt)

        if (fs.existsSync(fp)) {
          return res.json({
            status: true,
            creator: "Nexu's Light",
            cached: true,
            data: {
              ...cached,
              dl: `${req.protocol}://${req.get('host')}/stream/yt/${cached.fileId}`
            }
          })
        }

        cache.delete(cacheKey)
      }

      const start = Date.now()
      const converted = await convert(id, fmt, q)

      const fileId = crypto.randomBytes(12).toString('hex')

      dest = path.join(TMP, `${fileId}.${fmt}`)

      const size = await downloadFile(converted.url, dest, fmt)

      const title = safeName(converted.filename || id)
        .replace(/\.(mp4|mp3)$/i, '')

      const payload = {
        videoId: id,
        fileId,
        title,
        format: fmt,
        quality: fmt === 'mp4' ? `${q}p` : `${q}kbps`,
        extension: fmt,
        mimetype: fmt === 'mp4' ? 'video/mp4' : 'audio/mpeg',
        size,
        sizeMB: (size / 1024 / 1024).toFixed(2),
        filename: `${title}.${fmt}`,
        duration_ms: Date.now() - start,
        dl: `${req.protocol}://${req.get('host')}/stream/yt/${fileId}`
      }

      cacheSet(cacheKey, payload)

      return res.json({
        status: true,
        creator: "Nexu's Light",
        data: payload
      })

    } catch (err) {
      if (dest && fs.existsSync(dest)) {
        fs.unlinkSync(dest)
      }

      return res.status(500).json({
        status: false,
        creator: "Nexu's Light",
        message: err.message || 'Error CNV'
      })
    }
  })

  // STREAM CNV EXCLUSIVO
  app.get('/stream/yt/:id', (req, res) => {
    try {
      const fileId = String(req.params.id)

      if (!/^[a-f0-9]{24}$/.test(fileId)) {
        return res.status(400).json({
          status: false,
          creator: "Nexu's Light",
          message: 'ID inválido'
        })
      }

      const mp4 = path.join(TMP, `${fileId}.mp4`)
      const mp3 = path.join(TMP, `${fileId}.mp3`)

      const fp = fs.existsSync(mp4)
        ? mp4
        : fs.existsSync(mp3)
          ? mp3
          : null

      if (!fp) {
        return res.status(404).json({
          status: false,
          creator: "Nexu's Light",
          message: 'Archivo CNV no encontrado'
        })
      }

      const stat = fs.statSync(fp)
      const ext = path.extname(fp).slice(1)

      res.setHeader('Content-Type', ext === 'mp4' ? 'video/mp4' : 'audio/mpeg')
      res.setHeader('Accept-Ranges', 'bytes')
      res.setHeader('Content-Disposition', 'inline')
      res.setHeader('Cache-Control', 'public, max-age=3600')

      const range = req.headers.range

      if (range) {
        const match = range.match(/^bytes=(\d*)-(\d*)$/)

        if (!match) {
          res.setHeader('Content-Range', `bytes */${stat.size}`)
          return res.status(416).end()
        }

        let start
        let end

        if (!match[1] && match[2]) {
          const suffix = Number(match[2])

          if (!Number.isSafeInteger(suffix) || suffix <= 0) {
            res.setHeader('Content-Range', `bytes */${stat.size}`)
            return res.status(416).end()
          }

          start = Math.max(0, stat.size - suffix)
          end = stat.size - 1
        } else {
          start = match[1] ? Number(match[1]) : 0
          end = match[2] ? Number(match[2]) : stat.size - 1
        }

        if (
          !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(end) ||
          start < 0 ||
          end < start ||
          start >= stat.size
        ) {
          res.setHeader('Content-Range', `bytes */${stat.size}`)
          return res.status(416).end()
        }

        end = Math.min(end, stat.size - 1)

        res.status(206)
        res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`)
        res.setHeader('Content-Length', end - start + 1)

        const stream = fs.createReadStream(fp, { start, end })

        stream.on('error', err => {
          if (!res.headersSent) res.status(500).end()
          else res.destroy(err)
        })

        return stream.pipe(res)
      }

      res.setHeader('Content-Length', stat.size)

      const stream = fs.createReadStream(fp)

      stream.on('error', err => {
        if (!res.headersSent) res.status(500).end()
        else res.destroy(err)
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
