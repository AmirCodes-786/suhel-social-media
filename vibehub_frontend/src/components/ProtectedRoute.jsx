import { Navigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { Activity } from 'lucide-react'


const ProtectedRoute = ({ children }) => {
  const { user, loading, backendStatus, refreshUser, logout } = useAuth()

  // Still initializing auth
  if (loading || (user && backendStatus === 'connecting')) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-slate-50 dark:bg-slate-950">
        <div className="flex flex-col items-center gap-3">
          <div className="h-10 w-10 rounded-2xl bg-indigo-600 flex items-center justify-center shadow-lg shadow-indigo-600/20 animate-pulse">
            <Activity className="h-5 w-5 text-white" />
          </div>
          <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 tracking-wide animate-pulse">
            Loading VibeHub...
          </span>
        </div>
      </div>
    )
  }

  if (user && backendStatus === 'auth-error') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 px-6 dark:bg-slate-950">
        <div className="max-w-md text-center">
          <h1 className="text-xl font-semibold text-slate-900 dark:text-white">
            We couldn&apos;t verify your session
          </h1>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
            Your sign-in is still saved. Retry the secure connection or sign out and choose an account again.
          </p>
          <div className="mt-6 flex justify-center gap-3">
            <button
              type="button"
              onClick={refreshUser}
              className="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-500"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={logout}
              className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200"
            >
              Sign out
            </button>
          </div>
        </div>
      </div>
    )
  }

  // User object exists — render the protected content
  if (user) {
    return children
  }

  // Not authenticated
  return <Navigate to="/login" replace />
}

export default ProtectedRoute
