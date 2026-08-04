// Reports page signals to the service worker.
//
// This script never reads input values and never listens for keystrokes.
// Keystroke logging is permanently out of scope, not merely unimplemented.

const SENSITIVE_SELECTOR = [
  'input[type="password"]',
  '[data-sensitive]',
  '[contenteditable="true"]',
  'input[autocomplete*="cc-"]',
  'input[name*="card"]',
  'input[name*="cvv"]',
].join(',')

let mutationScore = 0

new MutationObserver((records) => {
  mutationScore = Math.min(500, mutationScore + records.length)
}).observe(document.documentElement, {
  childList: true,
  subtree: true,
  characterData: true,
})

// Decay, so a page that changed a while ago stops looking freshly changed.
setInterval(() => { mutationScore = Math.max(0, mutationScore - 5) }, 5_000)

let lastInteractionAt = Date.now()
for (const type of ['scroll', 'click', 'pointerdown']) {
  addEventListener(type, () => { lastInteractionAt = Date.now() }, { passive: true })
}

function sensitiveRects() {
  return [...document.querySelectorAll(SENSITIVE_SELECTOR)]
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.width > 0 && r.height > 0)
    .map((r) => ({ x: r.x, y: r.y, width: r.width, height: r.height }))
}

function snapshot() {
  return {
    url: location.href,
    origin: location.origin,
    path: location.pathname,
    title: document.title,
    heading: document.querySelector('h1')?.innerText?.slice(0, 200) ?? '',
    mutationScore,
    lastInteractionAt,
    devicePixelRatio: devicePixelRatio || 1,
    sensitiveRects: sensitiveRects(),
  }
}

chrome.runtime.onMessage.addListener((message, _sender, respond) => {
  if (message?.type !== 'observer:snapshot') return false
  respond(snapshot())
  if (message.resetMutationScore) mutationScore = 0
  return true
})
