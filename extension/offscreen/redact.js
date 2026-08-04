import { prepareMasks, fitWithin } from './geometry.js'

const MAX_EDGE = 1024
const JPEG_QUALITY = 0.7

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  // Chunked: String.fromCharCode(...bytes) blows the argument limit on a
  // full-resolution screenshot.
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return btoa(binary)
}

async function redact({ dataUrl, sensitiveRects, dpr }) {
  const blob = await (await fetch(dataUrl)).blob()
  const bitmap = await createImageBitmap(blob)
  const masks = prepareMasks(sensitiveRects, { dpr, padding: 2 })

  // Mask at full resolution first, then downscale. Never the other way around:
  // downscaling first would blend sensitive pixels into their neighbours before
  // they were covered.
  const full = new OffscreenCanvas(bitmap.width, bitmap.height)
  const fullCtx = full.getContext('2d')
  fullCtx.drawImage(bitmap, 0, 0)
  fullCtx.fillStyle = '#000'
  for (const m of masks) fullCtx.fillRect(m.x, m.y, m.width, m.height)

  const target = fitWithin({ width: bitmap.width, height: bitmap.height }, MAX_EDGE)
  const out = new OffscreenCanvas(target.width, target.height)
  out.getContext('2d').drawImage(full, 0, 0, target.width, target.height)

  const encoded = await out.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY })

  return {
    base64: toBase64(await encoded.arrayBuffer()),
    width: target.width,
    height: target.height,
    redactedRegions: masks.length,
  }
}

chrome.runtime.onMessage.addListener((message, _sender, respond) => {
  if (message?.type !== 'offscreen:redact') return false
  redact(message.payload)
    .then((result) => respond({ ok: true, result }))
    .catch((err) => respond({ ok: false, error: String(err?.message ?? err) }))
  return true
})
