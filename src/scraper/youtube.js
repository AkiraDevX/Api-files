// src/scraper/youtube.js
const RAPIDAPI_HOST = 'ytstream-download-youtube-videos.p.rapidapi.com'
const RAPIDAPI_KEY = '6fabfe3ba0msha10853256d5c5f9p1c1247jsnf1625ea46cb6'
const RAPIDAPI_URL = `https://${RAPIDAPI_HOST}/dl`

function extractVideoId(input) {
  if (!input) return null
  if (/^[a-zA-Z0-9_-]{11}$/.test(input.trim())) return input.trim()
  const m = input.match(/(?:v=|youtu\.be\/|shorts\/|embed\/|live\/)([a-zA-Z0-9_-]{11})/)
  return m ? m[1] : null
}

async function fetchVideoInfo(videoId) {
  const res = await fetch(`${RAPIDAPI_URL}?id=${videoId}`, {
    headers: {
      'x-rapidapi-host': RAPIDAPI_HOST,
      'x-rapidapi-key': RAPIDAPI_KEY
    }
  })
  if (!res.ok) throw new Error(`RapidAPI HTTP ${res.status}`)
  const data = await res.json()
  if (data.status !== 'OK') throw new Error(data.error || 'Video no disponible')
  return data
}

function toMB(bytes) {
  return bytes ? (bytes / 1024 / 1024).toFixed(2) : null
}

function pickFormats(info) {
  const mp4 = []
  const mp3 = []

  // ─── MP4 muxed (con audio) — itag 18 (360p) ───────
  for (const f of (info.formats || [])) {
    if (!f.url) continue
    if (!f.mimeType?.includes('video/mp4')) continue  // solo mp4, nada de webm
    const size = f.contentLength ? Number(f.contentLength) : null
    mp4.push({
      quality: f.qualityLabel || f.quality,
      itag: f.itag,
      mimeType: f.mimeType,
      sizeBytes: size,
      sizeMB: toMB(size),
      hasAudio: true,
      needsAudio: false,
      url: f.url
    })
  }

  // ─── MP4 video-only (avc1) — 1080p, 720p, etc ─────
  const videoOnly = (info.adaptiveFormats || [])
    .filter(f => f.url && f.mimeType?.includes('video/mp4') && /avc1/.test(f.mimeType || ''))
    .map(f => {
      const size = f.contentLength ? Number(f.contentLength) : null
      return {
        quality: f.qualityLabel || f.quality,
        itag: f.itag,
        mimeType: f.mimeType,
        sizeBytes: size,
        sizeMB: toMB(size),
        hasAudio: false,
        needsAudio: true,
        url: f.url
      }
    })
    .sort((a, b) => (parseInt(b.quality) || 0) - (parseInt(a.quality) || 0))

  mp4.push(...videoOnly)

  // ─── MP3 (audio mp4a) — nada de opus/webm ─────────
  const audioOnly = (info.adaptiveFormats || [])
    .filter(f => f.url && f.mimeType?.includes('audio/mp4') && /mp4a/.test(f.mimeType || ''))
    .map(f => {
      const size = f.contentLength ? Number(f.contentLength) : null
      return {
        itag: f.itag,
        mimeType: f.mimeType,
        bitrate: f.bitrate || 0,
        quality: f.audioQuality || 'AUDIO_QUALITY_MEDIUM',
        sizeBytes: size,
        sizeMB: toMB(size),
        url: f.url
      }
    })
    .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))

  mp3.push(...audioOnly)

  return { mp4, mp3 }
}

async function getVideoInfo(urlOrId) {
  const videoId = extractVideoId(urlOrId)
  if (!videoId) throw new Error('URL o ID de YouTube inválido')

  const info = await fetchVideoInfo(videoId)
  const { mp4, mp3 } = pickFormats(info)

  return {
    videoId,
    title: info.title || videoId,
    author: info.channelTitle || '',
    durationSeconds: Number(info.lengthSeconds || 0),
    thumbnail: info.thumbnail?.[0]?.url || null,
    viewCount: info.viewCount || null,
    mp4,
    mp3
  }
}

export { getVideoInfo }