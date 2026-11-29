import { Suspense, useEffect, useState, useCallback, createContext, useContext, useRef } from 'react'
import { Outlet, useLocation, useNavigationType } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import Sidebar from './Sidebar'
import CreatePostModal from './CreatePostModal'
import RouteErrorBoundary from './RouteErrorBoundary'
import FeedSkeleton from './FeedSkeleton'
import { useAuth } from '../context/AuthContext'
import { cacheHelpers } from '../context/QueryProvider'
import { notificationsService, chatService } from '../supabaseService'
import { realtimeClient } from '../utils/realtimeClient'
import { scheduleIdleRoutePreload } from '../utils/routeLoader'
import { perfMonitor } from '../utils/perfMonitor'

const AppShellContext = createContext({
  openCreateModal: () => {},
  setHideMobileNav: () => {},
})

export const useAppShell = () => useContext(AppShellContext)

const ContentFallback = () => (
  <div className="min-h-screen w-full bg-slate-50 dark:bg-slate-950 pt-16 md:pl-64 font-outfit">
    <div className="max-w-xl mx-auto px-4 py-6 md:py-8">
      <FeedSkeleton />
    </div>
  </div>
)

const scrollPositions = new Map()

const AppShell = () => {
  const { user } = useAuth()
  const userId = user?.id || user?._id
  const location = useLocation()
  const navigationType = useNavigationType()
  const queryClient = useQueryClient()

  const [isCreateOpen, setIsCreateOpen] = useState(false)
  const [createDefaultType, setCreateDefaultType] = useState('post')
  const [hideMobileNav, setHideMobileNav] = useState(false)
  const prevPathRef = useRef(location.pathname)

  const isMessagesRoute = location.pathname === '/messages'

  // Reset hideMobileNav when leaving /messages
  useEffect(() => {
    if (!isMessagesRoute) {
      setHideMobileNav(false)
    }
  }, [isMessagesRoute])

  // Back/forward scroll restoration & navigation latency instrumentation
  useEffect(() => {
    const prevPath = prevPathRef.current
    if (prevPath !== location.pathname && prevPath !== '/messages') {
      scrollPositions.set(prevPath, window.scrollY)
    }
    prevPathRef.current = location.pathname

    if (!isMessagesRoute) {
      if (navigationType === 'POP' && scrollPositions.has(location.pathname)) {
        const savedY = scrollPositions.get(location.pathname)
        requestAnimationFrame(() => window.scrollTo(0, savedY))
      } else if (navigationType !== 'POP') {
        window.scrollTo(0, 0)
      }
    }

    const renderStart = performance.now()
    requestAnimationFrame(() => {
      perfMonitor.endNavigation(location.pathname)
      perfMonitor.recordRender(location.pathname, performance.now() - renderStart)
    })
  }, [location.pathname, navigationType, isMessagesRoute])

  // Adaptive background route preloading during idle time after shell mounts
  useEffect(() => {
    if (userId) {
      scheduleIdleRoutePreload(location.pathname)
    }
  }, [userId, location.pathname])

  // Connect to authenticated SSE realtime stream and sync TanStack caches
  useEffect(() => {
    if (!userId) {
      realtimeClient.disconnect()
      return
    }

    realtimeClient.connect(userId)

    const unsubMsg = realtimeClient.on('message:new', (payload) => {
      if (payload?.conversationId && payload?.message) {
        cacheHelpers.appendMessage(userId, payload.conversationId, payload.message)
      }
    })

    const unsubDel = realtimeClient.on('message:deleted', (payload) => {
      if (payload?.conversationId && payload?.messageId) {
        cacheHelpers.removeMessage(userId, payload.conversationId, payload.messageId)
      }
    })

    const unsubNotif = realtimeClient.on('notification:new', () => {
      cacheHelpers.invalidateNotifications(userId)
    })

    return () => {
      unsubMsg()
      unsubDel()
      unsubNotif()
      realtimeClient.disconnect()
    }
  }, [userId])

  // Unread badges query scoped to userId (updates via SSE + visibility-aware fallback)
  const { data: badges = { unreadNotifications: 0, unreadMessages: 0 } } = useQuery({
    queryKey: ['unread-badges', userId],
    queryFn: async () => {
      const [notifCount, chatCount] = await Promise.all([
        notificationsService.getUnreadCount(),
        chatService.getUnreadCount(),
      ])
      return {
        unreadNotifications: notifCount || 0,
        unreadMessages: chatCount || 0,
      }
    },
    enabled: Boolean(userId),
    staleTime: 30 * 1000,
    refetchInterval: () => (typeof document !== 'undefined' && document.visibilityState === 'visible' ? 60000 : false),
  })

  const openCreateModal = useCallback((type = 'post') => {
    setCreateDefaultType(type)
    setIsCreateOpen(true)
  }, [])

  const handlePostCreated = useCallback((newPost, type) => {
    if (!userId) return
    if (type === 'post') {
      if (newPost) {
        cacheHelpers.prependFeedPost(userId, newPost)
      }
      queryClient.invalidateQueries({ queryKey: ['feed', userId] })
      if (user?.username) {
        queryClient.invalidateQueries({ queryKey: ['profile-posts', user.username, userId] })
      }
    } else {
      cacheHelpers.invalidateStories(userId)
    }
  }, [userId, user?.username, queryClient])

  return (
    <AppShellContext.Provider value={{ openCreateModal, setHideMobileNav }}>
      <div
        className={
          isMessagesRoute
            ? 'h-[var(--chat-vh,100dvh)] max-h-[var(--chat-vh,100dvh)] w-full bg-slate-50 dark:bg-slate-950 flex flex-col overflow-hidden'
            : 'min-h-screen w-full bg-slate-50 dark:bg-slate-950'
        }
      >
        <Sidebar
          onCreateClick={() => openCreateModal('post')}
          unreadMessagesCount={badges.unreadMessages}
          unreadNotificationsCount={badges.unreadNotifications}
          fixedMobileNav={!isMessagesRoute}
          hideMobileNav={isMessagesRoute && hideMobileNav}
          mobileNavClassName={isMessagesRoute ? 'order-last' : ''}
        />

        <RouteErrorBoundary key={location.pathname}>
          <Suspense fallback={<ContentFallback />}>
            <Outlet />
          </Suspense>
        </RouteErrorBoundary>

        <CreatePostModal
          isOpen={isCreateOpen}
          onClose={() => {
            setIsCreateOpen(false)
            setCreateDefaultType('post')
          }}
          onPostCreated={handlePostCreated}
          defaultType={createDefaultType}
        />
      </div>
    </AppShellContext.Provider>
  )
}

export default AppShell
