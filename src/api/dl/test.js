// src/api/download/yt-apk.js
import { ytApkSearch, ytApkDownload, ytApkStalker } from '../../scraper/youtube.js'

export default function (app) {

  // ─── BUSCAR ─────────────────────────────────────────────
  // GET /api/yt/search?q=lofi+hip+hop&limit=10
  app.get('/api/yt/search', async (req, res) => {
    try {
      const { q, limit } = req.query
      if (!q) {
        return res.status(400).json({ status: false, message: 'Falta el parámetro ?q=' })
      }
      const data = await ytApkSearch(String(q), Number(limit) || 10)
      return res.json(data)
    } catch (err) {
      return res.status(500).json({ status: false, message: err.message })
    }
  })

  // ─── DESCARGAR ──────────────────────────────────────────
  // GET /api/yt/download?url=https://youtu.be/dQw4w9WgXcQ
  // GET /api/yt/download?id=dQw4w9WgXcQ
  app.get('/api/yt/download', async (req, res) => {
    try {
      const { url, id } = req.query
      const target = url || id

      if (!target) {
        return res.status(400).json({
          status: false,
          message: 'Falta el parámetro ?url= o ?id='
        })
      }

      const data = await ytApkDownload(String(target))
      return res.json(data)
    } catch (err) {
      return res.status(500).json({ status: false, message: err.message })
    }
  })

  // ─── STALKER ────────────────────────────────────────────
  // GET /api/yt/stalk?channel=@MrBeast
  app.get('/api/yt/stalk', async (req, res) => {
    try {
      const { channel, id, url } = req.query
      const target = channel || id || url

      if (!target) {
        return res.status(400).json({
          status: false,
          message: 'Falta el parámetro ?channel=, ?id= o ?url='
        })
      }

      const data = await ytApkStalker(String(target))
      return res.json(data)
    } catch (err) {
      return res.status(500).json({ status: false, message: err.message })
    }
  })

}