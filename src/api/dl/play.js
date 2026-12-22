
const axios = require('axios')
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const https = require('node:https')

module.exports = function (app) {
  const API = 'https://ytstream-download-youtube-videos.p.rapidapi.com/dl'
  const API_KEY = '6fabfe3ba0msha10853256d5c5f9p1c1247jsnf1625ea46cb6'

  const TMP = path.join(process.cwd(), 'tmp_ytstream')

  if (!fs.existsSync(TMP)) {
    fs.mkdirSync(TMP, { recursive: true })
  }

  const client = axios.create({
    timeout: 300000,
    maxContentLength: Infinity,
    maxBodyLength: Infinity,
    httpAgent: new http.Agent({ keepAlive: true, maxSockets: 64 }),
    httpsAgent: new https.Agent({ keepAlive: true, maxSockets: 64 }),
    headers: {
      'x-rapidapi-host': 'ytstream-download-youtube-videos.p.rapidapi.com',
      'x-rapidapi-key': API_KEY
    }
  })

  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

  function getId(input) {
    try {
      const u = new URL(input)
      const id = u.hostname === 'youtu.be'
        ? u.pathname.slice(1)
        : u.searchParams.get('v') || u.pathname.split('/').filter(Boolean).pop()

      return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null
    } catch {
      return /^[A-Za-z0-9_-]{11}$/.test(input) ? input : null
    }
  }

  function safeName(name) {
    return String(name || 'video')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .replace(/_+/g, '_')
      .slice(0, 70) || 'video'
  }

  function getExtension(mime, type) {
    const m = String(mime || '').toLowerCase()

    if (m.includes('webm')) return 'webm'
    if (m.includes('mp4') && m.startsWith('audio/')) return 'm4a'
    if (m.includes('mpeg')) return 'mp3'
    if (m.includes('ogg')) return 'ogg'
    if (m.includes('audio/')) return 'm4a'

    return 'mp4'
  }

  async function getFormats(id) {
    const { data } = await client.get(API, {
      params: { id }
    })

    if (data.status !== 'OK') {
      throw new Error(JSON.stringify(data).slice(0, 500))
    }

    const list = []

    for (const f of data.formats || []) {
      list.push({
        tipo: 'VIDEO+AUDIO',
        label: f.qualityLabel,
        itag: f.itag,
        w: f.width,
        h: f.height,
        mime: f.mimeType,
        size: f.contentLength || '?',
        fps: f.fps,
        url: f.url
      })
    }

    for (const f of data.adaptiveFormats || []) {
      const isAudio = (f.mimeType || '').startsWith('audio/')

      list.push({
        tipo: isAudio ? 'SOLO AUDIO' : 'SOLO VIDEO',
        label: isAudio ? `Audio ${f.itag}` : f.qualityLabel,
        itag: f.itag,
        w: f.width || 0,
        h: f.height || 0,
        mime: f.mimeType,
        size: f.contentLength || '?',
        fps: f.fps || '-',
        url: f.url
      })
    }

    const seen = new Set()

    const uniq = list.filter(x => {
      if (seen.has(x.itag)) return false
      seen.add(x.itag)
      return true
    })

    uniq.sort((a, b) => {
      if (a.tipo !== b.tipo) {
        return a.tipo === 'VIDEO+AUDIO' ? -1 : 1
      }
      return (b.h || 0) - (a.h || 0)
    })

    return { data, uniq }
  }

  async function downloadFile(url, dest) {
    const response = await axios.get(url, {
      responseType: 'stream',
      timeout: 300000,
      maxRedirects: 10,
      maxContentLength: Infinity,
      headers: {
        'User-Agent': UA,
        Accept: '*/*'
      },
      httpsAgent: new https.Agent({ keepAlive: true }),
      httpAgent: new http.Agent({ keepAlive: true })
    })

    if (response.status < 200 || response.status >= 300) {
      response.data.destroy()
      throw new Error(`Download HTTP ${response.status}`)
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

  app.get('/download/ytstream', async (req, res) => {
    let dest = null

    try {
      const { url, sel } = req.query

      if (!url) {
        return res.status(400).json({
          status: false,
          message: 'Falta el parámetro ?url='
        })
      }

      const id = getId(url)

      if (!id) {
        return res.status(400).json({
          status: false,
          message: 'URL de YouTube inválida'
        })
      }

      const { data, uniq } = await getFormats(id)

      if (!sel || Number(sel) === 0) {
        return res.json({
          status: true,
          id: data.id,
          title: data.title,
          channelTitle: data.channelTitle,
          lengthSeconds: data.lengthSeconds,
          total: uniq.length,
          qualities: uniq.map((q, i) => ({
            numero: i + 1,
            label: q.label,
            tipo: q.tipo,
            itag: q.itag,
            mimeType: q.mime,
            width: q.w,
            height: q.h,
            fps: q.fps,
            size: q.size,
            sizeMB: q.size !== '?' ? (Number(q.size) / 1024 / 1024).toFixed(2) : null
          }))
        })
      }

      const selected = Number(sel)

      if (!Number.isInteger(selected) || selected < 1 || selected > uniq.length) {
        return res.status(400).json({
          status: false,
          message: `Calidad no disponible. Selecciona del 1 al ${uniq.length}`
        })
      }

      const chosen = uniq[selected - 1]
      const start = Date.now()

      const ext = getExtension(chosen.mime, chosen.tipo)
      const filename = `${safeName(data.title)}_${id}_${chosen.itag}.${ext}`

      dest = path.join(TMP, filename)

      const size = await downloadFile(chosen.url, dest)

      const payload = {
        id: data.id,
        title: data.title,
        channelTitle: data.channelTitle,
        lengthSeconds: data.lengthSeconds,
        numero: selected,
        label: chosen.label,
        tipo: chosen.tipo,
        itag: chosen.itag,
        mimeType: chosen.mime,
        width: chosen.w,
        height: chosen.h,
        fps: chosen.fps,
        size,
        sizeMB: (size / 1024 / 1024).toFixed(2),
        filename,
        duration_ms: Date.now() - start,
        dl: `${req.protocol}://${req.get('host')}/ytstream/${encodeURIComponent(filename)}`
      }

      return res.json({
        status: true,
        creator: "Nexu's Light",
        data: payload
      })

    } catch (e) {
      if (dest && fs.existsSync(dest)) {
        fs.unlinkSync(dest)
      }

      return res.status(500).json({
        status: false,
        creator: "Nexu's Light",
        message: e.message
      })
    }
  })

  app.get('/ytstream/:file', (req, res) => {
    try {
      const file = path.basename(req.params.file)
      const fp = path.join(TMP, file)

      if (!fs.existsSync(fp)) {
        return res.status(404).json({
          status: false,
          message: 'Archivo no encontrado'
        })
      }

      const stat = fs.statSync(fp)
      const ext = path.extname(file).slice(1).toLowerCase()

      const mimeTypes = {
        mp4: 'video/mp4',
        webm: 'video/webm',
        m4a: 'audio/mp4',
        mp3: 'audio/mpeg',
        ogg: 'audio/ogg'
      }

      res.setHeader('Content-Type', mimeTypes[ext] || 'application/octet-stream')
      res.setHeader('Accept-Ranges', 'bytes')
      res.setHeader('Content-Disposition', `inline; filename="${file}"`)
      res.setHeader('Cache-Control', 'public, max-age=3600')

      const range = req.headers.range

      if (range) {
        const match = range.match(/^bytes=(\d*)-(\d*)$/)

        if (!match || (!match[1] && !match[2])) {
          res.setHeader('Content-Range', `bytes */${stat.size}`)
          return res.status(416).end()
        }

        let start
        let end

        if (!match[1]) {
          const suffix = Number(match[2])
          if (!Number.isSafeInteger(suffix) || suffix <= 0) {
            res.setHeader('Content-Range', `bytes */${stat.size}`)
            return res.status(416).end()
          }
          start = Math.max(0, stat.size - suffix)
          end = stat.size - 1
        } else {
          start = Number(match[1])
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
      if (!res.headersSent) {
        return res.status(500).json({
          status: false,
          message: err.message
        })
      }

      res.destroy()
    }
  })
}
