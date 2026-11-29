import axios from 'axios'
import { supabase } from './supabaseClient'
import { perfMonitor } from './utils/perfMonitor'

// ─── Base URL Normalization ──────────────────────────────────────────
const rawBaseUrl = import.meta.env.VITE_API_URL || import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000'
const normalizedBaseUrl = rawBaseUrl.replace(/\/api\/?$/, '').replace(/\/+$/, '')

// ─── Error Classification ───────────────────────────────────────────
export const ErrorType = {
  AUTH_ERROR: 'AUTH_ERROR',           // 401 — token invalid/expired
  FORBIDDEN: 'FORBIDDEN',            // 403 — not authorized
  NETWORK_ERROR: 'NETWORK_ERROR',    // No response at all (offline, DNS, cold start)
  TIMEOUT_ERROR: 'TIMEOUT_ERROR',    // Request timed out
  SERVER_ERROR: 'SERVER_ERROR',      // 5xx
  VALIDATION_ERROR: 'VALIDATION_ERROR', // 400
  NOT_FOUND: 'NOT_FOUND',           // 404
  RATE_LIMITED: 'RATE_LIMITED',      // 429
  DATABASE_UNAVAILABLE: 'DATABASE_UNAVAILABLE', // 503 with DB error
  UNKNOWN: 'UNKNOWN',
}

/**
 * Classify an Axios error into a deterministic error type.
 * This drives whether auth should be invalidated, retries attempted, etc.
 */
export const classifyError = (error) => {
  if (!error) return ErrorType.UNKNOWN

  // Timeout
  if (error.code === 'ECONNABORTED' || error.code === 'ERR_CANCELED') {
    return ErrorType.TIMEOUT_ERROR
  }

  // No response = network error (offline, DNS failure, cold start unreachable)
  if (!error.response) {
    return ErrorType.NETWORK_ERROR
  }

  const status = error.response.status

  if (status === 401) return ErrorType.AUTH_ERROR
  if (status === 403) return ErrorType.FORBIDDEN
  if (status === 404) return ErrorType.NOT_FOUND
  if (status === 429) return ErrorType.RATE_LIMITED
  if (status === 400) return ErrorType.VALIDATION_ERROR

  if (status === 503) {
    // Check if it's a database-specific 503
    const data = error.response.data
    if (data?.error === 'Database disconnected' || data?.detail?.includes('Database')) {
      return ErrorType.DATABASE_UNAVAILABLE
    }
    return ErrorType.SERVER_ERROR
  }

  if (status >= 500) return ErrorType.SERVER_ERROR

  return ErrorType.UNKNOWN
}

/**
 * Returns true if the error type represents a transient failure
 * where the existing session should be preserved (NOT invalidated).
 */
export const isTransientError = (errorType) => {
  return [
    ErrorType.NETWORK_ERROR,
    ErrorType.TIMEOUT_ERROR,
    ErrorType.SERVER_ERROR,
    ErrorType.DATABASE_UNAVAILABLE,
    ErrorType.RATE_LIMITED,
  ].includes(errorType)
}

/**
 * Returns true if a GET request with this error type should be retried.
 */
const isRetryableGet = (errorType) => {
  return [
    ErrorType.NETWORK_ERROR,
    ErrorType.TIMEOUT_ERROR,
    ErrorType.SERVER_ERROR,
    ErrorType.DATABASE_UNAVAILABLE,
  ].includes(errorType)
}

// ─── Cached Supabase token to avoid calling getSession() on every request ────
let _cachedSupabaseToken = null
let _tokenCacheTime = 0
const TOKEN_CACHE_MS = 30_000 // Cache for 30 seconds
let _authRevision = 0
let _authRecovery = null
let _authRecoverySource = null
let _lastAuthRecovery = null
const authRecoveredListeners = new Set()
const authInvalidatedListeners = new Set()

const getSupabaseToken = async () => {
  const now = Date.now()
  if (_cachedSupabaseToken && (now - _tokenCacheTime) < TOKEN_CACHE_MS) {
    return _cachedSupabaseToken
  }
  try {
    const { data: { session } } = await supabase.auth.getSession()
    _cachedSupabaseToken = session?.access_token || null
    _tokenCacheTime = now
    return _cachedSupabaseToken
  } catch (error) {
    console.warn('[API] Supabase session lookup failed; preserving the cached session:', error?.message)
    return _cachedSupabaseToken // Return stale cache on error
  }
}

