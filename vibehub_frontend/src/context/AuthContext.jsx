import { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react'
import { supabase } from '../supabaseClient'
import api, {
  classifyError,
  ErrorType,
  isTransientError,
  invalidateTokenCache,
  onAuthInvalidated,
  onAuthRecovered,
} from '../api'
import { cacheHelpers } from './QueryProvider'

const AuthContext = createContext(null)

// ─── Helpers ────────────────────────────────────────────────────────

/**
 * Check if ANY auth material exists in localStorage.
 * Used to decide whether to show loading vs redirect to login.
 */
const hasAnyAuthMaterial = () => {
  if (localStorage.getItem('vibehub_token')) return true
  // Check for Supabase session keys
  return Object.keys(localStorage).some(
    (k) => k.startsWith('sb-') && k.endsWith('-auth-token')
  )
}

const isSameAccount = (candidateUser, supabaseUser) => {
  if (!candidateUser || !supabaseUser) return false
  const candidateId = candidateUser._id || candidateUser.id
  const candidateSupabaseId = candidateUser.supabase_id
  if (candidateId && String(candidateId) === String(supabaseUser.id)) return true
  if (candidateSupabaseId && String(candidateSupabaseId) === String(supabaseUser.id)) return true
  const candidateEmail = candidateUser.email?.toLowerCase()
  const sbEmail = supabaseUser.email?.toLowerCase()
  return Boolean(candidateEmail && sbEmail && candidateEmail === sbEmail)
}

const isVerifiedUser = (candidateUser) => Boolean(candidateUser && !candidateUser._isSupabaseFallback)

// ─── Provider ───────────────────────────────────────────────────────

export const AuthProvider = ({ children }) => {
  const [session, setSession] = useState(null)

  // Hydrate cached verified backend user immediately on mount — never treat Supabase fallback as verified cache
  const [user, setInternalUser] = useState(() => {
    try {
      const cached = localStorage.getItem('vibehub_cached_user')
      if (!cached) return null
      const parsed = JSON.parse(cached)
      if (!parsed || parsed._isSupabaseFallback) {
        localStorage.removeItem('vibehub_cached_user')
        return null
      }
      return parsed
    } catch {
      return null
    }
  })
  const userRef = useRef(user)
  const profileRequestsRef = useRef(new Map())
  const authFlowRef = useRef(null)
  const accountGenerationRef = useRef(0)

  const setUser = useCallback((newUser) => {
    const prevUser = userRef.current
    const resolvedUser = typeof newUser === 'function' ? newUser(prevUser) : newUser

    // Never overwrite a valid verified backend profile with temporary Supabase metadata for the same account
    if (resolvedUser?._isSupabaseFallback && isVerifiedUser(prevUser)) {
      const sameById =
        (prevUser._id || prevUser.id) &&
        (resolvedUser._id || resolvedUser.id) &&
        String(prevUser._id || prevUser.id) === String(resolvedUser._id || resolvedUser.id)
      const sameByEmail =
        prevUser.email &&
        resolvedUser.email &&
        prevUser.email.toLowerCase() === resolvedUser.email.toLowerCase()
      if (sameById || sameByEmail) {
        return
      }
    }

    userRef.current = resolvedUser
    setInternalUser(resolvedUser)

    if (resolvedUser && !resolvedUser._isSupabaseFallback) {
      localStorage.setItem('vibehub_cached_user', JSON.stringify(resolvedUser))
      if (
        prevUser &&
        !prevUser._isSupabaseFallback &&
        prevUser.username &&
        resolvedUser.username &&
        prevUser.username !== resolvedUser.username
      ) {
        cacheHelpers.invalidateProfile(prevUser.username)
        cacheHelpers.invalidateProfilePosts(prevUser.username)
      }
    } else if (!resolvedUser) {
      localStorage.removeItem('vibehub_cached_user')
    }
  }, [])

  // Start as not-loading if we have cached auth material
  const [loading, setLoading] = useState(() => {
    const hasToken = localStorage.getItem('vibehub_token')
    const hasCachedUser = localStorage.getItem('vibehub_cached_user')
    if (hasToken && hasCachedUser) return false

    const hasSupabaseSession = hasAnyAuthMaterial()
    if (hasSupabaseSession && hasCachedUser) return false

    return true
  })

  const [authError, setAuthError] = useState(null)

  // Track backend connectivity for UI awareness
  const [backendStatus, setBackendStatus] = useState(() =>
    hasAnyAuthMaterial() ? 'connecting' : 'online'
  ) // 'online' | 'offline' | 'connecting' | 'auth-error'

  const requestVersionRef = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

// Helper to construct a local user representation from Supabase user metadata
const buildSupabaseUser = (supabaseUser) => {
  if (!supabaseUser) return null
  const meta = supabaseUser.user_metadata || {}
  return {
    _id: supabaseUser.id,
    id: supabaseUser.id,
    username: meta.user_name || meta.username || meta.preferred_username || (supabaseUser.email ? supabaseUser.email.split('@')[0] : 'user'),
    email: supabaseUser.email,
    first_name: meta.full_name?.split(' ')[0] || meta.name?.split(' ')[0] || '',
    last_name: meta.full_name?.split(' ').slice(1).join(' ') || meta.name?.split(' ').slice(1).join(' ') || '',
    profile: {
      profile_picture: meta.avatar_url || meta.picture || null,
    },
    profile_picture: meta.avatar_url || meta.picture || null,
    _isSupabaseFallback: true,
  }
}

  // ─── Profile fetcher (resilient) ──────────────────────────────────
  const fetchProfile = useCallback((userId, supabaseUser) => {
    const requestKey = String(userId)
    const pendingRequest = profileRequestsRef.current.get(requestKey)
    if (pendingRequest) return pendingRequest

    const requestGen = accountGenerationRef.current
    const request = (async () => {
      if (supabaseUser) {
        const current = userRef.current
        const keepVerifiedCache = isVerifiedUser(current) && isSameAccount(current, supabaseUser)
        if (!keepVerifiedCache) {
          const fallback = buildSupabaseUser(supabaseUser)
          const activeId = current && String(current._id || current.id)
          if (activeId !== requestKey) setUser(fallback)
        }
      }

      try {
        if (!userRef.current || userRef.current._isSupabaseFallback) {
          setBackendStatus('connecting')
        }
        const { data } = await api.get('/api/users/me/')
        if (!mountedRef.current || accountGenerationRef.current !== requestGen) return null
        if (supabaseUser && userRef.current && !isSameAccount(userRef.current, supabaseUser)) {
          return null
        }
        if (data) {
          if (data.token) {
            localStorage.setItem('vibehub_token', data.token)
          }
          setUser(data)
          setBackendStatus('online')
          return data
        }
      } catch (err) {
        if (!mountedRef.current || accountGenerationRef.current !== requestGen) return null
        if (supabaseUser && userRef.current && !isSameAccount(userRef.current, supabaseUser)) {
          return null
        }
        const errorType = classifyError(err)

        if (isTransientError(errorType)) {
          console.warn('[AUTH] Backend temporarily unavailable, keeping session:', errorType)
          setBackendStatus('offline')
          if (supabaseUser) {
            const fallback = buildSupabaseUser(supabaseUser)
            if (!userRef.current) setUser(fallback)
            return userRef.current || fallback
          }
          return userRef.current
        }

        if (errorType === ErrorType.AUTH_ERROR || errorType === ErrorType.FORBIDDEN) {
          const nativeToken = localStorage.getItem('vibehub_token')
          if (nativeToken && !supabaseUser) {
            console.warn('[AUTH] Native token rejected by server; clearing expired credentials')
            localStorage.removeItem('vibehub_token')
            invalidateTokenCache()
            setUser(null)
          } else if (supabaseUser) {
            console.warn('[AUTH] Backend did not establish the Supabase session')
            setBackendStatus('auth-error')
            const fallback = buildSupabaseUser(supabaseUser)
            if (!userRef.current) setUser(fallback)
          }
          return null
        }

        console.warn('[AUTH] Profile fetch error:', errorType)
        setBackendStatus('offline')
      }
      return null
    })()

    profileRequestsRef.current.set(requestKey, request)
    return request.finally(() => {
      if (profileRequestsRef.current.get(requestKey) === request) {
        profileRequestsRef.current.delete(requestKey)
      }
    })
  }, [setUser])

  const clearSupabaseSessionForDifferentAccount = useCallback(async (email) => {
    try {
      const { data: { session: currentSession } } = await supabase.auth.getSession()
      if (
        currentSession?.user?.email &&
        currentSession.user.email.toLowerCase() !== email.toLowerCase()
      ) {
        await supabase.auth.signOut({ scope: 'local' })
        setSession(null)
      }
    } catch (error) {
      console.warn('[AUTH] Could not reconcile the cached Supabase account:', error?.message)
    }
  }, [])

  // Bounded automatic profile synchronization recovery after temporary backend timeouts
  useEffect(() => {
    if (!user?._isSupabaseFallback) return

    let cancelled = false
    let attempt = 0
    let timerId = null
    const backoffDelays = [2000, 4000, 8000, 15000]

    const attemptSync = async () => {
      if (cancelled || !userRef.current?._isSupabaseFallback) return
      const synced = await refreshUser()
      if (cancelled || synced || !userRef.current?._isSupabaseFallback) return
      if (attempt < backoffDelays.length) {
        const delay = backoffDelays[attempt++]
        timerId = setTimeout(attemptSync, delay)
      }
    }

    const handleOnline = () => {
      if (!cancelled && userRef.current?._isSupabaseFallback) {
        attempt = 0
        clearTimeout(timerId)
        void attemptSync()
      }
    }

    const unsubAuthRecovered = onAuthRecovered(() => {
      if (!cancelled) void refreshUser()
    })

    if (backendStatus === 'offline') {
      timerId = setTimeout(attemptSync, backoffDelays[attempt++])
    }

    window.addEventListener('online', handleOnline)
    return () => {
      cancelled = true
      clearTimeout(timerId)
      unsubAuthRecovered()
      window.removeEventListener('online', handleOnline)
    }
  }, [user?._isSupabaseFallback, backendStatus])

  // ─── Deterministic Auth Initialization (StrictMode-safe) ──────────
  useEffect(() => {
    let cancelled = false
    const currentVersion = ++requestVersionRef.current

    // Safety timeout — only clears loading if initialization hangs
    const safetyTimeout = setTimeout(() => {
      if (!cancelled && mountedRef.current) {
        setLoading(false)
      }
    }, 22000)

    const initializeAuth = async () => {
      try {
        // 1. Check native JWT token first
        const nativeToken = localStorage.getItem('vibehub_token')
        if (nativeToken) {
          try {
            const { data } = await api.get('/api/users/me/')
            if (data && !cancelled && requestVersionRef.current === currentVersion) {
              await clearSupabaseSessionForDifferentAccount(data.email)
              setUser(data)
              setBackendStatus('online')
              setLoading(false)
              clearTimeout(safetyTimeout)
              return
            }
          } catch (err) {
            if (cancelled) return
            const errorType = classifyError(err)

            if (isTransientError(errorType)) {
              console.warn('[AUTH] Backend unavailable during init, preserving session')
              setBackendStatus('offline')
              setLoading(false)
              clearTimeout(safetyTimeout)
              return
            }

            if (errorType === ErrorType.AUTH_ERROR) {
              console.warn('[AUTH] Native token rejected (401), clearing')
              localStorage.removeItem('vibehub_token')
              invalidateTokenCache()
              setUser(null)
              setBackendStatus('online')
            }
          }
        }

        // 2. Check Supabase session
        const { data: { session: currentSession }, error } = await supabase.auth.getSession()
        if (cancelled) return
        if (error) console.warn('[AUTH] getSession error:', error)

        if (currentSession?.user && requestVersionRef.current === currentVersion) {
          setSession(currentSession)
          const current = userRef.current
          if (!isVerifiedUser(current) || !isSameAccount(current, currentSession.user)) {
            if (current && !isSameAccount(current, currentSession.user)) {
              accountGenerationRef.current += 1
              profileRequestsRef.current.clear()
              cacheHelpers.clearUserCache()
            }
            const localUser = buildSupabaseUser(currentSession.user)
            const activeId = current && String(current._id || current.id)
            if (activeId !== String(currentSession.user.id)) setUser(localUser)
          }
          await fetchProfile(currentSession.user.id, currentSession.user)
          if (cancelled || requestVersionRef.current !== currentVersion) return
          setLoading(false)
          clearTimeout(safetyTimeout)
          return
        }
      } catch (error) {
        console.error('[AUTH] Error initializing auth:', error)
      } finally {
        if (!cancelled) {
          clearTimeout(safetyTimeout)
          setBackendStatus((status) => status === 'connecting' ? 'online' : status)
          setLoading(false)
        }
      }
    }

    initializeAuth()
    const unsubscribeAuthInvalidated = onAuthInvalidated(async () => {
      try {
        const { data: { session: currentSession } } = await supabase.auth.getSession()
        if (currentSession && !localStorage.getItem('vibehub_token')) {
          setBackendStatus('auth-error')
        } else if (!currentSession && !localStorage.getItem('vibehub_token')) {
          setSession(null)
          setUser(null)
          setBackendStatus('online')
          setLoading(false)
        }
      } catch (error) {
        console.warn('[AUTH] Unable to confirm session after token rejection:', error?.message)
      }
    })

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, newSession) => {
      if (cancelled) return

      if (event === 'TOKEN_REFRESHED') {
        setSession(newSession)
        return
      }

      invalidateTokenCache()
      if (event === 'SIGNED_OUT') {
        accountGenerationRef.current += 1
        profileRequestsRef.current.clear()
        setSession(null)
        if (!localStorage.getItem('vibehub_token')) {
          setUser(null)
        }
        setLoading(false)
        return
      }

      setSession(newSession)

      if (newSession?.user) {
        if (event !== 'SIGNED_IN' && event !== 'USER_UPDATED') {
          setLoading(false)
          return
        }
        const sbUser = newSession.user
        const fallbackUser = buildSupabaseUser(sbUser)
        if (authFlowRef.current === 'signup') {
          const currentEmail = userRef.current?.email?.toLowerCase()
          if (!currentEmail || currentEmail !== sbUser.email?.toLowerCase()) {
            localStorage.removeItem('vibehub_token')
            cacheHelpers.clearUserCache()
            setUser(fallbackUser)
          }
          return
        }
        const activeId = userRef.current && String(userRef.current._id || userRef.current.id)
        const activeEmail = userRef.current?.email?.toLowerCase()
        const sbEmail = sbUser.email?.toLowerCase()
        const isSameUser = Boolean(
          (activeId && activeId === String(sbUser.id)) ||
          (userRef.current?.supabase_id && String(userRef.current.supabase_id) === String(sbUser.id)) ||
          (activeEmail && sbEmail && activeEmail === sbEmail)
        )

        if (isSameUser) {
          setLoading(false)
          if (event === 'USER_UPDATED' || userRef.current?._isSupabaseFallback) {
            setTimeout(async () => {
              if (!cancelled) await fetchProfile(sbUser.id, sbUser)
            }, 0)
          }
          return
        }

        if (activeId) {
          accountGenerationRef.current += 1
          profileRequestsRef.current.clear()
          localStorage.removeItem('vibehub_token')
          cacheHelpers.clearUserCache()
        }
        setUser(fallbackUser)
        setLoading(true)
        // Defer network work outside Supabase's auth callback to avoid lock deadlocks.
        setTimeout(async () => {
          if (cancelled) return
          await fetchProfile(sbUser.id, sbUser)
          if (!cancelled) setLoading(false)
        }, 0)
      } else if (!localStorage.getItem('vibehub_token')) {
        setUser(null)
        setLoading(false)
      } else {
        setLoading(false)
      }
    })

    return () => {
      cancelled = true
      clearTimeout(safetyTimeout)
      subscription?.unsubscribe?.()
      unsubscribeAuthInvalidated()
    }
  }, [clearSupabaseSessionForDifferentAccount, fetchProfile, setUser])

  // ─── Email / Password Signup ──────────────────────────────────────
  const signup = async (email, password, userData = {}) => {
    setLoading(true)
    setAuthError(null)
    authFlowRef.current = 'signup'

    const { username, full_name } = userData
    const first_name = full_name ? full_name.split(' ')[0] : ''
    const last_name = full_name ? full_name.split(' ').slice(1).join(' ') : ''

    // 1. Try Supabase signup first (auth doesn't depend on Render)
    try {
      const { data: supabaseData, error: supabaseError } = await supabase.auth.signUp({
        email,
        password,
        options: {
          data: {
            user_name: username,
            full_name: full_name || '',
          },
        },
      })

      if (supabaseError) {
        // If user already exists in Supabase, try native backend
        if (!supabaseError.message?.includes('already registered')) {
          throw supabaseError
        }
      } else if (supabaseData?.session) {
        setSession(supabaseData.session)
        invalidateTokenCache()
      }
    } catch (supabaseErr) {
      console.warn('[AUTH] Supabase signup failed:', supabaseErr.message)
    }

    // 2. Also register in backend for MongoDB user/profile creation
    try {
      const { data } = await api.post('/api/auth/register', {
        email,
        username,
        password,
        first_name,
        last_name,
      })
      if (data?.token && data?.user) {
        await clearSupabaseSessionForDifferentAccount(data.user.email)
        const prevId = userRef.current && String(userRef.current._id || userRef.current.id)
        const nextId = String(data.user.id || data.user._id)
        if (prevId && prevId !== nextId) {
          accountGenerationRef.current += 1
          profileRequestsRef.current.clear()
          cacheHelpers.clearUserCache()
        }
        localStorage.setItem('vibehub_token', data.token)
        invalidateTokenCache()
        setUser(data.user)
        authFlowRef.current = null
        setBackendStatus('online')
        setLoading(false)
        return data
      }
    } catch (err) {
      const errorType = classifyError(err)
      console.warn('[AUTH] Backend register:', err?.response?.data?.error || err.message)

      if (errorType === ErrorType.VALIDATION_ERROR) {
        authFlowRef.current = null
        setLoading(false)
        setAuthError(err.response.data.error || 'Registration failed')
        throw new Error(err.response.data.error || 'Registration failed', { cause: err })
      }

      // If backend is down but Supabase succeeded, the user will be synced on first API call
      if (isTransientError(errorType)) {
        console.warn('[AUTH] Backend unavailable during signup, Supabase auth established')
        authFlowRef.current = null
        const { data: { session: currentSession } } = await supabase.auth.getSession()
        if (currentSession?.user) {
          setSession(currentSession)
          setUser(buildSupabaseUser(currentSession.user))
          await fetchProfile(currentSession.user.id, currentSession.user)
        }
        setLoading(false)
        return { user: null, pending_sync: true }
      }

      authFlowRef.current = null
      setLoading(false)
      const errMsg = err?.response?.data?.error || err?.response?.data?.detail || err.message || 'Registration failed'
      setAuthError(errMsg)
      throw new Error(errMsg, { cause: err })
    }

    authFlowRef.current = null
    setLoading(false)
    throw new Error('Registration failed. Please try again.')
  }

  // ─── Email / Password Login ───────────────────────────────────────
  const login = async (email, password) => {
    setLoading(true)
    setAuthError(null)

    // 1. Try native backend login first (faster for existing native users)
    try {
      const { data } = await api.post('/api/auth/login', {
        email,
        password,
      })
      if (data?.token && data?.user) {
        await clearSupabaseSessionForDifferentAccount(data.user.email)
        const prevId = userRef.current && String(userRef.current._id || userRef.current.id)
        const nextId = String(data.user.id || data.user._id)
        if (prevId && prevId !== nextId) {
          accountGenerationRef.current += 1
          profileRequestsRef.current.clear()
          cacheHelpers.clearUserCache()
        }
        localStorage.setItem('vibehub_token', data.token)
        invalidateTokenCache()
        setUser(data.user)
        setBackendStatus('online')
        setLoading(false)
        return data
      }
    } catch (err) {
      const errorType = classifyError(err)
      console.warn('[AUTH] Native login:', err?.response?.data?.error || err.message)

      // If backend explicitly rejected credentials (400), don't fall through to Supabase
      if (errorType === ErrorType.VALIDATION_ERROR && err.response?.data?.error !== 'Network Error') {
        setLoading(false)
        setAuthError(err.response.data.error || 'Invalid credentials')
        throw new Error(err.response.data.error || 'Invalid credentials', { cause: err })
      }
      // For transient errors (backend down), fall through to Supabase
    }

    // 2. Fallback to Supabase Login (works even when Render is cold)
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password,
      })
      if (error) throw error

      if (data?.session) {
        setSession(data.session)
        invalidateTokenCache()
        const localUser = buildSupabaseUser(data.user)
        setUser(localUser)
        await fetchProfile(data.user.id, data.user)
        setLoading(false)
        return data
      }

      setLoading(false)
      return data
    } catch (error) {
      setLoading(false)
      const msg = error?.message || ''
      if (msg.includes('Failed to fetch') || msg.includes('NetworkError') || msg.includes('ENOTFOUND')) {
        const friendlyMsg = 'Unable to reach authentication servers. Please ensure the backend server is running and try again.'
        setAuthError(friendlyMsg)
        throw new Error(friendlyMsg, { cause: error })
      }
      setAuthError(msg)
      throw error
    }
  }

  // ─── Google OAuth Login ───────────────────────────────────────────
  const loginWithGoogle = async () => {
    setLoading(true)
    setAuthError(null)
    try {
      // Preflight check so the browser does not redirect to an unreachable/paused Supabase domain
      const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
      if (!supabaseUrl || supabaseUrl.includes('placeholder-project')) {
        throw new Error('Google Sign-In is not configured. Please sign in with Email/Password.')
      }
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), 3000)
      try {
        await fetch(`${supabaseUrl}/auth/v1/health`, { signal: controller.signal })
      } finally {
        clearTimeout(timeoutId)
      }

      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: window.location.origin,
        },
      })
      if (error) throw error
      return data
    } catch (error) {
      setLoading(false)
      const msg = error?.message || ''
      if (
        error?.name === 'AbortError' ||
        msg.includes('Failed to fetch') ||
        msg.includes('NetworkError') ||
        msg.includes('ENOTFOUND')
      ) {
        const detailedMsg = 'Google Sign-In is unavailable because Supabase is unreachable (project paused or deleted). Unpause your project in the Supabase Dashboard, or sign in with Email/Password.'
        setAuthError(detailedMsg)
        throw new Error(detailedMsg, { cause: error })
      }
      setAuthError(msg)
      throw error
    }
  }

  // ─── Password Reset ───────────────────────────────────────────────
  const resetPassword = async (email) => {
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${window.location.origin}/login`,
      })
      if (error) throw error
      return true
    } catch (error) {
      const msg = error?.message || ''
      if (msg.includes('Failed to fetch') || msg.includes('NetworkError') || msg.includes('ENOTFOUND')) {
        throw new Error('Password reset email service is currently unavailable because Supabase is unreachable. Please contact support or unpause your Supabase project.', { cause: error })
      }
      throw error
    }
  }

  // ─── Logout ───────────────────────────────────────────────────────
  const logout = async () => {
    accountGenerationRef.current += 1
    profileRequestsRef.current.clear()
    localStorage.removeItem('vibehub_token')
    localStorage.removeItem('vibehub_cached_user')
    invalidateTokenCache()
    cacheHelpers.clearUserCache()
    setUser(null)
    setSession(null)
    setLoading(false)
    setBackendStatus('online')
    try {
      await supabase.auth.signOut()
    } catch (error) {
      console.error('[AUTH] Error logging out:', error)
    }
  }

  // ─── Refresh user data ────────────────────────────────────────────
  const refreshUser = async () => {
    const requestGen = accountGenerationRef.current
    if (!userRef.current || userRef.current._isSupabaseFallback) {
      setBackendStatus('connecting')
    }
    try {
      const { data } = await api.get('/api/users/me/')
      if (!mountedRef.current || accountGenerationRef.current !== requestGen) return null
      if (data) {
        if (data.token) localStorage.setItem('vibehub_token', data.token)
        setUser(data)
        setBackendStatus('online')
        return data
      }
    } catch (err) {
      if (!mountedRef.current || accountGenerationRef.current !== requestGen) return null
      const errorType = classifyError(err)
      if (isTransientError(errorType)) {
        setBackendStatus('offline')
      } else if (errorType === ErrorType.AUTH_ERROR || errorType === ErrorType.FORBIDDEN) {
        setBackendStatus('auth-error')
      } else {
        console.warn('[AUTH] Could not refresh the backend profile:', errorType)
        setBackendStatus('offline')
      }
    }
    return null
  }

  const isIdentityVerified = Boolean(user && !user._isSupabaseFallback)
  const canonicalUserId = isIdentityVerified ? String(user.id || user._id) : null
  const canonicalUsername = isIdentityVerified ? user.username : null

  const value = {
    session,
    user,
    isIdentityVerified,
    canonicalUserId,
    canonicalUsername,
    loading,
    authError,
    backendStatus,
    login,
    signup,
    loginWithGoogle,
    resetPassword,
    logout,
    refreshUser,
  }

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export const useAuth = () => {
  const context = useContext(AuthContext)
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider')
  }
  return context
}

export default AuthContext
