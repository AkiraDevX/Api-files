// src/api/download/yt-apk.js
import { getVideoInfo } from '../../scraper/youtube.js'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const execFileAsync = promisify(execFile)

const TMP = path.join(process.cwd(), 'tmp_yt')
if (!fs.existsSync(TMP)) fs.mkdirSync(TMP, { recursive: true })

// ─── HEADERS ANTI-403 ─────────────────────────────────────
const BASE_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const DL_HEADERS = {
  'User-Agent': BASE_UA,
  'Accept': '*/*',
  'Accept-Language': 'es-ES,es;q=0.9,en-US;q=0.8,en;q=0.7',
  'Referer': 'https://www.youtube.com/',
  'Origin': 'https://www.youtube.com',
  'Connection': 'keep-alive',
  'Sec-Fetch-Dest': 'video',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Site': 'cross-site'
}

const DL_HEADERS_ALT = {
  'User-Agent': 'com.google.android.youtube/20.10.41 (Linux; U; Android 16; en_US) gzip',
  'Accept': '*/*',
  'Referer': 'https://www.youtube.com/',
  'Origin': 'https://www.youtube.com'
}

// ─── TOKENS (2 min) ──────────────────────────────────────
const TOKEN_TTL = 2 * 60 * 1000
const tokens = new Map()

function createToken(file) {
  // 12 chars hex (48 bits) — corto y bonito
  const token = crypto.randomBytes(6).toString('hex')
  tokens.set(token, { file, exp: Date.now() + TOKEN_TTL })
  return token
}

function getToken(token) {
  const t = tokens.get(token)
  if (!t) return null
  if (Date.now() > t.exp) { tokens.delete(token); return null }
  return t
}

setInterval(() => {
  const now = Date.now()
  for (const [tok, v] of tokens) {
    if (now > v.exp) {
      tokens.delete(tok)
      const fp = path.join(TMP, v.file)
      try { if (fs.existsSync(fp)) fs.unlinkSync(fp) } catch {}
    }
  }
}, 30 * 1000).unref()

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return null
  const units = ['B', 'KB', 'MB', 'GB']
  let i = 0, n = bytes
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++ }
  return `${n.toFixed(2)} ${units[i]}`
}

function extractVideoId(input) {
  if (!input) return null
  if (/^[a-zA-Z0-9_-]{11}$/.test(input.trim())) return input.trim()
  const m = input.match(/(?:v=|youtu\.be\/|shorts\/|embed\/|live\/)([a-zA-Z0-9_-]{11})/)
  return m ? m[1] : null
}

// slug bonito: "rick_astley_never_gonna_give_you_up"
function safeSlug(title) {
  return (title || 'video')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 50) || 'video'
}

// ─── DESCARGA MULTI-CONEXIÓN con headers anti-403 ────────
const CONN = 8

async function downloadStream(url, dest) {
  try {
    const head = await fetch(url, { headers: { ...DL_HEADERS, 'Range': 'bytes=0-0' } })
    if (head.status === 403) throw new Error('403_HEAD')
    const cr = head.headers.get('content-range')
    const total = cr ? Number(cr.split('/')[1]) : 0
    try { await head.arrayBuffer() } catch {}

    if (total && cr) {
      const fh = await fs.promises.open(dest, 'w')
      const chunk = Math.ceil(total / CONN)
      let ok = true

      await Promise.all(Array.from({ length: CONN }, async (_, i) => {
        const s0 = i * chunk
        const e0 = Math.min(s0 + chunk - 1, total - 1)
        if (s0 > e0) return
        const r = await fetch(url, { headers: { ...DL_HEADERS, 'Range': `bytes=${s0}-${e0}` } })
        if (!r.ok) { ok = false; return }
        const buf = Buffer.from(await r.arrayBuffer())
        if (!buf.length) { ok = false; return }
        await fh.write(buf, 0, buf.length, s0)
      }))

      await fh.close()
      const sz = fs.statSync(dest).size
      if (ok && sz >= total * 0.9) return sz
    }
  } catch {}

  try {
    const res = await fetch(url, { headers: DL_HEADERS })
    if (res.ok) {
      const buffer = Buffer.from(await res.arrayBuffer())
      fs.writeFileSync(dest, buffer)
      return buffer.length
    }
  } catch {}

  const res = await fetch(url, { headers: DL_HEADERS_ALT })
  if (!res.ok) throw new Error(`Descarga HTTP ${res.status}`)
  const buffer = Buffer.from(await res.arrayBuffer())
  fs.writeFileSync(dest, buffer)
  return buffer.length
}

async function muxWithFfmpeg(videoPath, audioPath, outPath) {
  await execFileAsync('ffmpeg', [
    '-y', '-i', videoPath, '-i', audioPath,
    '-c:v', 'copy', '-c:a', 'aac',
    '-movflags', '+faststart', outPath
  ], { maxBuffer: 1024 * 1024 * 50 })
  if (!fs.existsSync(outPath)) throw new Error('ffmpeg no generó el archivo')
  return fs.statSync(outPath).size
}

