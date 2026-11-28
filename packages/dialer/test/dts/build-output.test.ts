// Build-output test (plan §6A): tsup leaves dependencies unbundled, so
// scanning for vendor code would prove nothing. Instead: the built ESM and
// CJS entries of @ibubbl/dialer contain NO static import/require of
// @twilio/voice-sdk — only the one lazy import() inside the adapter loader.

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, test, vi } from 'vitest'

const read = (file: string) => readFileSync(new URL(`../../dist/${file}`, import.meta.url), 'utf8')

describe('@ibubbl/dialer build output', () => {
  test.each(['index.js', 'index.cjs'])('%s: no static import or require of @twilio/voice-sdk, exactly one lazy import()', (file) => {
    const code = read(file)
    expect(code).not.toMatch(/^\s*import\s[^;]*['"]@twilio\/voice-sdk['"]/m)
    expect(code).not.toMatch(/^\s*import\s+['"]@twilio\/voice-sdk['"]/m)
    expect(code).not.toMatch(/^\s*(?:var|let|const)\s+\w+\s*=\s*require\(['"]@twilio\/voice-sdk['"]\)/m)
    const mentions = [...code.matchAll(/@twilio\/voice-sdk/g)]
    const lazy = [...code.matchAll(/import\(\s*['"]@twilio\/voice-sdk['"]\s*\)|Promise\.resolve\(\)\.then\(\(\) => (?:__toESM\()?require\(['"]@twilio\/voice-sdk['"]\)/g)]
    expect(lazy).toHaveLength(1)
    expect(mentions).toHaveLength(1)
    // ... and that one sits inside a function body, not at module top level.
    const at = code.indexOf('@twilio/voice-sdk')
    const line = code.slice(code.lastIndexOf('\n', at) + 1, code.indexOf('\n', at))
    expect(line).toMatch(/=>|function|async/)
  })

  test('the protocol package stays an external dependency (not inlined)', () => {
    for (const file of ['index.js', 'index.cjs']) {
      const code = read(file)
      expect(code).toMatch(/@ibubbl\/dialer-protocol/)
      expect(code).not.toMatch(/function createCallTracker/)
    }
  })

  test('nothing runs at import time: importing the built entries reads no clock and sets no timer', async () => {
    const timeout = vi.spyOn(globalThis, 'setTimeout')
    const interval = vi.spyOn(globalThis, 'setInterval')
    const now = vi.spyOn(Date, 'now')
    try {
      const esm = (await import(new URL('../../dist/index.js', import.meta.url).href)) as Record<string, unknown>
      const cjs = createRequire(import.meta.url)('../../dist/index.cjs') as Record<string, unknown>
      expect(typeof esm['Dialer']).toBe('function')
      expect(typeof cjs['Dialer']).toBe('function')
      expect(timeout).not.toHaveBeenCalled()
      expect(interval).not.toHaveBeenCalled()
      expect(now).not.toHaveBeenCalled()
    } finally {
      timeout.mockRestore()
      interval.mockRestore()
      now.mockRestore()
    }
  })
})