// Invalidate token cache (called on auth state changes)
export const invalidateTokenCache = () => {
  _cachedSupabaseToken = null
  _tokenCacheTime = 0
  _authRevision += 1
}

// Listen for Supabase auth changes to invalidate cache
supabase.auth.onAuthStateChange((event) => {
  _cachedSupabaseToken = null
  _tokenCacheTime = 0
  if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'USER_UPDATED') {
    _authRevision += 1
  }
})

export const onAuthRecovered = (listener) => {
  authRecoveredListeners.add(listener)
  return () => authRecoveredListeners.delete(listener)
}

export const onAuthInvalidated = (listener) => {
  authInvalidatedListeners.add(listener)
  return () => authInvalidatedListeners.delete(listener)
}

const notifyListeners = (listeners) => {
  for (const listener of listeners) {
    try {
      listener()
    } catch (error) {
      console.error('[API] Authentication state listener failed:', error)
    }
  }
}

const refreshSupabaseToken = (sourceToken, sourceRevision) => {
  if (
    _lastAuthRecovery?.sourceToken === sourceToken &&
    _lastAuthRecovery.sourceRevision === sourceRevision &&
    _lastAuthRecovery.result?.revision === _authRevision
  ) {
    return Promise.resolve(_lastAuthRecovery.result)
  }
  if (_authRecovery) {
    if (_authRecoverySource?.token === sourceToken &&
        _authRecoverySource?.revision === sourceRevision) {
      return _authRecovery
    }
    return _authRecovery.then(() => refreshSupabaseToken(sourceToken, sourceRevision))
  }
  if (_authRevision !== sourceRevision) return Promise.resolve(null)

  _authRecoverySource = { token: sourceToken, revision: sourceRevision }
  _authRecovery = (async () => {
    try {
      const { data, error } = await supabase.auth.refreshSession()
      if (error) throw error
      const token = data?.session?.access_token
      if (!token || _authRevision !== sourceRevision) return null

      const nativeToken = localStorage.getItem('vibehub_token')
      if (nativeToken && nativeToken === sourceToken) {
        localStorage.removeItem('vibehub_token')
      }

      invalidateTokenCache()
      _cachedSupabaseToken = token
      _tokenCacheTime = Date.now()
      notifyListeners(authRecoveredListeners)
      const result = { token, revision: _authRevision }
      _lastAuthRecovery = { sourceToken, sourceRevision, result }
      return result
    } catch (error) {
      console.warn('[API] Supabase session refresh failed:', error?.message || 'No refreshed session returned')
      return null
    } finally {
      _authRecovery = null
      _authRecoverySource = null
    }
  })()
  return _authRecovery
}

// ─── Axios Instance ─────────────────────────────────────────────────
const api = axios.create({
  baseURL: normalizedBaseUrl || 'http://localhost:5000',
  timeout: 45000,
})

// ─── Request Interceptor ────────────────────────────────────────────
api.interceptors.request.use(
  async (config) => {
    config._startTime = Date.now()
    config._retryCount = config._retryCount || 0
    config._authRevision = _authRevision

    try {
      if (config._recoveryToken) {
        config.headers = config.headers || {}
        config.headers.Authorization = `Bearer ${config._recoveryToken}`
        config._authToken = config._recoveryToken
        config._authType = 'supabase-session-retry'
        if (config._authRevision !== _authRevision) {
          return Promise.reject(new axios.CanceledError('Authentication changed while preparing request'))
        }
        return config
      }

      // 1. Check for native JWT token
      const nativeToken = localStorage.getItem('vibehub_token')
      if (nativeToken) {
        config.headers = config.headers || {}
        config.headers.Authorization = `Bearer ${nativeToken}`
        config._authToken = nativeToken
        config._authType = 'native-jwt'
        if (config._authRevision !== _authRevision) {
          return Promise.reject(new axios.CanceledError('Authentication changed while preparing request'))
        }
        return config
      }

      // 2. Use cached Supabase session token
      const supabaseToken = await getSupabaseToken()
      if (supabaseToken) {
        config.headers = config.headers || {}
        config.headers.Authorization = `Bearer ${supabaseToken}`
        config._authToken = supabaseToken
        config._authType = 'supabase-session'
      } else {
        config._authToken = null
        config._authType = 'anonymous'
      }
    } catch (error) {
      if (error instanceof axios.CanceledError) {
        return Promise.reject(error)
      }
      console.error('[API] Error attaching auth token:', error)
    }

    if (config._authRevision !== _authRevision) {
      return Promise.reject(new axios.CanceledError('Authentication changed while preparing request'))
    }

    return config
  },
  (error) => Promise.reject(error)
)

