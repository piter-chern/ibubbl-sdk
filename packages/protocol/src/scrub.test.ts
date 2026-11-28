import { describe, expect, test } from 'vitest'
import { maskPhone, maskPhoneNumbers, scrubText } from './scrub.js'

describe('phone masking (plan §6A)', () => {
  test.each([
    ['call to +13475550100 failed', 'call to •••• 0100 failed'],
    ['call to +1 (347) 555-0100', 'call to •••• 0100'],
    ['(347) 555-0100', '(•••• 0100'],
    ['347.555.0100', '•••• 0100'],
    ['+44 20 7946 0958', '•••• 0958'],
    ['{"to":"+13475550100"}', '{"to":"•••• 0100"}'],
  ])('%s', (input, want) => {
    expect(maskPhoneNumbers(input)).toBe(want)
  })

  test.each([
    'call_id 3f2a1c4e-1234-5678-9abc-def012345678',
    'at 2026-11-28T21:30:28.486Z',
    'code 31005',
    'retry in 45000 ms',
    'c_0123456789abcdef',
  ])('leaves ids, times and short numbers alone: %s', (input) => {
    expect(maskPhoneNumbers(input)).toBe(input)
  })

  test('maskPhone keeps the last 4 digits', () => {
    expect(maskPhone('+1 (347) 555-0100')).toBe('•••• 0100')
  })

  test('scrubText removes SDK credentials and masks numbers in one pass', () => {
    const line = 'POST failed: Authorization: Dialer t_9f8e7d6c5b4a.s3cr3tS3cr3tS3cr3t to +13475550100'
    const out = scrubText(line)
    expect(out).not.toContain('s3cr3t')
    expect(out).not.toContain('t_9f8e7d6c5b4a')
    expect(out).not.toContain('3475550100')
    expect(out).toContain('•••• 0100')
  })

  test('a bare SDK token is removed', () => {
    expect(scrubText('token=t_abcdef123456.ZYXWVUTSRQ987654')).toBe('token=[redacted]')
  })
})
