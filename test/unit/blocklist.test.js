import { describe, it, expect } from 'vitest'
import { isBlocked, DEFAULT_BLOCKLIST } from '../../extension/background/blocklist.js'

describe('isBlocked', () => {
  it('blocks browser-internal pages that cannot be captured anyway', () => {
    expect(isBlocked('chrome://settings', DEFAULT_BLOCKLIST)).toBe(true)
    expect(isBlocked('about:blank', DEFAULT_BLOCKLIST)).toBe(true)
    expect(isBlocked('chrome-extension://abc/popup.html', DEFAULT_BLOCKLIST)).toBe(true)
  })

  it('blocks banking and login pages by default', () => {
    expect(isBlocked('https://www.chase.com/personal', DEFAULT_BLOCKLIST)).toBe(true)
    expect(isBlocked('https://accounts.google.com/signin', DEFAULT_BLOCKLIST)).toBe(true)
    expect(isBlocked('https://app.example.com/login', DEFAULT_BLOCKLIST)).toBe(true)
  })

  it('blocks webmail and checkout by default', () => {
    expect(isBlocked('https://mail.google.com/mail/u/0', DEFAULT_BLOCKLIST)).toBe(true)
    expect(isBlocked('https://shop.example/checkout/step2', DEFAULT_BLOCKLIST)).toBe(true)
  })

  it('allows an ordinary page', () => {
    expect(isBlocked('https://github.com/a/b', DEFAULT_BLOCKLIST)).toBe(false)
  })

  it('supports user-supplied wildcard patterns', () => {
    expect(isBlocked('https://intranet.acme.corp/hr', ['*.acme.corp'])).toBe(true)
    expect(isBlocked('https://acme.corp/hr', ['*.acme.corp'])).toBe(true)
    expect(isBlocked('https://github.com', ['*.acme.corp'])).toBe(false)
  })

  it('matches a bare hostname pattern exactly, not as a substring', () => {
    expect(isBlocked('https://evil-github.com/a', ['github.com'])).toBe(false)
    expect(isBlocked('https://github.com/a', ['github.com'])).toBe(true)
  })

  it('matches subdomains of a bare hostname pattern', () => {
    expect(isBlocked('https://gist.github.com/a', ['github.com'])).toBe(true)
  })

  it('blocks a path substring pattern', () => {
    expect(isBlocked('https://shop.example/cart/checkout', ['/checkout'])).toBe(true)
    expect(isBlocked('https://shop.example/products', ['/checkout'])).toBe(false)
  })

  it('blocks any non-http scheme even with an empty blocklist', () => {
    expect(isBlocked('file:///C:/secrets.txt', [])).toBe(true)
    expect(isBlocked('data:text/html,hi', [])).toBe(true)
  })

  it('fails closed on an unparseable url', () => {
    expect(isBlocked('', DEFAULT_BLOCKLIST)).toBe(true)
    expect(isBlocked(undefined, DEFAULT_BLOCKLIST)).toBe(true)
    expect(isBlocked('not a url', DEFAULT_BLOCKLIST)).toBe(true)
  })

  it('allows everything when the user clears the blocklist, except non-http schemes', () => {
    expect(isBlocked('https://mail.google.com', [])).toBe(false)
  })
})