// ─── Response Interceptor ───────────────────────────────────────────
api.interceptors.response.use(
  (response) => {
    // Automatically capture native token issued by backend
    const nativeToken = response.headers?.['x-vibehub-token'] || response.data?.token
    if (
      nativeToken &&
      typeof nativeToken === 'string' &&
      response.config?._authRevision === _authRevision
    ) {
      localStorage.setItem('vibehub_token', nativeToken)
      _cachedSupabaseToken = null
      _tokenCacheTime = 0
    }

    const duration = Date.now() - (response.config?._startTime || Date.now())
    perfMonitor.recordApi(response.config?.method, response.config?.url, response.status, duration)

    if (import.meta.env.DEV) {
      console.debug(`[API] ${response.config?.method?.toUpperCase()} ${response.config?.url} | ${response.status} | ${duration}ms | ${response.config?._authType}`)
    }
    return response
  },
  async (error) => {
    const originalRequest = error.config
    const duration = Date.now() - (originalRequest?._startTime || Date.now())
    const errorType = classifyError(error)

    if (import.meta.env.DEV && originalRequest) {
      console.warn(`[API ERROR] ${originalRequest.method?.toUpperCase()} ${originalRequest.url} | ${error.response?.status || 'network-error'} | ${duration}ms | ${originalRequest._authType} | type: ${errorType}`)
    }

    // Attach error classification for consumers
    error.errorType = errorType

    // ── Controlled retry for idempotent GET requests on transient failures ──
    // Never retry explicitly aborted/canceled requests
    if (
      error.code !== 'ERR_CANCELED' &&
      originalRequest &&
      originalRequest.method === 'get' &&
      !originalRequest._retry &&
      isRetryableGet(errorType) &&
      (originalRequest._retryCount || 0) < 2
    ) {
      originalRequest._retryCount = (originalRequest._retryCount || 0) + 1
      const jitter = Math.floor(Math.random() * 400)
      const backoffMs = originalRequest._retryCount * 1500 + jitter
      await new Promise((resolve) => setTimeout(resolve, backoffMs))

      if (import.meta.env.DEV) {
        console.debug(`[API RETRY] ${originalRequest.url} attempt ${originalRequest._retryCount}`)
      }

      return api(originalRequest)
    }

    // ── One single-flight 401 recovery; permanent 403s are never retried. ──
    const requestUrl = originalRequest?.url || ''
    const isLoginRequest = /\/api\/auth\/(login|register|google)(?:\/|$)/.test(requestUrl)
    if (
      errorType === ErrorType.AUTH_ERROR &&
      originalRequest &&
      !originalRequest._authRetry &&
      !isLoginRequest &&
      originalRequest._authToken
    ) {
      originalRequest._authRetry = true
      const recovered = await refreshSupabaseToken(
        originalRequest._authToken,
        originalRequest._authRevision
      )
      if (recovered && recovered.revision === _authRevision) {
        originalRequest._recoveryToken = recovered.token
        originalRequest._authRevision = recovered.revision
        return api(originalRequest)
      }

      if (originalRequest._authRevision === _authRevision) {
        const nativeToken = localStorage.getItem('vibehub_token')
        if (nativeToken && nativeToken === originalRequest._authToken) {
          localStorage.removeItem('vibehub_token')
          invalidateTokenCache()
        }
        notifyListeners(authInvalidatedListeners)
      }
    } else if (
      errorType === ErrorType.AUTH_ERROR &&
      originalRequest?._authRetry &&
      originalRequest._recoveryToken &&
      originalRequest._authRevision === _authRevision
    ) {
      notifyListeners(authInvalidatedListeners)
    }

    return Promise.reject(error)
  }
)

export default api
