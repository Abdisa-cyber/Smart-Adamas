import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  validateSupabaseConfig,
  formatSupabaseError,
  isSupabaseProviderEnabled,
} from '../supabaseAuth'

const TEST_URL = 'https://wnqzcvpbxegwncosxwbf.supabase.co'
const TEST_KEY = 'sb_publishable_testKeyValue1234567890'

describe('supabaseAuth configuration validation and error formatting', () => {
  it('rejects empty, placeholder, malformed, and secret keys', () => {
    expect(validateSupabaseConfig('', '')).toBe(false)
    expect(validateSupabaseConfig('https://your-project.supabase.co', 'your-anon-key')).toBe(false)
    expect(validateSupabaseConfig(TEST_URL, 'YOUR_PUBLISHABLE_KEY')).toBe(false)
    expect(validateSupabaseConfig(TEST_URL, 'your_custom_placeholder_key_value_here')).toBe(false)
    expect(validateSupabaseConfig(TEST_URL, 'sb_secret_1234567890abcdef123456')).toBe(false)
    expect(validateSupabaseConfig('not-a-url', TEST_KEY)).toBe(false)
  })

  it('accepts valid Supabase project URL with Publishable or legacy anon JWT key', () => {
    expect(validateSupabaseConfig(TEST_URL, TEST_KEY)).toBe(true)

    expect(
      validateSupabaseConfig(
        TEST_URL,
        'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiJ9.signature123'
      )
    ).toBe(true)
  })

  it('formats unsupported provider and invalid API key errors with actionable guidance', () => {
    const providerErr = formatSupabaseError(new Error('Unsupported provider: provider is not enabled'))
    expect(providerErr.message).toContain('Authentication → Sign In / Providers')

    const apiKeyErr = formatSupabaseError(new Error('Invalid API key'))
    expect(apiKeyErr.message).toContain('VITE_SUPABASE_ANON_KEY')
  })

  it('distinguishes project-wide over_email_send_rate_limit from short OTP cooldown', () => {
    const quotaErr = formatSupabaseError({
      code: 'over_email_send_rate_limit',
      message: 'email rate limit exceeded',
      status: 429,
    })
    expect(quotaErr.message).toContain('Project email quota exceeded')
    expect(quotaErr.message).toContain('2 emails per hour')
    expect(quotaErr.message).toContain('Custom SMTP')

    const cooldownErr = formatSupabaseError({
      code: 'over_email_send_rate_limit',
      message: 'For security purposes, you can only request this after 45 seconds.',
      status: 429,
    })
    expect(cooldownErr.message).toContain('OTP cooldown active')
    expect(cooldownErr.message).toContain('45 seconds')

    const securityCooldownErr = formatSupabaseError(
      new Error('For security purposes, you can only request this after 32 seconds.')
    )
    expect(securityCooldownErr.message).toContain('OTP cooldown active')
    expect(securityCooldownErr.message).toContain('32 seconds')
  })
})

describe('supabaseAuth provider availability checks', () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('checks Google, Facebook, Apple, Email, and Anonymous flags from /auth/v1/settings', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        external: {
          email: true,
          google: false,
          facebook: false,
          apple: false,
          anonymous_users: false,
        },
      }),
    } as Response)

    expect(await isSupabaseProviderEnabled('email', TEST_URL, TEST_KEY, mockFetch)).toBe(true)
    expect(await isSupabaseProviderEnabled('google', TEST_URL, TEST_KEY, mockFetch)).toBe(false)
    expect(await isSupabaseProviderEnabled('facebook', TEST_URL, TEST_KEY, mockFetch)).toBe(false)
    expect(await isSupabaseProviderEnabled('apple', TEST_URL, TEST_KEY, mockFetch)).toBe(false)
    expect(await isSupabaseProviderEnabled('anonymous_users', TEST_URL, TEST_KEY, mockFetch)).toBe(false)
    expect(mockFetch).toHaveBeenCalledWith(
      `${TEST_URL}/auth/v1/settings`,
      expect.objectContaining({ method: 'GET', headers: { apikey: TEST_KEY } })
    )
  })

  it('blocks disabled OAuth providers and guest login before redirect while keeping Email OTP functional', async () => {
    vi.resetModules()
    vi.stubEnv('VITE_SUPABASE_URL', TEST_URL)
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', TEST_KEY)

    const signInWithOAuthMock = vi.fn().mockResolvedValue({ data: { provider: 'google', url: 'https://example.com' }, error: null })
    const signInWithOtpMock = vi.fn().mockResolvedValue({ data: { user: null, session: null }, error: null })
    const signInAnonymouslyMock = vi.fn().mockResolvedValue({ data: { user: null, session: null }, error: null })

    vi.doMock('@supabase/supabase-js', () => ({
      createClient: vi.fn(() => ({
        auth: {
          signInWithOAuth: signInWithOAuthMock,
          signInWithOtp: signInWithOtpMock,
          signInAnonymously: signInAnonymouslyMock,
        },
      })),
    }))

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        external: {
          email: true,
          google: false,
          facebook: false,
          apple: false,
          anonymous_users: false,
        },
      }),
    } as Response) as unknown as typeof fetch

    const { supabaseAuthService } = await import('../supabaseAuth')

    await expect(supabaseAuthService.signInWithOAuth('google')).rejects.toThrow(
      'Google sign-in is currently disabled in Supabase'
    )
    await expect(supabaseAuthService.signInWithOAuth('facebook')).rejects.toThrow(
      'Facebook sign-in is currently disabled in Supabase'
    )
    await expect(supabaseAuthService.signInWithOAuth('apple')).rejects.toThrow(
      'Apple sign-in is currently disabled in Supabase'
    )
    expect(signInWithOAuthMock).not.toHaveBeenCalled()

    await expect(supabaseAuthService.signInAnonymously()).rejects.toThrow(
      'Guest sign-in is disabled in Supabase'
    )
    expect(signInAnonymouslyMock).not.toHaveBeenCalled()

    await supabaseAuthService.sendEmailOtp('learner@example.com')
    expect(signInWithOtpMock).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'learner@example.com',
        options: expect.objectContaining({ shouldCreateUser: true }),
      })
    )
  })

  it('allows OAuth when provider is enabled in Supabase settings', async () => {
    vi.resetModules()
    vi.stubEnv('VITE_SUPABASE_URL', TEST_URL)
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', TEST_KEY)

    const signInWithOAuthMock = vi.fn().mockResolvedValue({ data: { provider: 'google', url: 'https://accounts.google.com' }, error: null })

    vi.doMock('@supabase/supabase-js', () => ({
      createClient: vi.fn(() => ({
        auth: {
          signInWithOAuth: signInWithOAuthMock,
        },
      })),
    }))

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        external: {
          google: true,
        },
      }),
    } as Response) as unknown as typeof fetch

    const { supabaseAuthService } = await import('../supabaseAuth')
    await supabaseAuthService.signInWithOAuth('google')

    expect(signInWithOAuthMock).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'google',
      })
    )
  })
})
