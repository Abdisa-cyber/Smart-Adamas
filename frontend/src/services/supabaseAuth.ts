import {
  createClient,
  type SupabaseClient,
  type Session,
  type User,
  type AuthChangeEvent,
  type AuthError,
} from '@supabase/supabase-js'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

const PLACEHOLDER_KEY_PATTERNS = [
  'your-anon-key',
  'your_anon_key',
  'your-publishable-key',
  'your_publishable_key',
  'your-key',
  'your_key',
  'placeholder',
]

/**
 * Validates a Supabase URL and client key pair (Publishable or legacy anon JWT).
 */
export function validateSupabaseConfig(url?: string, key?: string): boolean {
  const trimmedUrl = url?.trim() ?? ''
  const trimmedKey = key?.trim() ?? ''

  if (!trimmedUrl || !trimmedKey) return false

  const lowerUrl = trimmedUrl.toLowerCase()
  const lowerKey = trimmedKey.toLowerCase()

  if (lowerUrl.includes('your-project') || lowerUrl.includes('your_project') || lowerUrl.includes('placeholder')) {
    return false
  }

  if (
    PLACEHOLDER_KEY_PATTERNS.some((pattern) => lowerKey.includes(pattern)) ||
    lowerKey.startsWith('your_') ||
    lowerKey.startsWith('your-') ||
    lowerKey.startsWith('sb_secret_')
  ) {
    return false
  }

  const isPublishableKey = trimmedKey.startsWith('sb_publishable_') && trimmedKey.length >= 24
  const isLegacyAnonJwt = /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(trimmedKey)

  if (!isPublishableKey && !isLegacyAnonJwt) {
    return false
  }

  try {
    const parsed = new URL(trimmedUrl)
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && Boolean(parsed.host)
  } catch {
    return false
  }
}

/**
 * Validates whether Supabase configuration is present, non-placeholder, and well-formed.
 */
export function isSupabaseConfigured(): boolean {
  return validateSupabaseConfig(supabaseUrl, supabaseAnonKey)
}

export type OAuthProvider = 'google' | 'facebook' | 'apple'
export type SupabaseAuthProvider = OAuthProvider | 'email' | 'phone' | 'anonymous_users'

export interface SupabaseAuthSettings {
  external?: Record<string, boolean>
  disable_signup?: boolean
  mailer_autoconfirm?: boolean
}

const PROVIDER_DISPLAY_NAMES: Record<SupabaseAuthProvider, string> = {
  google: 'Google',
  facebook: 'Facebook',
  apple: 'Apple',
  email: 'Email',
  phone: 'Phone',
  anonymous_users: 'Guest (Anonymous)',
}

/**
 * Fetches public auth provider settings from the configured Supabase project.
 */
export async function fetchSupabaseAuthSettings(
  url = supabaseUrl,
  key = supabaseAnonKey,
  fetchImpl: typeof fetch = fetch
): Promise<SupabaseAuthSettings | null> {
  if (!validateSupabaseConfig(url, key)) {
    throw new Error(
      'Supabase Auth is not configured. Please verify VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in your .env file.'
    )
  }

  const baseUrl = url!.trim().replace(/\/+$/, '')
  const apiKey = key!.trim()

  try {
    const response = await fetchImpl(`${baseUrl}/auth/v1/settings`, {
      method: 'GET',
      headers: {
        apikey: apiKey,
      },
    })

    if (response.status === 401 || response.status === 403) {
      throw formatSupabaseError(new Error('Invalid API key'))
    }

    if (!response.ok) {
      return null
    }

    return (await response.json()) as SupabaseAuthSettings
  } catch (error) {
    if (error instanceof Error && error.message.includes('Invalid Supabase API key')) {
      throw error
    }
    return null
  }
}

/**
 * Checks whether a specific auth provider is enabled in the configured Supabase project.
 * Returns null if settings could not be queried.
 */
export async function isSupabaseProviderEnabled(
  provider: SupabaseAuthProvider,
  url = supabaseUrl,
  key = supabaseAnonKey,
  fetchImpl: typeof fetch = fetch
): Promise<boolean | null> {
  const settings = await fetchSupabaseAuthSettings(url, key, fetchImpl)
  const flag = settings?.external?.[provider]
  return typeof flag === 'boolean' ? flag : null
}

function buildDisabledProviderError(provider: SupabaseAuthProvider): Error {
  const label = PROVIDER_DISPLAY_NAMES[provider]
  if (provider === 'anonymous_users') {
    return new Error(
      'Guest sign-in is disabled in Supabase. Please use "Continue with Email" to sign in, or enable Anonymous Sign-Ins in your Supabase Dashboard.'
    )
  }
  return new Error(
    `${label} sign-in is currently disabled in Supabase. Please use "Continue with Email" to sign in, or enable ${label} under Authentication → Sign In / Providers in your Supabase Dashboard.`
  )
}

let supabaseInstance: SupabaseClient | null = null

