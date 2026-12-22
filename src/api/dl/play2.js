const axios = require('axios')
const https = require('https')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { spawn } = require('child_process')

module.exports = function (app) {
  const API = 'https://ytstream-download-youtube-videos.p.rapidapi.com/dl'
  const API_KEY = '6fabfe3ba0msha10853256d5c5f9p1c1247jsnf1625ea46cb6'
  const HOST = 'ytstream-download-youtube-videos.p.rapidapi.com'

  const BACKUP = 'https://ytdownloader.tech'
  const CONNECTIONS = 8
  const DIR = path.join(process.cwd(), 'files')
  const tokens = new Map()
  const agent = new https.Agent({ keepAlive: true, maxSockets: 40 })

  if (!fs.existsSync(DIR)) fs.mkdirSync(DIR, { recursive: true })

  const HEADERS = {
    'User-Agent': 'Mozilla/5.0',
    'x-rapidapi-host': HOST,
    'x-rapidapi-key': API_KEY
  }

  const YT_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 Chrome/147.0.0.0 Mobile Safari/537.36',
    'Origin': BACKUP,
    'Referer': BACKUP + '/'
  }

  function getId(input) {
    return (input.match(/(?:v=|youtu\.be\/|shorts\/|embed\/|live\/)([A-Za-z0-9_-]{11})/) || [])[1] || input
  }

  function sizeLabel(bytes) {
    if (!bytes || !Number.isFinite(bytes)) return null
    return bytes >= 1024 ** 3
      ? (bytes / 1024 ** 3).toFixed(2) + ' GB'
      : (bytes / 1024 ** 2).toFixed(2) + ' MB'
  }

  function safeName(name) {
    return String(name || 'video')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 100) || 'video'
  }

  function getSize(headers) {
    const cr = headers['content-range']
    if (cr) {
      const match = cr.match(/\/(\d+)/)
      if (match) return Number(match[1])
    }

    const cl = headers['content-length']
    return cl && Number(cl) > 0 ? Number(cl) : null
  }

  async function probe(url, headers) {
    const response = await axios.get(url, {
      headers: { ...headers, Range: 'bytes=0-0' },
      responseType: 'stream',
      timeout: 20000,
      httpsAgent: agent,
      validateStatus: () => true
    })

    const result = {
      status: response.status,
      size: getSize(response.headers),
      range: response.status === 206
    }

    response.data.destroy()
    return result
  }

  async function downloadRange(url, start, end, file, headers) {
    const response = await axios.get(url, {
      headers: { ...headers, Range: `bytes=${start}-${end}` },
      responseType: 'stream',
      timeout: 180000,
      httpsAgent: agent,
      validateStatus: () => true
    })

    if (response.status !== 206) {
      response.data.destroy()
      throw new Error(`El servidor no soporta Range (${response.status})`)
    }

    await new Promise((resolve, reject) => {
      const output = fs.createWriteStream(file)
      response.data.pipe(output)
      output.on('finish', resolve)
      output.on('error', reject)
      response.data.on('error', reject)
    })
  }

  async function downloadParallel(url, file, size, headers) {
    if (!size) throw new Error('No se pudo determinar el tamaño del archivo')

    const parts = []
    const chunk = Math.ceil(size / CONNECTIONS)

    for (let i = 0; i < CONNECTIONS; i++) {
      const start = i * chunk
      const end = Math.min(start + chunk - 1, size - 1)
      if (start > end) break

      parts.push({
        start,
        end,
        file: `${file}.${i}.part`
      })
    }

    try {
      await Promise.all(parts.map(p =>
        downloadRange(url, p.start, p.end, p.file, headers)
      ))

      const output = fs.createWriteStream(file)

      for (const part of parts) {
        await new Promise((resolve, reject) => {
          const input = fs.createReadStream(part.file)
          input.pipe(output, { end: false })
          input.on('end', resolve)
          input.on('error', reject)
        })
      }

      await new Promise((resolve, reject) => {
        output.end()
        output.on('finish', resolve)
        output.on('error', reject)
      })
    } finally {
      for (const part of parts) {
        fs.unlink(part.file, () => {})
      }
    }
  }

  async function downloadFile(url, file, info, headers) {
    if (info.range && info.size) {
      return downloadParallel(url, file, info.size, headers)
    }

    const response = await axios.get(url, {
      responseType: 'stream',
      timeout: 240000,
      httpsAgent: agent,
      headers,
      validateStatus: status => status >= 200 && status < 300
    })

    await new Promise((resolve, reject) => {
      const output = fs.createWriteStream(file)
      response.data.pipe(output)
      output.on('finish', resolve)
      output.on('error', reject)
      response.data.on('error', reject)
    })
  }

  function runFFmpeg(video, audio, output) {
    return new Promise((resolve, reject) => {
      const ff = spawn('ffmpeg', [
        '-y',
        '-i', video,
        '-i', audio,
        '-map', '0:v:0',
        '-map', '1:a:0',
        '-c:v', 'copy',
        '-c:a', 'copy',
        '-movflags', '+faststart',
        '-shortest',
        output
      ])

      let error = ''
      ff.stderr.on('data', d => error += d.toString())
      ff.on('error', reject)

      ff.on('close', code => {
        if (code === 0) resolve()
        else reject(new Error(error.slice(-1500) || `FFmpeg terminó con código ${code}`))
      })
    })
  }

  // =========================
  // RESPALDO YTDOWNLOADER
  // =========================

  async function backupResolve(input) {
    const { data } = await axios.post(
      `${BACKUP}/api/resolve`,
      { url: input },
      {
        headers: {
          ...YT_HEADERS,
          'Content-Type': 'application/json'
        },
        timeout: 45000
      }
    )

    if (!data || data.error) {
      throw new Error(data?.message || 'ytdownloader no pudo resolver el video')
    }

    return data
  }

  async function backupPrepare(videoId, formatId, media, meta) {
    const body = {
      videoId,
      formatId,
      media,
      title: meta.title || 'video',
      artist: meta.channel || meta.channelTitle || ''
    }

    const { data: start } = await axios.post(
      `${BACKUP}/api/prepare`,
      body,
      {
        headers: {
          ...YT_HEADERS,
          'Content-Type': 'application/json'
        },
        timeout: 45000
      }
    )

    let result = start?.data || start

    if (result?.status === 'ready') return result

    let job = result?.job || result?.jobId || start?.job

    if (!job) {
      if (result?.token || result?.url || result?.downloadUrl || result?.saveUrl) {
        return result
      }

      throw new Error('ytdownloader no devolvió el trabajo de preparación')
    }

    for (let i = 0; i < 40; i++) {
      await new Promise(resolve => setTimeout(resolve, 3000))

      try {
        const { data } = await axios.get(
          `${BACKUP}/api/prepare`,
          {
            params: { job },
            headers: YT_HEADERS,
            timeout: 20000
          }
        )

        result = data?.data || data

        if (
          result?.status === 'ready' ||
          result?.token ||
          result?.url ||
          result?.downloadUrl ||
          result?.saveUrl
        ) {
          return result
        }

        if (result?.status === 'failed' || result?.status === 'error') {
          throw new Error(result.message || 'Falló la preparación del respaldo')
        }
      } catch (e) {
        if (e.response?.status === 429) continue
        if (e.response?.status === 404) return null
        throw e
      }
    }

    throw new Error('Tiempo agotado preparando el respaldo')
  }

  function backupDownloadUrl(result, media, bitrate) {
    if (!result) return null

    const direct =
      result.downloadUrl ||
      result.url ||
      result.saveUrl ||
      result.fileUrl

    if (direct) {
      return direct.startsWith('http')
        ? direct
        : `${BACKUP}${direct.startsWith('/') ? '' : '/'}${direct}`
    }

    if (result.token) {
      if (media === 'audio') {
        return `${BACKUP}/api/mp3?token=${encodeURIComponent(result.token)}&bitrate=${bitrate || 128}`
      }

      return `${BACKUP}/api/file?token=${encodeURIComponent(result.token)}`
    }

    return null
  }

  async function getBackup(input, wantedHeight) {
    const resolved = await backupResolve(input)
    const meta = resolved.meta || resolved.data?.meta || resolved
    const videoId = meta.videoId || getId(input)

    const formats = meta.video_formats || resolved.video_formats || []

    if (!formats.length) {
      throw new Error('ytdownloader no encontró calidades MP4')
    }

    const videoFormat = formats
      .filter(f => {
        const mime = f.mimeType || f.mime || f.type || ''
        return !mime || String(mime).includes('mp4')
      })
      .sort((a, b) => {
        const ah = Number(a.height || a.quality || 0)
        const bh = Number(b.height || b.quality || 0)
        return Math.abs(ah - wantedHeight) - Math.abs(bh - wantedHeight)
      })[0] || formats[0]

    const videoFormatId =
      videoFormat.formatId ||
      videoFormat.format_id ||
      videoFormat.id

    if (!videoFormatId) {
      throw new Error('No se encontró formatId para el video de respaldo')
    }

    const preparedVideo = await backupPrepare(
      videoId,
      videoFormatId,
      'video',
      meta
    )

    const videoUrl = backupDownloadUrl(preparedVideo, 'video')

    if (!videoUrl) {
      throw new Error('No se obtuvo el enlace MP4 de respaldo')
    }

    const audioFormats = meta.m4a || []
    const audioFormat = Array.isArray(audioFormats)
      ? audioFormats[0]
      : audioFormats

    let audioUrl = null

    if (audioFormat) {
      const audioFormatId =
        audioFormat.formatId ||
        audioFormat.format_id ||
        audioFormat.id

      if (audioFormatId) {
        const preparedAudio = await backupPrepare(
          videoId,
          audioFormatId,
          'm4a',
          meta
        )

        audioUrl = backupDownloadUrl(preparedAudio, 'audio')
      }
    }

    return {
      title: meta.title || 'video',
      channel: meta.channel || meta.channelTitle || '',
      videoUrl,
      audioUrl,
      videoSize: Number(videoFormat.size_bytes || videoFormat.contentLength) || null,
      videoLabel: videoFormat.qualityLabel || videoFormat.quality || `${wantedHeight}p`,
      ttlMs: Number(meta.prepared?.ttlMs) || 600000,
      headers: YT_HEADERS
    }
  }

  // =========================
  // ENDPOINT MP4
  // =========================

  app.get('/download/mp4', async (req, res) => {
    const tempFiles = []

    try {
      const input = req.query.url
      const sel = Math.max(1, Number(req.query.sel || 1))

      if (!input) {
        return res.status(400).json({
          status: false,
          creator: "Nexu's Light",
          message: 'Falta el parámetro url'
        })
      }

      let source = 'ytstream'
      let title = ''
      let channel = ''
      let chosen = null
      let videoUrl = ''
      let audioUrl = null
      let headers = HEADERS
      let videoInfo = null
      let audioInfo = null

      // PRIMERO: RAPIDAPI
      try {
        const { data } = await axios.get(
          `${API}?id=${encodeURIComponent(getId(input))}`,
          {
            headers: HEADERS,
            timeout: 20000,
            httpsAgent: agent
          }
        )

        if (data.status !== 'OK') {
          throw new Error('RapidAPI no pudo obtener el video')
        }

        title = data.title
        channel = data.channelTitle

        const list = []
        const seen = new Set()

        for (const f of data.formats || []) {
          if (!f.url || !String(f.mimeType || '').startsWith('video/')) continue
          if (seen.has(String(f.itag))) continue
          seen.add(String(f.itag))

          list.push({
            tipo: 'VIDEO+AUDIO',
            label: f.qualityLabel || '360p',
            itag: Number(f.itag),
            height: Number(f.height) || 0,
            mime: f.mimeType,
            size: Number(f.contentLength) || null,
            url: f.url
          })
        }

        for (const f of data.adaptiveFormats || []) {
          if (!f.url || !String(f.mimeType || '').startsWith('video/')) continue
          if (seen.has(String(f.itag))) continue
          seen.add(String(f.itag))

          list.push({
            tipo: 'SOLO VIDEO',
            label: f.qualityLabel || 'Video',
            itag: Number(f.itag),
            height: Number(f.height) || 0,
            mime: f.mimeType,
            size: Number(f.contentLength) || null,
            url: f.url
          })
        }

        list.sort((a, b) => {
          if (a.tipo !== b.tipo) return a.tipo === 'VIDEO+AUDIO' ? -1 : 1
          return b.height - a.height
        })

        chosen = list[sel - 1]

        if (!chosen) {
          return res.status(400).json({
            status: false,
            creator: "Nexu's Light",
            message: `Calidad inválida. Disponibles: 1-${list.length}`,
            qualities: list.map((f, i) => ({
              numero: i + 1,
              label: f.label,
              tipo: f.tipo,
              itag: f.itag,
              size_bytes: f.size
            }))
          })
        }

        videoUrl = chosen.url

        if (chosen.tipo === 'SOLO VIDEO') {
          const audio = (data.adaptiveFormats || []).find(f =>
            Number(f.itag) === 140 &&
            String(f.mimeType || '').startsWith('audio/') &&
            f.url
          )

          if (!audio) throw new Error('No se encontró audio itag 140')
          audioUrl = audio.url
        }

        videoInfo = await probe(videoUrl, { 'User-Agent': 'Mozilla/5.0' })

        if (![200, 206].includes(videoInfo.status)) {
          throw new Error(`Video HTTP ${videoInfo.status}`)
        }

        if (audioUrl) {
          audioInfo = await probe(audioUrl, { 'User-Agent': 'Mozilla/5.0' })

          if (![200, 206].includes(audioInfo.status)) {
            throw new Error(`Audio HTTP ${audioInfo.status}`)
          }
        }

      } catch (primaryError) {
        // RESPALDO SI RAPIDAPI FALLA O DEVUELVE 403
        source = 'ytdownloader.tech'

        const wantedHeight = chosen?.height || 360
        const backup = await getBackup(input, wantedHeight)

        title = backup.title
        channel = backup.channel
        videoUrl = backup.videoUrl
        audioUrl = backup.audioUrl
        headers = backup.headers

        videoInfo = await probe(videoUrl, headers)

        if (![200, 206].includes(videoInfo.status)) {
          throw new Error(`Respaldo MP4 HTTP ${videoInfo.status}`)
        }

        if (audioUrl) {
          audioInfo = await probe(audioUrl, headers)

          if (![200, 206].includes(audioInfo.status)) {
            throw new Error(`Respaldo de audio HTTP ${audioInfo.status}`)
          }
        }

        chosen = {
          tipo: audioUrl ? 'SOLO VIDEO' : 'VIDEO+AUDIO',
          label: backup.videoLabel,
          itag: null,
          height: wantedHeight
        }
      }

      if (chosen.tipo === 'SOLO VIDEO' && !audioUrl) {
        throw new Error('No se pudo obtener audio para unir el MP4')
      }

      const token = crypto.randomBytes(12).toString('hex')
      const videoFile = path.join(DIR, `${token}_video`)
      const audioFile = path.join(DIR, `${token}_audio`)
      const outputFile = path.join(DIR, `${token}.mp4`)

      tempFiles.push(videoFile, audioFile, outputFile)

      // VIDEO+AUDIO: DESCARGA DIRECTA
      if (chosen.tipo === 'VIDEO+AUDIO') {
        await downloadFile(videoUrl, outputFile, videoInfo, headers)
      } else {
        // VIDEO SIN AUDIO: DESCARGA PARALELA Y UNIÓN FFMPEG
        await Promise.all([
          downloadFile(videoUrl, videoFile, videoInfo, headers),
          downloadFile(audioUrl, audioFile, audioInfo, headers)
        ])

        await runFFmpeg(videoFile, audioFile, outputFile)

        fs.unlink(videoFile, () => {})
        fs.unlink(audioFile, () => {})
      }

      const stat = fs.statSync(outputFile)

      if (!stat.size) throw new Error('El MP4 generado está vacío')

      const quality = chosen.label || `${chosen.height || 360}p`
      const displayTitle = `${title} - ${quality}`
      const fileName = `${safeName(title)}-${safeName(quality)}.mp4`

      tokens.set(token, {
        file: outputFile,
        size: stat.size,
        title,
        quality,
        displayTitle,
        fileName,
        source,
        expires: Date.now() + 30 * 60 * 1000
      })

      return res.json({
        status: true,
        available: true,
        creator: "Nexu's Light",
        source,
        title: displayTitle,
        original_title: title,
        channel,
        quality,
        selected: {
          numero: sel,
          label: quality,
          tipo: chosen.tipo,
          itag: chosen.itag,
          audio_itag: chosen.tipo === 'SOLO VIDEO' ? 140 : null
        },
        format: 'video/mp4',
        file_name: fileName,
        size_bytes: stat.size,
        size_label: sizeLabel(stat.size),
        connections: CONNECTIONS,
        stream: `${req.protocol}://${req.get('host')}/stream/video/${encodeURIComponent(fileName)}?token=${token}`,
        download: `${req.protocol}://${req.get('host')}/stream/video/${encodeURIComponent(fileName)}?token=${token}`
      })

    } catch (e) {
      for (const file of tempFiles) {
        fs.unlink(file, () => {})
      }

      return res.status(500).json({
        status: false,
        available: false,
        creator: "Nexu's Light",
        error: e.message
      })
    }
  })

  // =========================
  // STREAM VIDEO CON RANGE
  // =========================

  app.get('/stream/video/:filename', (req, res) => {
    const token = req.query.token
    const item = tokens.get(token)

    if (!item || item.expires < Date.now() || !fs.existsSync(item.file)) {
      tokens.delete(token)

      return res.status(404).json({
        status: false,
        creator: "Nexu's Light",
        message: 'Archivo no disponible o expirado'
      })
    }

    const range = req.headers.range

    res.setHeader('Accept-Ranges', 'bytes')
    res.setHeader('Content-Type', 'video/mp4')
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${item.fileName || 'video.mp4'}"`
    )

    if (range) {
      const match = range.match(/bytes=(\d*)-(\d*)/)
      if (!match) return res.status(416).end()

      const start = match[1] ? Number(match[1]) : 0
      const end = match[2]
        ? Math.min(Number(match[2]), item.size - 1)
        : item.size - 1

      if (start >= item.size || start > end) {
        return res.status(416).end()
      }

      res.status(206)
      res.setHeader('Content-Range', `bytes ${start}-${end}/${item.size}`)
      res.setHeader('Content-Length', end - start + 1)

      return fs.createReadStream(item.file, { start, end }).pipe(res)
    }

    res.setHeader('Content-Length', item.size)
    fs.createReadStream(item.file).pipe(res)
  })

  setInterval(() => {
    for (const [token, item] of tokens) {
      if (item.expires < Date.now()) {
        fs.unlink(item.file, () => {})
        tokens.delete(token)
      }
    }
  }, 60000).unref()
}