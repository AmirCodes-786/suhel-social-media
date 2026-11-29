import React, { Suspense } from 'react'
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom'
import { AuthProvider } from './context/AuthContext'
import { ThemeProvider } from './context/ThemeContext'
import { QueryProvider } from './context/QueryProvider'
import ProtectedRoute from './components/ProtectedRoute'
import RouteErrorBoundary from './components/RouteErrorBoundary'
import AppShell from './components/AppShell'
import { lazyRoute, prefetchRoute } from './utils/routeLoader'
import { Activity } from 'lucide-react'

export { prefetchRoute }

const Login = lazyRoute('/login')
const Signup = lazyRoute('/signup')
const ForgotPassword = lazyRoute('/forgot-password')
const Feed = lazyRoute('/')
const Explore = lazyRoute('/explore')
const Messages = lazyRoute('/messages')
const Notifications = lazyRoute('/notifications')
const Profile = lazyRoute('/profile')
const PostDetail = lazyRoute('/post')
const Settings = lazyRoute('/settings')

const RouteFallback = () => (
  <div className="min-h-screen w-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center font-outfit">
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

const AppRoutes = () => {
  return (
    <Routes>
      {/* Public Auth Routes */}
      <Route path="/login" element={<Login />} />
      <Route path="/signup" element={<Signup />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />

      {/* Persistent Protected Application Shell */}
      <Route element={<ProtectedRoute><AppShell /></ProtectedRoute>}>
        <Route path="/" element={<Feed />} />
        <Route path="/explore" element={<Explore />} />
        <Route path="/messages" element={<Messages />} />
        <Route path="/notifications" element={<Notifications />} />
        <Route path="/profile" element={<Navigate to="/profile/me" replace />} />
        <Route path="/profile/:username" element={<Profile />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/post/:id" element={<PostDetail />} />
      </Route>

      {/* Fallback Catch-all Route */}
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}

function App() {
  return (
    <QueryProvider>
      <ThemeProvider>
        <AuthProvider>
          <Router>
            <RouteErrorBoundary>
              <Suspense fallback={<RouteFallback />}>
                <AppRoutes />
              </Suspense>
            </RouteErrorBoundary>
          </Router>
        </AuthProvider>
      </ThemeProvider>
    </QueryProvider>
  )
}

export default App