export function getSupabaseClient(): SupabaseClient {
  if (!isSupabaseConfigured()) {
    throw new Error(
      'Supabase Auth is not configured. Please verify VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in your .env file.'
    )
  }

  if (!supabaseInstance) {
    supabaseInstance = createClient(supabaseUrl!, supabaseAnonKey!, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: typeof window !== 'undefined',
        storage: typeof window !== 'undefined' ? window.localStorage : undefined,
      },
    })
  }

  return supabaseInstance
}

/**
 * Formats Supabase Auth errors into readable messages while preserving exact details.
 */
export function formatSupabaseError(error: AuthError | Error | unknown): Error {
  if (!error) return new Error('An unexpected authentication error occurred.')

  const err = error as AuthError & { code?: string; status?: number }
  const message = err.message || 'Authentication request failed.'
  const lowerMessage = message.toLowerCase()
  const errorCode = (err.code || '').toLowerCase()
  const statusCode = err.status

  // Surface helpful context for common Supabase Auth scenarios without hiding real details
  if (lowerMessage.includes('error sending sms') || lowerMessage.includes('sms_send_failed')) {
    return new Error(
      `SMS delivery failed: ${message}. (Please ensure an SMS provider is enabled in your Supabase project dashboard, or use Email OTP.)`
    )
  }

  if (lowerMessage.includes('token has expired') || lowerMessage.includes('otp_expired')) {
    return new Error('The verification code has expired. Please request a new code.')
  }

  if (lowerMessage.includes('invalid token') || lowerMessage.includes('token is invalid')) {
    return new Error('Invalid verification code. Please check the 6-digit code and try again.')
  }

  if (
    lowerMessage.includes('only request this after') ||
    lowerMessage.includes('for security purposes')
  ) {
    return new Error(`OTP cooldown active: ${message}`)
  }

  if (
    errorCode === 'over_email_send_rate_limit' ||
    lowerMessage.includes('email rate limit exceeded')
  ) {
    return new Error(
      `Project email quota exceeded (${message}). Supabase's built-in email service is limited to 2 emails per hour across the project. Please wait for the hourly quota to reset or configure Custom SMTP in your Supabase Dashboard.`
    )
  }

  if (
    errorCode === 'over_request_rate_limit' ||
    errorCode === 'too_many_requests' ||
    statusCode === 429 ||
    lowerMessage.includes('rate limit') ||
    lowerMessage.includes('too_many_requests')
  ) {
    return new Error(`Rate limit reached (${message}). Please wait before trying again.`)
  }

  if (message.toLowerCase().includes('signups not allowed')) {
    return new Error('Signups are currently disabled in the Supabase Auth settings.')
  }

  if (
    message.toLowerCase().includes('provider is not enabled') ||
    message.toLowerCase().includes('unsupported provider')
  ) {
    return new Error(
      `Supabase Auth provider is disabled (${message}). Please verify in your Supabase Dashboard under Authentication → Sign In / Providers that Email (and Anonymous / Google if used) is enabled and saved for the project configured in VITE_SUPABASE_URL.`
    )
  }

  if (
    message.toLowerCase().includes('invalid api key') ||
    message.toLowerCase().includes('no api key found')
  ) {
    return new Error(
      `Invalid Supabase API key (${message}). Please verify VITE_SUPABASE_ANON_KEY in frontend/.env matches your project's Publishable or anon public key, then restart Vite.`
    )
  }

  return new Error(message)
}

/**
 * Maps a Supabase user object into the Smart Adama App.UserProfile structure.
 */
export function mapSupabaseUserToProfile(user: User): App.UserProfile {
  const metadata = user.user_metadata || {}
  const appMetadata = user.app_metadata || {}
  const isAnonymous = Boolean(user.is_anonymous || appMetadata.provider === 'anonymous')

  const displayName =
    metadata.full_name ||
    metadata.name ||
    user.phone ||
    (user.email ? user.email.split('@')[0] : (isAnonymous ? 'Guest Learner' : 'Learner'))

  return {
    id: user.id,
    name: displayName,
    email: user.email || '',
    role: isAnonymous ? 'learner' : ((appMetadata.role as 'learner' | 'admin') || 'learner'),
    is_anonymous: isAnonymous,
    avatar_url: metadata.avatar_url || null,
    locale: metadata.locale || 'en',
    notify_badges: metadata.notify_badges ?? true,
    created_at: user.created_at || new Date().toISOString(),
    progress_summary: {
      completed_chapters: 0,
      total_chapters: 11,
      completion_pct: 0,
      average_quiz_score: null,
    },
  }
}

/**
 * Centralized Supabase Authentication Service
 */
