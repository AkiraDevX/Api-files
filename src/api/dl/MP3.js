// src/api/download/ytmp3.js
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { Impit } from 'impit'

const impit = new Impit({ browser: 'chrome', ignoreTlsErrors: true })

const UAv = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'
const CONN = 8
const TMP = '/tmp'

export default function (app) {
  app.get('/e', async (req, res) => {
    const { url } = req.query
    if (!url) return res.status(400).json({ status: false, message: 'Falta ?url=' })

    const id = (String(url).match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([a-zA-Z0-9_-]{11})/) || [])[1]
    if (!id) return res.status(400).json({ status: false, message: 'Link inválido' })

    let raw = null
    let out = null
    let finalPath = null

    try {
      // limpiar tmp
      for (const f of fs.readdirSync(TMP)) {
        if (f.endsWith('.m4a') || f.endsWith('.mp3')) {
          try { fs.unlinkSync(TMP + '/' + f) } catch {}
        }
      }

      // visitorData
      const vd = await impit.fetch('https://www.youtube.com/sw.js_data')
        .then(r => r.text())
        .then(t => JSON.parse(t.slice(5))[0][2][0][0][13])
        .catch(() => undefined)

      // player
      const playerRes = await impit.fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': UAv
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: 'VISIONOS',
              clientVersion: '1.02',
              deviceMake: ' Apple',
              deviceModel: 'RealityDevice17,1',
              osName: 'visionOS',
              osVersion: '26.5.23O471',
              visitorData: vd,
              hl: 'en',
              gl: 'US'
            }
          },
          videoId: id
        })
      })

      if (!playerRes.ok) {
        return res.status(502).json({ status: false, message: `YouTube player HTTP ${playerRes.status}` })
      }

      const p = await playerRes.json()
      const vdd = p.videoDetails || {}
      const tit = vdd.title || 'audio'
      const art = vdd.author || 'YouTube Music'
      const secs = Number(vdd.lengthSeconds || 0)
      const dur = secs ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}` : ''

      const af = p.streamingData?.adaptiveFormats || []
      const best = af.find(f => f.itag === 140 && f.url) || af.find(f => f.mimeType?.includes('audio') && f.url)
      if (!best) return res.status(404).json({ status: false, message: 'Sin audio disponible' })

      raw = `${TMP}/${id}.m4a`
      out = `${TMP}/${id}.mp3`

      // descarga multi-conexión
      async function dlConn(audioUrl, dest) {
        try {
          const head = await impit.fetch(audioUrl, {
            headers: { 'User-Agent': UAv, Range: 'bytes=0-0' }
          })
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
              const r = await impit.fetch(audioUrl, {
                headers: { 'User-Agent': UAv, Range: `bytes=${s0}-${e0}` }
              })
              if (!r.ok) { ok = false; return }
              const buf = Buffer.from(await r.arrayBuffer())
              if (!buf.length) { ok = false; return }
              await fh.write(buf, 0, buf.length, s0)
            }))
            await fh.close()
            const sz = fs.statSync(dest).size
            if (ok && sz >= total * 0.9) return 200
          }
        } catch {}

        const up = await impit.fetch(audioUrl, { headers: { 'User-Agent': UAv } })
        if (!up.ok) return up.status
        await pipeline(up.body, fs.createWriteStream(dest))
        return 200
      }

      const st = await dlConn(best.url, raw)
      if (st !== 200) return res.status(502).json({ status: false, message: 'Error descarga ' + st })
      if (fs.statSync(raw).size < 1000) return res.status(502).json({ status: false, message: 'Fallo archivo vacío' })

      // ffmpeg → mp3 320k
      let ffOk = true
      await new Promise((resolve) => {
        const f = spawn('ffmpeg', ['-y', '-i', raw, '-vn', '-b:a', '320k', '-threads', '4', out])
        f.stderr.on('data', () => {})
        f.on('close', c => { if (c !== 0) ffOk = false; resolve() })
      })

      let finalMime = 'audio/mpeg'
      let finalName = `${art} - ${tit}.mp3`
      finalPath = out

      if (!ffOk || !fs.existsSync(out) || fs.statSync(out).size < 1000) {
        finalPath = raw
        finalMime = 'audio/mp4'
        finalName = `${art} - ${tit}.m4a`
      }

      const stat = fs.statSync(finalPath)

      // headers para binario
      res.setHeader('Content-Type', finalMime)
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(finalName)}"`)
      res.setHeader('Content-Length', stat.size)
      res.setHeader('Accept-Ranges', 'bytes')
      res.setHeader('X-Title', tit)
      res.setHeader('X-Author', art)
      res.setHeader('X-Duration', dur)

      // stream directo al cliente
      const stream = fs.createReadStream(finalPath)
      stream.pipe(res)

      // limpiar después de terminar
      const cleanup = () => {
        try { if (raw && fs.existsSync(raw)) fs.unlinkSync(raw) } catch {}
        try { if (out && fs.existsSync(out)) fs.unlinkSync(out) } catch {}
      }
      stream.on('close', cleanup)
      stream.on('error', cleanup)
      res.on('close', cleanup)

    } catch (err) {
      try { if (raw && fs.existsSync(raw)) fs.unlinkSync(raw) } catch {}
      try { if (out && fs.existsSync(out)) fs.unlinkSync(out) } catch {}
      if (!res.headersSent) {
        return res.status(500).json({ status: false, message: err.message || 'Error' })
      }
      try { res.end() } catch {}
    }
  })
}