async function audioToMp3(audioPath, outPath) {
  await execFileAsync('ffmpeg', ['-y', '-i', audioPath, '-vn', '-b:a', '320k', outPath], { maxBuffer: 1024 * 1024 * 50 })
  if (!fs.existsSync(outPath)) throw new Error('ffmpeg no generó el MP3')
  return fs.statSync(outPath).size
}

// ─── helper: servir archivo por token ────────────────────
function serveByToken(token, requestedFile, req, res) {
  try {
    if (!token) return res.status(404).json({ status: false, message: 'Enlace inválido o expirado' })

    const entry = getToken(token)
    if (!entry) return res.status(404).json({ status: false, message: 'Enlace inválido o expirado (2 min)' })

    const fp = path.join(TMP, entry.file)
    if (!fs.existsSync(fp)) {
      tokens.delete(token)
      return res.status(404).json({ status: false, message: 'Archivo no disponible' })
    }

    const stat = fs.statSync(fp)
    // nombre visible: el del URL (bonito) o el storage si no hay
    const displayName = requestedFile || entry.file
    const ext = path.extname(displayName).slice(1).toLowerCase() || path.extname(entry.file).slice(1)
    const mime = ext === 'mp3' ? 'audio/mpeg' : 'video/mp4'

    res.setHeader('Content-Type', mime)
    res.setHeader('Accept-Ranges', 'bytes')
    res.setHeader('Content-Disposition', `inline; filename="${displayName}"`)
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Cache-Control', 'public, max-age=3600')

    const range = req.headers.range
    if (range) {
      const parts = range.replace(/bytes=/, '').split('-')
      const start = Number(parts[0])
      const end = parts[1] ? Number(parts[1]) : stat.size - 1

      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end >= stat.size) {
        res.setHeader('Content-Range', `bytes */${stat.size}`)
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
}

export default function (app) {

  // ─── INFO ────────────────────────────────────────────────
  app.get('/api/yt/info', async (req, res) => {
    try {
      const { url, id } = req.query
      const target = url || id
      if (!target) return res.status(400).json({ status: false, message: 'Falta ?url= o ?id=' })

      const videoId = extractVideoId(String(target))
      if (!videoId) return res.status(400).json({ status: false, message: 'URL o ID inválido' })

      const info = await getVideoInfo(videoId)

      return res.json({
        status: true,
        mode: 'info',
        result: {
          videoId: info.videoId,
          title: info.title,
          author: info.author,
          durationSeconds: info.durationSeconds,
          thumbnail: info.thumbnail,
          viewCount: info.viewCount,
          mp4: info.mp4,
          mp3: info.mp3,
          availableQualities: {
            mp4: info.mp4.map(f => f.quality),
            mp3: info.mp3.map(f => `${f.bitrate}bps`)
          }
        }
      })
    } catch (err) {
      return res.status(500).json({ status: false, message: err.message })
    }
  })

  // ─── DESCARGAR ───────────────────────────────────────────
  app.get('/api/yt/download', async (req, res) => {
    try {
      const { url, id, quality = '360', format = 'mp4' } = req.query
      const target = url || id

      if (!target) return res.status(400).json({ status: false, message: 'Falta ?url= o ?id=' })

      const videoId = extractVideoId(String(target))
      if (!videoId) return res.status(400).json({ status: false, message: 'URL o ID inválido' })

      const q = String(quality).toLowerCase().replace(/p$/, '')
      const fmt = String(format).toLowerCase()
      if (!['mp4', 'mp3'].includes(fmt)) {
        return res.status(400).json({
          status: false,
          message: 'Formato inválido. Usa mp4 o mp3',
          availableFormats: ['mp4', 'mp3']
        })
      }

      const info = await getVideoInfo(videoId)
      const availableMp4 = info.mp4.map(f => f.quality)
      const base = `${req.protocol}://${req.get('host')}`
      const slug = safeSlug(info.title)

      // ═══════════════════════════════════════════════════
      //  MP3
      // ═══════════════════════════════════════════════════
      if (fmt === 'mp3') {
        const audio = info.mp3.find(f => f.itag === 140)
          || info.mp3.find(f => f.itag === 139)
          || info.mp3[0]

        if (!audio) return res.status(404).json({ status: false, message: 'No hay audio disponible' })

        const tmpId = crypto.randomBytes(8).toString('hex')
        const audioPath = path.join(TMP, `${tmpId}_audio.m4a`)
        const storageFile = `${videoId}_audio.mp3`
        const outPath = path.join(TMP, storageFile)

        try {
          await downloadStream(audio.url, audioPath)
          const size = await audioToMp3(audioPath, outPath)

          const prettyName = `${slug}_320kbps.mp3`
          const token = createToken(storageFile)
          const dlUrl = `${base}/dl/${encodeURIComponent(prettyName)}?k=${token}`

          return res.json({
            status: true,
            mode: 'down',
            format: 'mp3',
            quality: '320kbps',
            result: {
              videoId: info.videoId,
              title: info.title,
              author: info.author,
              thumbnail: info.thumbnail,
              durationSeconds: info.durationSeconds,
              format: 'mp3',
              quality: '320kbps',
              audioItag: audio.itag,
              sizeBytes: size,
              sizeMB: (size / 1024 / 1024).toFixed(2),
              sizeText: formatBytes(size),
              filename: prettyName,
              token,
              expiresIn: '2m',
              expiresAt: Date.now() + TOKEN_TTL,
              dl: dlUrl
            }
          })
        } finally {
          if (fs.existsSync(audioPath)) fs.unlinkSync(audioPath)
        }
      }

      // ═══════════════════════════════════════════════════
      //  MP4
      // ═══════════════════════════════════════════════════
      const targetVideo = info.mp4.find(f => (f.quality || '').toLowerCase() === `${q}p`)

      if (!targetVideo) {
        return res.status(404).json({
          status: false,
          message: `Calidad ${q}p no disponible en MP4`,
          availableQualities: availableMp4
        })
      }

      // 360p (hasAudio) → sin ffmpeg
      if (targetVideo.hasAudio) {
        const storageFile = `${videoId}_${q}p.mp4`
        const outPath = path.join(TMP, storageFile)

        if (!fs.existsSync(outPath)) {
          await downloadStream(targetVideo.url, outPath)
        }

        const size = fs.statSync(outPath).size
        const prettyName = `${slug}_${q}p.mp4`
        const token = createToken(storageFile)
        const dlUrl = `${base}/dl/${encodeURIComponent(prettyName)}?k=${token}`

        return res.json({
          status: true,
          mode: 'down',
          format: 'mp4',
          quality: `${q}p`,
          result: {
            videoId: info.videoId,
            title: info.title,
            author: info.author,
            thumbnail: info.thumbnail,
            durationSeconds: info.durationSeconds,
            format: 'mp4',
            quality: `${q}p`,
            videoItag: targetVideo.itag,
            audioItag: null,
            sizeBytes: size,
            sizeMB: (size / 1024 / 1024).toFixed(2),
            sizeText: formatBytes(size),
            muxed: false,
            ffmpeg: false,
            filename: prettyName,
            token,
            expiresIn: '2m',
            expiresAt: Date.now() + TOKEN_TTL,
            dl: dlUrl,
            availableQualities: availableMp4
          }
        })
      }

      // 720p+ (needsAudio) → ffmpeg
      const audio = info.mp3.find(f => f.itag === 140)
        || info.mp3.find(f => f.itag === 139)
        || info.mp3[0]

      if (!audio) {
        return res.status(404).json({
          status: false,
          message: 'No hay audio para muxear',
          availableQualities: availableMp4
        })
      }

      const tmpId = crypto.randomBytes(8).toString('hex')
      const videoPath = path.join(TMP, `${tmpId}_video.mp4`)
      const audioPath = path.join(TMP, `${tmpId}_audio.m4a`)
      const storageFile = `${videoId}_${q}p.mp4`
      const outPath = path.join(TMP, storageFile)

      try {
        await downloadStream(targetVideo.url, videoPath)
        await downloadStream(audio.url, audioPath)
        const size = await muxWithFfmpeg(videoPath, audioPath, outPath)

        const prettyName = `${slug}_${q}p.mp4`
        const token = createToken(storageFile)
        const dlUrl = `${base}/dl/${encodeURIComponent(prettyName)}?k=${token}`

        return res.json({
          status: true,
          mode: 'down',
          format: 'mp4',
          quality: `${q}p`,
          result: {
            videoId: info.videoId,
            title: info.title,
            author: info.author,
            thumbnail: info.thumbnail,
            durationSeconds: info.durationSeconds,
            format: 'mp4',
            quality: `${q}p`,
            videoItag: targetVideo.itag,
            audioItag: audio.itag,
            sizeBytes: size,
            sizeMB: (size / 1024 / 1024).toFixed(2),
            sizeText: formatBytes(size),
            muxed: true,
            ffmpeg: true,
            filename: prettyName,
            token,
            expiresIn: '2m',
            expiresAt: Date.now() + TOKEN_TTL,
            dl: dlUrl,
            availableQualities: availableMp4
          }
        })
      } finally {
        if (fs.existsSync(videoPath)) fs.unlinkSync(videoPath)
        if (fs.existsSync(audioPath)) fs.unlinkSync(audioPath)
      }

    } catch (err) {
      return res.status(500).json({ status: false, message: err.message })
    }
  })

  // ─── LINK BONITO: /dl/:file?k=:token ────────────────────
  app.get('/dl/:file', (req, res) => {
    serveByToken(String(req.query.k || ''), req.params.file, req, res)
  })

  // ─── backward compat: /api/yt/file/:token ───────────────
  app.get('/api/yt/file/:token', (req, res) => {
    serveByToken(String(req.params.token), null, req, res)
  })

}