export const supabaseAuthService = {
  /**
   * Request a 6-digit one-time password via SMS to an E.164 phone number.
   */
  async sendPhoneOtp(phone: string) {
    const supabase = getSupabaseClient()
    const { data, error } = await supabase.auth.signInWithOtp({
      phone,
      options: {
        channel: 'sms',
      },
    })
    if (error) throw formatSupabaseError(error)
    return data
  },

  /**
   * Verify a 6-digit phone OTP code.
   */
  async verifyPhoneOtp(phone: string, token: string) {
    const supabase = getSupabaseClient()
    const { data, error } = await supabase.auth.verifyOtp({
      phone,
      token,
      type: 'sms',
    })
    if (error) throw formatSupabaseError(error)
    return data
  },

  /**
   * Request a passwordless magic sign-in link via Email.
   * Ensures the redirect URL points to /auth/callback instead of /login.
   */
  async sendEmailOtp(email: string, targetRedirect?: string) {
    const supabase = getSupabaseClient()
    const callbackUrl = targetRedirect || (typeof window !== 'undefined'
      ? `${window.location.origin}/auth/callback`
      : undefined)

    const { data, error } = await supabase.auth.signInWithOtp({
      email,
      options: {
        shouldCreateUser: true,
        emailRedirectTo: callbackUrl,
      },
    })
    if (error) throw formatSupabaseError(error)
    return data
  },

  /**
   * Verify an email OTP code.
   */
  async verifyEmailOtp(email: string, token: string) {
    const supabase = getSupabaseClient()
    const { data, error } = await supabase.auth.verifyOtp({
      email,
      token,
      type: 'email',
    })
    if (error) throw formatSupabaseError(error)
    return data
  },

  /**
   * Verify an email token_hash from a magic link / confirmation email.
   */
  async verifyTokenHash(
    token_hash: string,
    type: 'email' | 'signup' | 'magiclink' | 'recovery' | 'invite' = 'email'
  ) {
    const supabase = getSupabaseClient()
    const { data, error } = await supabase.auth.verifyOtp({
      token_hash,
      type,
    })
    if (error) throw formatSupabaseError(error)
    return data
  },

  /**
   * Initiate third-party OAuth redirect via Supabase after verifying the provider is enabled.
   */
  async signInWithOAuth(provider: OAuthProvider) {
    const supabase = getSupabaseClient()
    const isEnabled = await isSupabaseProviderEnabled(provider)
    if (isEnabled === false) {
      throw buildDisabledProviderError(provider)
    }

    const { data, error } = await supabase.auth.signInWithOAuth({
      provider,
      options: {
        redirectTo: typeof window !== 'undefined' ? `${window.location.origin}/auth/callback` : undefined,
      },
    })
    if (error) throw formatSupabaseError(error)
    return data
  },

  /**
   * Sign in anonymously using Supabase Anonymous Sign-Ins (only when enabled in Supabase).
   */
  async signInAnonymously(options?: { data?: object }) {
    const supabase = getSupabaseClient()
    const isEnabled = await isSupabaseProviderEnabled('anonymous_users')
    if (isEnabled === false) {
      throw buildDisabledProviderError('anonymous_users')
    }

    const { data, error } = await supabase.auth.signInAnonymously(options)
    if (error) throw formatSupabaseError(error)
    return data
  },

  /**
   * Get the current active session.
   */
  async getSession(): Promise<Session | null> {
    if (!isSupabaseConfigured()) return null
    const supabase = getSupabaseClient()
    const { data, error } = await supabase.auth.getSession()
    if (error) throw formatSupabaseError(error)
    return data.session
  },

  /**
   * Get the authenticated user.
   */
  async getUser(): Promise<User | null> {
    if (!isSupabaseConfigured()) return null
    const supabase = getSupabaseClient()
    const { data, error } = await supabase.auth.getUser()
    if (error) throw formatSupabaseError(error)
    return data.user
  },

  /**
   * Manually refresh the user session.
   */
  async refreshSession(): Promise<Session | null> {
    if (!isSupabaseConfigured()) return null
    const supabase = getSupabaseClient()
    const { data, error } = await supabase.auth.refreshSession()
    if (error) throw formatSupabaseError(error)
    return data.session
  },

  /**
   * Exchange PKCE authorization code for an active session.
   */
  async exchangeCodeForSession(code: string) {
    const supabase = getSupabaseClient()
    const { data, error } = await supabase.auth.exchangeCodeForSession(code)
    if (error) throw formatSupabaseError(error)
    return data
  },

  /**
   * Explicitly set Supabase session from access and refresh tokens.
   */
  async setSession(tokens: { access_token: string; refresh_token: string }) {
    const supabase = getSupabaseClient()
    const { data, error } = await supabase.auth.setSession(tokens)
    if (error) throw formatSupabaseError(error)
    return data
  },

  /**
   * Sign out the active user session.
   */
  async signOut() {
    if (!isSupabaseConfigured()) return
    const supabase = getSupabaseClient()
    const { error } = await supabase.auth.signOut()
    if (error) throw formatSupabaseError(error)
  },

  /**
   * Subscribe to auth state changes (SIGNED_IN, SIGNED_OUT, TOKEN_REFRESHED, etc.).
   */
  onAuthStateChange(callback: (event: AuthChangeEvent, session: Session | null) => void) {
    if (!isSupabaseConfigured()) {
      return {
        data: {
          subscription: {
            unsubscribe: () => {},
          },
        },
      }
    }
    const supabase = getSupabaseClient()
    return supabase.auth.onAuthStateChange(callback)
  },
}
