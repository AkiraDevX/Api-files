// src/scraper/youtube.js
import { Impit } from 'impit'
import { execFile } from 'node:child_process'
import { writeFile, unlink, readFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'

const API_KEY = 'AIzaSyA8eiZmM1FaDVjRy-df2KTyQ_vz_yYM39w';
const SEARCH_URL = `https://youtubei.googleapis.com/youtubei/v1/search?key=${API_KEY}`;
const PLAYER_URL = `https://youtubei.googleapis.com/youtubei/v1/player?key=${API_KEY}`;
const UA = 'com.google.android.youtube/20.10.41(Linux; U; Android 16; en_US; sdk_gphone16k_x86_64 Build/BE4B.251210.005) gzip';

function buildContext() {
  return {
    client: {
      clientName: 'ANDROID',
      clientVersion: '20.10.41',
      androidSdkVersion: 36,
      osName: 'Android',
      osVersion: '16',
      platform: 'MOBILE',
      hl: 'en',
      gl: 'US',
      utcOffsetMinutes: 0,
    },
  };
}

function getHeaders() {
  return {
    'Content-Type': 'application/json',
    'User-Agent': UA,
    'Accept-Language': 'en-US',
    'X-Goog-Api-Format-Version': '2',
  };
}

function extractVideo(renderer) {
  const v = renderer;
  const title = (v.title?.runs || []).map(r => r.text).join('') || v.title?.simpleText || '';
  const channel = v.longBylineText?.runs?.[0]?.text
    || v.shortBylineText?.runs?.[0]?.text
    || v.ownerText?.runs?.[0]?.text
    || '';
  return {
    id: v.videoId,
    title,
    channel,
    length: v.lengthText?.simpleText || '',
    views: v.viewCountText?.simpleText || '',
    url: `https://www.youtube.com/watch?v=${v.videoId}`,
  };
}

function findVideoRenderers(data) {
  const results = [];
  const sl = data.contents?.sectionListRenderer;
  if (!sl) return results;
  for (const section of sl.contents || []) {
    for (const item of section.itemSectionRenderer?.contents || []) {
      if (item.compactVideoRenderer) results.push(item.compactVideoRenderer);
      if (item.videoRenderer) results.push(item.videoRenderer);
    }
  }
  return results;
}

async function search(impit, query) {
  const res = await impit.fetch(SEARCH_URL, {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify({ context: buildContext(), query }),
  });
  const data = await res.json();
  return findVideoRenderers(data).map(extractVideo);
}

async function getStreamingData(impit, videoId) {
  const res = await impit.fetch(PLAYER_URL, {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify({
      context: buildContext(),
      videoId,
      playbackContext: {
        contentPlaybackContext: { html5Preference: 'HTML5_PREF_WANTS' },
      },
    }),
  });
  const data = await res.json();
  return {
    title: data.videoDetails?.title || videoId,
    author: data.videoDetails?.author || '',
    lengthSeconds: data.videoDetails?.lengthSeconds || '',
    streamingData: data.streamingData || {},
  };
}

function pickFormats(streamingData) {
  const formats = streamingData.formats || [];
  const adaptive = streamingData.adaptiveFormats || [];

  const combined = formats.find(f => f.itag === 18);
  if (combined) return { videoUrl: combined.url, audioUrl: null, combined: true };

  const video360 = adaptive
    .filter(f => f.mimeType?.includes('video/mp4') && f.height === 360)
    .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
  const fallbackVideo = adaptive
    .filter(f => f.mimeType?.includes('video/mp4'))
    .sort((a, b) => (a.height || 0) - (b.height || 0))[0];
  const video = video360 || fallbackVideo;

  const audio = adaptive
    .filter(f => f.mimeType?.includes('audio/mp4'))
    .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];

  if (!video) throw new Error('No video format found');
  return { videoUrl: video.url, audioUrl: audio?.url || null, combined: !audio };
}

async function downloadBuffer(impit, url) {
  const res = await impit.fetch(url, { timeout: 300000 });
  if (!res.ok) throw new Error(`Download failed: ${res.status}`);
  const buf = await res.arrayBuffer();
  return Buffer.from(buf);
}

function mergeWithFfmpeg(videoBuf, audioBuf) {
  return new Promise(async (resolve, reject) => {
    const id = randomBytes(6).toString('hex');
    const tmpVid = join(tmpdir(), `yt_${id}_v.mp4`);
    const tmpAud = join(tmpdir(), `yt_${id}_a.mp4`);
    const tmpOut = join(tmpdir(), `yt_${id}.mp4`);
    try {
      await writeFile(tmpVid, videoBuf);
      await writeFile(tmpAud, audioBuf);
      execFile('ffmpeg', [
        '-i', tmpVid,
        '-i', tmpAud,
        '-c:v', 'copy',
        '-c:a', 'aac',
        '-movflags', '+faststart',
        '-y',
        tmpOut,
      ], async (err) => {
        try {
          if (err) return reject(err);
          const merged = await readFile(tmpOut);
          resolve(merged);
        } finally {
          unlink(tmpVid).catch(() => {});
          unlink(tmpAud).catch(() => {});
          unlink(tmpOut).catch(() => {});
        }
      });
    } catch (e) {
      unlink(tmpVid).catch(() => {});
      unlink(tmpAud).catch(() => {});
      reject(e);
    }
  });
}

function safeName(title) {
  return (title || 'video').replace(/[<>:"/\\|?*\x00-\x1f]/g, '').slice(0, 100).trim();
}

async function downloadVideo(impit, videoId, outDir = 'downloads') {
  const info = await getStreamingData(impit, videoId);
  console.log(`  → ${info.title} (${info.lengthSeconds}s)`);

  const { videoUrl, audioUrl, combined } = pickFormats(info.streamingData);

  if (!existsSync(outDir)) await mkdir(outDir, { recursive: true });
  const filename = `${safeName(info.title)}_${videoId}.mp4`;
  const outPath = join(outDir, filename);

  if (combined || !audioUrl) {
    console.log('  → Descargando (formato combinado 360p)...');
    const buf = await downloadBuffer(impit, videoUrl);
    await writeFile(outPath, buf);
  } else {
    console.log('  → Descargando video 360p + audio...');
    const [videoBuf, audioBuf] = await Promise.all([
      downloadBuffer(impit, videoUrl),
      downloadBuffer(impit, audioUrl),
    ]);
    console.log('  → Combinando con ffmpeg...');
    const merged = await mergeWithFfmpeg(videoBuf, audioBuf);
    await writeFile(outPath, merged);
  }

  const stats = await readFile(outPath);
  console.log(`  ✓ Guardado: ${outPath} (${(stats.length / 1024 / 1024).toFixed(1)} MB)`);
  return outPath;
}

const impit = new Impit({ browser: 'chrome' });

export { impit, search, downloadVideo };