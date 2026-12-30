// src/api/download/yt-apk.js
import { impit, search, downloadVideo } from '../../scraper/youtube.js'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const TMP = path.join(process.cwd(), 'tmp_yt')
if (!fs.existsSync(TMP)) fs.mkdirSync(TMP, { recursive: true })

// ─── TOKENS DE DESCARGA (expiran en 2 min) ────────────────
const TOKEN_TTL = 2 * 60 * 1000
const tokens = new Map()

function createToken(file) {
  const token = crypto.randomBytes(16).toString('hex')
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

export default function (app) {

  // ─── BUSCAR ─────────────────────────────────────────────
  app.get('/api/yt/search', async (req, res) => {
    try {
      const { q, limit } = req.query
      if (!q) return res.status(400).json({ status: false, message: 'Falta el parámetro ?q=' })

      const results = await search(impit, String(q))
      const limited = results.slice(0, Number(limit) || 10)

      return res.json({
        status: true,
        mode: 'search',
        query: String(q),
        total: limited.length,
        result: limited
      })
    } catch (err) {
      return res.status(500).json({ status: false, message: err.message })
    }
  })

  // ─── DESCARGAR ──────────────────────────────────────────
  app.get('/api/yt/download', async (req, res) => {
    try {
      const { url, id, quality = '360' } = req.query
      const target = url || id

      if (!target) {
        return res.status(400).json({ status: false, message: 'Falta el parámetro ?url= o ?id=' })
      }

      const videoId = extractVideoId(String(target))
      if (!videoId) {
        return res.status(400).json({ status: false, message: 'URL o ID de YouTube inválido' })
      }

      const q = String(quality).toLowerCase().replace(/p$/, '')

      // ─── descarga con el scraper (guarda en downloads/) ─
      const outPath = await downloadVideo(impit, videoId, TMP)
      const filename = path.basename(outPath)
      const size = fs.statSync(outPath).size

      // ─── token de 2 min ────────────────────────────────
      const token = createToken(filename)
      const dlUrl = `${req.protocol}://${req.get('host')}/api/yt/file/${token}`

      return res.json({
        status: true,
        mode: 'down',
        quality: `${q}p`,
        result: {
          videoId,
          quality: `${q}p`,
          filename,
          sizeBytes: size,
          sizeMB: (size / 1024 / 1024).toFixed(2),
          sizeText: formatBytes(size),
          token,
          expiresIn: '2m',
          expiresAt: Date.now() + TOKEN_TTL,
          dl: dlUrl
        }
      })

    } catch (err) {
      return res.status(500).json({ status: false, message: err.message })
    }
  })

  // ─── SERVIR ARCHIVO POR TOKEN ──────────────────────────
  app.get('/api/yt/file/:token', (req, res) => {
    try {
      const token = String(req.params.token)
      const entry = getToken(token)

      if (!entry) {
        return res.status(404).json({ status: false, message: 'Token inválido o expirado (2 min)' })
      }

      const fp = path.join(TMP, entry.file)
      if (!fs.existsSync(fp)) {
        tokens.delete(token)
        return res.status(404).json({ status: false, message: 'Archivo no encontrado' })
      }

      const stat = fs.statSync(fp)
      res.setHeader('Content-Type', 'video/mp4')
      res.setHeader('Accept-Ranges', 'bytes')
      res.setHeader('Content-Disposition', `inline; filename="${entry.file}"`)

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

  // ─── STALKER (no existe en el scraper actual) ──────────
  app.get('/api/yt/stalk', async (req, res) => {
    return res.status(501).json({
      status: false,
      message: 'Stalker no implementado en el scraper actual'
    })
  })

}