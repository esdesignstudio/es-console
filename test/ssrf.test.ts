import { afterEach, describe, expect, it, vi } from 'vitest'
import { assertPublicUrl, isBlockedAddress } from '~~/layers/tools/server/utils/ssrf'

describe('isBlockedAddress', () => {
  it.each([
    '0.0.0.0', '10.0.0.5', '100.64.0.1', '100.127.255.255', '127.0.0.1', '169.254.169.254',
    '172.16.0.1', '172.17.0.1', '172.31.255.255', '192.168.1.1', '224.0.0.1', '240.0.0.1', '255.255.255.255',
    '::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'febf::1',
    '::ffff:192.168.1.1', '::ffff:c0a8:101', '::ffff:127.0.0.1', '0:0:0:0:0:ffff:10.0.0.1',
    '64:ff9b::7f00:1',
    '198.18.0.1', '198.19.255.255', '192.0.0.8', '192.0.0.255',
    '2002:c0a8:0101::1', '2002:7f00:1::', '2002:0a00:0001::5',
    '64:ff9b:1::1', '64:ff9b:1:ffff::8.8.8.8',
  ])('blocks %s', (ip) => { expect(isBlockedAddress(ip)).toBe(true) })

  it.each([
    '8.8.8.8', '220.135.109.247', '172.15.0.1', '172.32.0.1', '100.63.0.1', '100.128.0.1', '223.255.255.255',
    '2606:4700:4700::1111', '::ffff:8.8.8.8', '2001:db8::1',
    '198.17.255.255', '198.20.0.1', '192.0.1.1', '2002:0808:0808::1', '64:ff9b:2::1',
  ])('allows %s', (ip) => { expect(isBlockedAddress(ip)).toBe(false) })

  it('treats unparseable input as blocked', () => {
    expect(isBlockedAddress('not-an-ip')).toBe(true)
  })
})

describe('assertPublicUrl', () => {
  afterEach(() => { vi.unstubAllEnvs() })
  const pub = async () => ['93.184.216.34']

  it('accepts a public http(s) url', async () => {
    const u = await assertPublicUrl('https://example.com/a.png', pub)
    expect(u.hostname).toBe('example.com')
  })
  it('rejects hosts resolving to a private address', async () => {
    await expect(assertPublicUrl('http://internal.test/x', async () => ['172.18.0.3'])).rejects.toThrow('BLOCKED_URL')
  })
  it('rejects if any resolved address is blocked', async () => {
    await expect(assertPublicUrl('http://mixed.test/x', async () => ['8.8.8.8', '10.0.0.1'])).rejects.toThrow('BLOCKED_URL')
  })
  it('rejects empty resolution and lookup failure', async () => {
    await expect(assertPublicUrl('http://a.test/', async () => [])).rejects.toThrow('BLOCKED_URL')
    await expect(assertPublicUrl('http://a.test/', async () => { throw new Error('ENOTFOUND') })).rejects.toThrow('BLOCKED_URL')
  })
  it('rejects non-http(s), credentials and garbage', async () => {
    await expect(assertPublicUrl('ftp://a.com', pub)).rejects.toThrow('BLOCKED_URL')
    await expect(assertPublicUrl('https://user:pw@a.com', pub)).rejects.toThrow('BLOCKED_URL')
    await expect(assertPublicUrl('https://user@a.com', pub)).rejects.toThrow('BLOCKED_URL')
    await expect(assertPublicUrl('nope', pub)).rejects.toThrow('BLOCKED_URL')
  })
  it('checks IP literals directly without lookup', async () => {
    const lookup = vi.fn(pub)
    await expect(assertPublicUrl('http://127.0.0.1/x', lookup)).rejects.toThrow('BLOCKED_URL')
    await expect(assertPublicUrl('http://[::1]/x', lookup)).rejects.toThrow('BLOCKED_URL')
    await expect(assertPublicUrl('http://[::ffff:192.168.1.1]/x', lookup)).rejects.toThrow('BLOCKED_URL')
    await expect(assertPublicUrl('http://2130706433/x', lookup)).rejects.toThrow('BLOCKED_URL')
    await expect(assertPublicUrl('http://8.8.8.8/x', lookup)).resolves.toBeInstanceOf(URL)
    expect(lookup).not.toHaveBeenCalled()
  })
  it('rejects the .invalid TLD before any lookup', async () => {
    const lookup = vi.fn(pub)
    await expect(assertPublicUrl('https://upload.figma-capture.invalid/x.png', lookup)).rejects.toThrow('BLOCKED_URL')
    for (const u of ['http://UPLOAD.Figma-Capture.INVALID/x', 'https://upload.figma-capture.invalid./x', 'http://x.invalid:8080/', 'http://invalid/']) {
      await expect(assertPublicUrl(u, lookup), u).rejects.toThrow('BLOCKED_URL')
    }
    expect(lookup).not.toHaveBeenCalled()
    await expect(assertPublicUrl('https://invalid.example.com/', lookup)).resolves.toBeInstanceOf(URL)
  })
  it('rejects .invalid even with ALLOW_PRIVATE', async () => {
    vi.stubEnv('TOOLS_ALLOW_PRIVATE', '1')
    vi.stubEnv('NODE_ENV', 'development')
    await expect(assertPublicUrl('https://upload.figma-capture.invalid/x.png')).rejects.toThrow('BLOCKED_URL')
  })
  it('TOOLS_ALLOW_PRIVATE skips the check outside production', async () => {
    vi.stubEnv('TOOLS_ALLOW_PRIVATE', '1')
    vi.stubEnv('NODE_ENV', 'development')
    await expect(assertPublicUrl('http://127.0.0.1:3000/x')).resolves.toBeInstanceOf(URL)
    await expect(assertPublicUrl('http://x.test/', async () => ['10.0.0.1'])).resolves.toBeInstanceOf(URL)
  })
  it('TOOLS_ALLOW_PRIVATE is ignored in production', async () => {
    vi.stubEnv('TOOLS_ALLOW_PRIVATE', '1')
    vi.stubEnv('NODE_ENV', 'production')
    await expect(assertPublicUrl('http://127.0.0.1:3000/x')).rejects.toThrow('BLOCKED_URL')
    await expect(assertPublicUrl('http://x.test/', async () => ['10.0.0.1'])).rejects.toThrow('BLOCKED_URL')
  })
  it('still rejects bad schemes with ALLOW_PRIVATE', async () => {
    vi.stubEnv('TOOLS_ALLOW_PRIVATE', '1')
    vi.stubEnv('NODE_ENV', 'development')
    await expect(assertPublicUrl('file:///etc/passwd')).rejects.toThrow('BLOCKED_URL')
  })
})
