const crypto = require('crypto')

module.exports = function (app) {

  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
  const SITE = 'https://real-y2mate.com'
  const HUB = 'https://hub.convert1s.com'
  const META = 'https://yt-meta.convert1s.com'
  const SUPPORTER = 'https://ytmp3-supporter.ytmp3.gg'
  const DMCA = 'https://dmca.ytmp3.gg'

  function fail(code, message) {
    const error = new Error(message)
    error.code = code
    throw error
  }

  async function request(url, options = {}) {
    const response = await fetch(url, {
      ...options,
      headers: {
        'user-agent': UA,
        referer: `${SITE}/`,
        origin: SITE,
        ...(options.headers || {})
      },
      signal: AbortSignal.timeout(options.timeoutMs || 30000)
    })
    const text = await response.text()
    let data = null
    try { data = JSON.parse(text) } catch { data = null }
    if (!response.ok) fail('UPSTREAM', `${url} answered HTTP ${response.status}`)
    if (data === null) fail('UPSTREAM', `${url} did not answer JSON`)
    return data
  }

  function platforms() {
    return [{
      id: 'youtube',
      name: 'YouTube',
      hosts: ['youtube.com', 'youtu.be', 'music.youtube.com'],
      tools: ['youtube-to-mp3', 'youtube-to-mp4', 'youtube-shorts', 'download-mp3-youtube-playlist', 'multi-youtube-downloader', 'youtube-cut-video']
    }]
  }

  function formats() {
    return {
      audio: [
        { format: 'mp3', bitrates: ['320kbps', '192kbps', '128kbps', '64kbps'] },
        { format: 'wav', bitrates: ['128kbps'] },
        { format: 'm4a', bitrates: ['128kbps'] },
        { format: 'ogg', bitrates: ['128kbps'] },
        { format: 'opus', bitrates: ['128kbps'] },
        { format: 'flac', bitrates: ['128kbps'] }
      ],
      video: ['mp4', 'webm', 'mkv'].map((format) => ({
        format,
        qualities: ['2160p', '1440p', '1080p', '720p', '480p', '360p', '144p']
      }))
    }
  }

  function detectPlatform(input) {
    let url
    try { url = new URL(String(input)) } catch { return null }
    const host = url.hostname.replace(/^www\./, '').replace(/^m\./, '')
    if (['youtube.com', 'youtu.be', 'music.youtube.com'].includes(host)) return 'youtube'
    return null
  }

  function videoId(input) {
    let url
    try { url = new URL(String(input)) } catch { return null }
    const host = url.hostname.replace(/^www\./, '').replace(/^m\./, '')
    if (host === 'youtu.be') return url.pathname.slice(1) || null
    if (host.endsWith('youtube.com')) {
      if (url.searchParams.get('v')) return url.searchParams.get('v')
      const match = url.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]+)/)
      if (match) return match[1]
    }
    return null
  }

  async function allowedFeatures() {
    const data = await request(`${META}/allowed-features`)
    return {
      allowedFeatures: Array.isArray(data.allowed_features) ? data.allowed_features : [],
      country: data.country || null
    }
  }

  async function vpnStatus() {
    const data = await request(`${SITE}/vpn-status`)
    return { blocked: Number(data.blocked) === 1, country: data.country || null }
  }

  async function pricing() {
    const data = await request(`${SUPPORTER}/api/pricing`)
    const plans = Object.entries(data.plans || {}).map(([id, plan]) => ({
      id,
      price: plan.price ?? null
    }))
    return { country: data.country || null, tier: data.tier ?? null, plans }
  }

  async function search(query, options = {}) {
    if (!query || !String(query).trim()) fail('VALIDATION_ERROR', 'query must be a non-empty string')
    const params = new URLSearchParams({ q: String(query) })
    if (options.limit) params.set('limit', String(options.limit))
    if (options.pageToken) params.set('page', String(options.pageToken))
    const data = await request(`${META}/search?${params}`)
    const items = (data.items || []).map((item) => ({
      type: item.type || null,
      url: item.id || null,
      title: item.title || null,
      thumbnailUrl: item.thumbnailUrl || null,
      uploaderName: item.uploaderName || null,
      duration: item.duration ?? null,
      viewCount: item.viewCount ?? null,
      uploadDate: item.uploadDate || null
    }))
    return {
      total: items.length,
      items,
      videos: items.filter((item) => item.type === 'stream'),
      channels: items.filter((item) => item.type === 'channel'),
      nextPageToken: data.nextPageToken || null,
      hasNextPage: data.hasNextPage === true
    }
  }

  async function playlist(input) {
    let id = String(input || '').trim()
    try { id = new URL(id).searchParams.get('list') || id } catch { id = id }
    if (!id) fail('VALIDATION_ERROR', 'playlist id or URL is required')
    const data = await request(`${META}/playlist?id=${encodeURIComponent(id)}`)
    const items = (data.items || []).map((item) => ({
      id: item.id || null,
      title: item.title || null,
      channel: item.channel || null,
      thumbnail: item.thumbnail || null,
      url: item.id ? `https://www.youtube.com/watch?v=${item.id}` : null
    }))
    return {
      id,
      title: data.playlist?.title || null,
      thumbnail: data.playlist?.thumbnail || items[0]?.thumbnail || null,
      items
    }
  }

  async function videoInfo(input) {
    const id = videoId(input)
    if (!id) fail('NOT_FOUND', 'not a YouTube video URL')
    const data = await request(`https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}&format=json`)
    return {
      id,
      title: data.title || null,
      authorName: data.author_name || null,
      authorUrl: data.author_url || null,
      thumbnailUrl: data.thumbnail_url || null
    }
  }

  async function appPolicy(input) {
    const data = await request(`${HUB}/api/app-policy?url=${encodeURIComponent(String(input))}`)
    return {
      appRequired: data.appRequired === true,
      code: data.code || null,
      appName: data.appName || null,
      message: data.message || null
    }
  }

  async function checkBlocked(input) {
    const data = await request(`${DMCA}/api/check?url=${encodeURIComponent(String(input))}`)
    return { blocked: data.blocked === true, message: data.message || null, videoId: data.video_id || null }
  }

  async function resolve(input, options = {}) {
    if (detectPlatform(input) !== 'youtube') fail('UNSUPPORTED', 'real-y2mate only supports YouTube URLs')
    const policy = await appPolicy(input)
    if (policy.appRequired) fail('NOT_LIVE', `download is gated by app policy (${policy.code || 'APP_REQUIRED'}) from this egress; the site requires its companion app instead of the web converter`)
    const type = options.type === 'video' ? 'video' : 'audio'
    const format = options.format || (type === 'video' ? 'mp4' : 'mp3')
    const body = {
      url: String(input),
      os: options.os || 'windows',
      output: { type, format, ...(options.quality ? { quality: options.quality } : {}) },
      ...(type === 'audio' ? { audio: { bitrate: options.bitrate || '128k' } } : {})
    }
    const job = await request(`${HUB}/api/download`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      timeoutMs: options.timeoutMs || 120000
    })
    if (job.downloadUrl || job.download_url) {
      return {
        downloadUrl: job.downloadUrl || job.download_url,
        filename: job.filename || null,
        title: job.title || null,
        duration: job.duration ?? null,
        status: job.status || 'completed'
      }
    }
    if (!job.statusUrl) fail('NOT_LIVE', 'hub accepted no downloadable result for a guest request; no downloadUrl or statusUrl was returned')
    const deadline = Date.now() + (options.pollTimeoutMs || 300000)
    while (Date.now() < deadline) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, options.pollIntervalMs || 1000))
      const status = await request(job.statusUrl, { timeoutMs: 30000 })
      if (status.downloadUrl || status.download_url) {
        return {
          downloadUrl: status.downloadUrl || status.download_url,
          filename: status.filename || null,
          title: status.title || job.title || null,
          duration: status.duration ?? job.duration ?? null,
          status: status.status || 'completed',
          qualityChanged: status.qualityChanged === true,
          selectedQuality: status.selectedQuality || null,
          requestedQuality: status.requestedQuality || null
        }
      }
      if (status.status && ['failed', 'error'].includes(String(status.status).toLowerCase())) {
        fail('UPSTREAM', status.message || status.error?.message || 'conversion job failed')
      }
    }
    fail('UPSTREAM', 'conversion job did not finish before the polling deadline')
  }

  app.get('/dl/y2mate', async (req, res) => {
    try {
      const { url, type = 'audio', format, quality, bitrate, os } = req.query

      if (!url) {
        return res.status(400).json({ status: false, message: 'Falta ?url=' })
      }

      const started = Date.now()

      const result = await resolve(url, {
        type: String(type).toLowerCase() === 'video' ? 'video' : 'audio',
        format,
        quality,
        bitrate,
        os,
        pollTimeoutMs: 60000,
        pollIntervalMs: 1000
      })

      return res.json({
        status: true,
        data: result,
        time_ms: Date.now() - started
      })

    } catch (err) {
      const status = err.code === 'UNSUPPORTED' ? 400 : err.code === 'VALIDATION_ERROR' ? 400 : err.code === 'NOT_FOUND' ? 404 : 500
      return res.status(status).json({
        status: false,
        code: err.code || 'ERROR',
        message: err.message
      })
    }
  })

  app.get('/dl/y2mate/search', async (req, res) => {
    try {
      const { q, limit, page } = req.query

      if (!q) {
        return res.status(400).json({ status: false, message: 'Falta ?q=' })
      }

      const data = await search(q, { limit, pageToken: page })

      return res.json({
        status: true,
        query: q,
        ...data
      })

    } catch (err) {
      return res.status(500).json({
        status: false,
        code: err.code || 'ERROR',
        message: err.message
      })
    }
  })

  app.get('/dl/y2mate/playlist', async (req, res) => {
    try {
      const { url, list } = req.query

      const data = await playlist(url || list)

      return res.json({
        status: true,
        ...data
      })

    } catch (err) {
      return res.status(500).json({
        status: false,
        code: err.code || 'ERROR',
        message: err.message
      })
    }
  })

  app.get('/dl/y2mate/info', async (req, res) => {
    try {
      const { url } = req.query

      if (!url) {
        return res.status(400).json({ status: false, message: 'Falta ?url=' })
      }

      const data = await videoInfo(url)

      return res.json({
        status: true,
        data
      })

    } catch (err) {
      return res.status(500).json({
        status: false,
        code: err.code || 'ERROR',
        message: err.message
      })
    }
  })

  app.get('/dl/y2mate/platforms', (req, res) => {
    return res.json({
      status: true,
      platforms: platforms()
    })
  })

  app.get('/dl/y2mate/formats', (req, res) => {
    return res.json({
      status: true,
      formats: formats()
    })
  })

  app.get('/dl/y2mate/pricing', async (req, res) => {
    try {
      const data = await pricing()
      return res.json({ status: true, ...data })
    } catch (err) {
      return res.status(500).json({ status: false, message: err.message })
    }
  })

  app.get('/dl/y2mate/vpn-status', async (req, res) => {
    try {
      const data = await vpnStatus()
      return res.json({ status: true, ...data })
    } catch (err) {
      return res.status(500).json({ status: false, message: err.message })
    }
  })

  app.get('/dl/y2mate/allowed-features', async (req, res) => {
    try {
      const data = await allowedFeatures()
      return res.json({ status: true, ...data })
    } catch (err) {
      return res.status(500).json({ status: false, message: err.message })
    }
  })

  app.get('/dl/y2mate/check-blocked', async (req, res) => {
    try {
      const { url } = req.query

      if (!url) {
        return res.status(400).json({ status: false, message: 'Falta ?url=' })
      }

      const data = await checkBlocked(url)
      return res.json({ status: true, ...data })
    } catch (err) {
      return res.status(500).json({ status: false, message: err.message })
    }
  })

}