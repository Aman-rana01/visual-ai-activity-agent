import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

describe('scaffold', () => {
  it('declares ESM and a test script', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
    expect(pkg.type).toBe('module')
    expect(pkg.scripts.test).toContain('vitest')
  })
})
