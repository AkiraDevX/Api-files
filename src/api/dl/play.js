const axios = require('axios')
const https = require('https')
const crypto = require('crypto')

module.exports = function (app) {
  const API = 'https://ytstream-download-youtube-videos.p.rapidapi.com/dl'
  const API_KEY = '6fabfe3ba0msha10853256d5c5f9p1c1247jsnf1625ea46cb6'
  const HOST = 'ytstream-download-youtube-videos.p.rapidapi.com'
  const ASAL = 'https://ytdownloader.tech'

  const tokens = new Map()
  const CONNECTIONS = 8

  const agent = new https.Agent({
    keepAlive: true,
    maxSockets: 30
  })

  const HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
    'Accept': '*/*',
    'Referer': 'https://www.youtube.com/'
  }

  const YT_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Mobile Safari/537.36',
    'Accept': '*/*',
    'Accept-Language': 'id-ID,id;q=0.9',
    'Sec-Ch-Ua': '"Chromium";v="147", "Not.A/Brand";v="8"',
    'Sec-Ch-Ua-Mobile': '?1',
    'Sec-Ch-Ua-Platform': '"Android"',
    'Sec-Fetch-Dest': 'empty',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Site': 'same-origin',
    'Origin': ASAL,
    'Referer': ASAL + '/'
  }

  const tidur = ms => new Promise(resolve => setTimeout(resolve, ms))

  function ukuran(bytes) {
    if (!bytes) return null
    return bytes >= 1e9
      ? (bytes / 1e9).toFixed(2) + ' GB'
      : (bytes / 1e6).toFixed(2) + ' MB'
  }

  function getId(url) {
    const match = String(url).match(
      /(?:youtube\.com\/(?:watch\?.*v=|embed\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/
    )
    return match ? match[1] : null
  }

  function slugify(text) {
    return String(text || 'audio')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9-_ ]/g, '')
      .trim()
      .replace(/\s+/g, '-')
      .slice(0, 100) || 'audio'
  }

  function getSize(format) {
    return Number(
      format.contentLength ||
      format.content_length ||
      format.clen ||
      0
    )
  }

  async function checkAudio(url, headers = HEADERS) {
    try {
      const response = await axios.get(url, {
        responseType: 'stream',
        httpsAgent: agent,
        timeout: 15000,
        headers: {
          ...headers,
          Range: 'bytes=0-0'
        },
        validateStatus: () => true
      })

      const status = response.status
      const contentRange = response.headers['content-range']
      const contentLength = Number(response.headers['content-length'] || 0)

      response.data.destroy()

      return {
        available: status === 200 || status === 206,
        range: status === 206 && !!contentRange,
        code: status,
        size: Number(contentRange?.split('/')[1]) || contentLength
      }
    } catch (error) {
      return {
        available: false,
        range: false,
        code: error.response?.status || 0,
        size: 0,
        message: error.message
      }
    }
  }

  // Respaldo ytdownloader.tech
  async function getBackupAudio(url) {
    let meta = null

    for (let i = 0; i < 3 && !meta; i++) {
      if (i) await tidur(i === 1 ? 2500 : 5000)

      const response = await axios.post(
        ASAL + '/api/resolve',
        { url },
        {
          headers: {
            ...YT_HEADERS,
            'Content-Type': 'application/json'
          },
          timeout: 60000,
          validateStatus: () => true
        }
      )

      if (response.status === 200 && response.data?.videoId) {
        meta = response.data
      } else if (response.status !== 503) {
        throw new Error(
          response.data?.error ||
          `Ytdownloader resolve: HTTP ${response.status}`
        )
      }
    }

    if (!meta) {
      throw new Error('Ytdownloader está ocupado o no pudo resolver el video')
    }

    const views = meta.prepared?.views || {}

    async function preparar(prepKey, body, maxPoll = 16) {
      const cached = views[prepKey]

      if (cached && (cached.url || cached.saveUrl || cached.token)) {
        return cached
      }

      const start = await axios.post(
        ASAL + '/api/prepare',
        body,
        {
          headers: {
            ...YT_HEADERS,
            'Content-Type': 'application/json'
          },
          timeout: 60000,
          validateStatus: () => true
        }
      )

      if (start.data?.status === 'ready') return start.data
      if (!start.data?.job) return null

      for (let i = 0; i < maxPoll; i++) {
        await tidur(3000)

        const poll = await axios.get(
          ASAL + '/api/prepare?job=' + encodeURIComponent(start.data.job),
          {
            headers: YT_HEADERS,
            timeout: 30000,
            validateStatus: () => true
          }
        )

        if (poll.status === 429) continue
        if (poll.status === 404) return null

        if (poll.data?.status === 'ready') {
          return poll.data
        }
      }

      return null
    }

    const audio = meta.mp3
    const m4a = meta.m4a

    let audioView = null
    let backupUrl = null
    let type = 'audio/mpeg'
    let bitrate = 128

    if (audio) {
      audioView = await preparar(
        'audio:' + audio.formatId,
        {
          videoId: meta.videoId,
          formatId: audio.formatId,
          media: 'audio',
          title: meta.title,
          artist: meta.channel
        },
        16
      )

      if (audioView?.token) {
        backupUrl = ASAL + '/api/mp3?token=' +
          encodeURIComponent(audioView.token) +
          '&bitrate=' + bitrate
      } else if (audioView?.url) {
        backupUrl = audioView.url
      } else if (audioView?.saveUrl) {
        backupUrl = ASAL + audioView.saveUrl
      }
    }

    if (!backupUrl && m4a) {
      const m4aView = await preparar(
        'm4a:' + m4a.formatId,
        {
          videoId: meta.videoId,
          formatId: m4a.formatId,
          media: 'm4a'
        },
        16
      )

      backupUrl = m4aView?.url ||
        (m4aView?.saveUrl ? ASAL + m4aView.saveUrl : null)

      if (backupUrl) {
        type = 'audio/mp4'
        bitrate = m4a.bitrateKbps || 128
      }
    }

    if (!backupUrl) {
      throw new Error('Ytdownloader no pudo preparar el audio')
    }

    return {
      url: backupUrl,
      type,
      bitrate,
      title: meta.title || 'YouTube Audio',
      source: 'ytdownloader.tech',
      headers: YT_HEADERS
    }
  }

  app.get('/download/mp3', async (req, res) => {
    try {
      const { url } = req.query
      const sel = Math.max(1, Number(req.query.sel || 20))

      if (!url) {
        return res.status(400).json({
          status: false,
          creator: "Nexu's Light",
          message: 'Falta el parámetro url'
        })
      }

      const id = getId(url)

      if (!id) {
        return res.status(400).json({
          status: false,
          creator: "Nexu's Light",
          message: 'URL de YouTube inválida'
        })
      }

      const response = await axios.get(API, {
        params: { id },
        headers: {
          'x-rapidapi-key': API_KEY,
          'x-rapidapi-host': HOST
        },
        timeout: 30000
      })

      const data = response.data

      const formats = [
        ...(data.formats || []),
        ...(data.adaptiveFormats || [])
      ]

      const unique = [
        ...new Map(formats.map(f => [f.itag, f])).values()
      ]

      const audioFormats = unique.filter(f =>
        f.url &&
        f.mimeType &&
        f.mimeType.includes('audio/')
      )

      if (!audioFormats.length) {
        return res.status(404).json({
          status: false,
          creator: "Nexu's Light",
          available: false,
          message: 'No hay formatos de audio disponibles'
        })
      }

      const format = audioFormats[sel - 1] || audioFormats[0]

      let selected = {
        url: format.url,
        size: getSize(format),
        type: format.mimeType,
        quality: format.audioQuality || null,
        bitrate: format.bitrate || null,
        itag: format.itag,
        source: 'RapidAPI',
        headers: HEADERS
      }

      let check = await checkAudio(selected.url, selected.headers)

      if (check.code === 403) {
        try {
          const backup = await getBackupAudio(url)
          const backupCheck = await checkAudio(backup.url, backup.headers)

          if (!backupCheck.available) {
            throw new Error(
              `El respaldo también falló: HTTP ${backupCheck.code}`
            )
          }

          selected = {
            ...backup,
            size: backupCheck.size,
            range: backupCheck.range,
            itag: null,
            quality: backup.bitrate + ' kbps'
          }

          check = backupCheck

        } catch (backupError) {
          return res.json({
            status: true,
            creator: "Nexu's Light",
            available: false,
            title: data.title || 'YouTube Audio',
            source: 'ytdownloader.tech',
            code: 403,
            message: backupError.message
          })
        }
      }

      if (!check.available) {
        return res.json({
          status: true,
          creator: "Nexu's Light",
          available: false,
          title: data.title || 'YouTube Audio',
          format: selected.type,
          itag: selected.itag,
          code: check.code,
          message: check.message || `Audio no disponible: HTTP ${check.code}`
        })
      }

      const size = selected.size || check.size || 0
      const title = data.title || selected.title || 'YouTube Audio'
      const extension = selected.type?.includes('webm') ? 'webm' : 'm4a'
      const fileName = `${slugify(title)}.${extension}`
      const token = crypto.randomBytes(18).toString('hex')

      tokens.set(token, {
        url: selected.url,
        size,
        range: check.range,
        type: selected.type,
        title,
        source: selected.source,
        headers: selected.headers
      })

      setTimeout(() => tokens.delete(token), 30 * 60 * 1000)

      return res.json({
        status: true,
        creator: "Nexu's Light",
        available: true,
        title,
        format: selected.type,
        quality: selected.quality,
        bitrate: selected.bitrate || null,
        itag: selected.itag,
        source: selected.source,
        size_bytes: size || null,
        size_label: ukuran(size),
        connections: check.range && size ? CONNECTIONS : 1,
        download: `${req.protocol}://${req.get('host')}/stream/audio/${encodeURIComponent(fileName)}?token=${token}`
      })

    } catch (error) {
      return res.status(500).json({
        status: false,
        creator: "Nexu's Light",
        available: false,
        message: error.response?.data || error.message
      })
    }
  })

  app.get('/stream/audio/:filename', async (req, res) => {
    const item = tokens.get(req.query.token)

    if (!item) {
      return res.status(404).json({
        status: false,
        available: false,
        message: 'Enlace expirado o inválido'
      })
    }

    const size = item.size
    const headers = item.headers || HEADERS

    if (!size || !item.range) {
      try {
        const response = await axios.get(item.url, {
          responseType: 'stream',
          httpsAgent: agent,
          timeout: 60000,
          headers: {
            ...headers,
            ...(req.headers.range ? { Range: req.headers.range } : {})
          },
          validateStatus: () => true
        })

        if (response.status !== 200 && response.status !== 206) {
          response.data.destroy()

          return res.status(response.status).json({
            status: false,
            available: false,
            message: `Error del servidor de audio: ${response.status}`
          })
        }

        res.status(response.status)
        res.setHeader('Content-Type', item.type)
        res.setHeader('Content-Disposition', `inline; filename="${item.title.replace(/["\\]/g, '')}.m4a"`)
        res.setHeader('Accept-Ranges', item.range ? 'bytes' : 'none')

        if (response.headers['content-length']) {
          res.setHeader('Content-Length', response.headers['content-length'])
        }

        if (response.headers['content-range']) {
          res.setHeader('Content-Range', response.headers['content-range'])
        }

        response.data.pipe(res)

      } catch (error) {
        if (!res.headersSent) {
          res.status(502).json({
            status: false,
            available: false,
            message: error.message
          })
        }
      }

      return
    }

    let start = 0
    let end = size - 1

    const range = req.headers.range

    if (range) {
      const match = range.match(/bytes=(\d*)-(\d*)/)

      if (!match) return res.status(416).end()

      if (match[1]) start = Number(match[1])
      if (match[2]) end = Number(match[2])

      if (start >= size || end >= size || start > end) {
        return res.status(416).end()
      }
    }

    const total = end - start + 1
    const chunkSize = Math.ceil(total / CONNECTIONS)
    const ranges = []

    for (let i = 0; i < CONNECTIONS; i++) {
      const from = start + i * chunkSize
      const to = Math.min(from + chunkSize - 1, end)

      if (from <= end) ranges.push({ from, to })
    }

    const streams = []

    try {
      const requests = await Promise.all(
        ranges.map(async r => {
          const response = await axios.get(item.url, {
            responseType: 'stream',
            httpsAgent: agent,
            timeout: 60000,
            headers: {
              ...headers,
              Range: `bytes=${r.from}-${r.to}`
            },
            validateStatus: () => true
          })

          if (response.status !== 206) {
            response.data.destroy()
            throw new Error(`Error de audio: HTTP ${response.status}`)
          }

          return response.data
        })
      )

      streams.push(...requests)

      res.status(range ? 206 : 200)
      res.setHeader('Content-Type', item.type)
      res.setHeader('Accept-Ranges', 'bytes')
      res.setHeader('Content-Length', total)
      res.setHeader('Content-Disposition', `inline; filename="${item.title.replace(/["\\]/g, '')}.m4a"`)

      if (range) {
        res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`)
      }

      for (const stream of streams) {
        await new Promise((resolve, reject) => {
          stream.on('error', reject)
          stream.on('end', resolve)
          stream.pipe(res, { end: false })
        })
      }

      res.end()

    } catch (error) {
      for (const stream of streams) stream.destroy()

      if (!res.headersSent) {
        res.status(502).json({
          status: false,
          available: false,
          creator: "Nexu's Light",
          message: error.message
        })
      } else {
        res.destroy(error)
      }
    }
  })
}