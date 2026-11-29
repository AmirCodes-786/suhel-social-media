import React, { Suspense, useEffect, useState, useCallback, createContext, useContext } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Activity } from 'lucide-react'
import Sidebar from './Sidebar'
import CreatePostModal from './CreatePostModal'
import RouteErrorBoundary from './RouteErrorBoundary'
import { useAuth } from '../context/AuthContext'
import { cacheHelpers } from '../context/QueryProvider'
import { notificationsService, chatService } from '../supabaseService'
import { realtimeClient } from '../utils/realtimeClient'

const AppShellContext = createContext({
  openCreateModal: () => {},
  setHideMobileNav: () => {},
})

export const useAppShell = () => useContext(AppShellContext)

const ContentFallback = () => (
  <div className="flex-1 flex items-center justify-center min-h-[60vh] md:pl-64 font-outfit">
    <div className="flex flex-col items-center gap-3">
      <div className="h-9 w-9 rounded-2xl bg-indigo-600 flex items-center justify-center shadow-lg shadow-indigo-600/20 animate-pulse">
        <Activity className="h-4.5 w-4.5 text-white" />
      </div>
      <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 tracking-wide">
        Loading view...
      </span>
    </div>
  </div>
)

const AppShell = () => {
  const { user } = useAuth()
  const userId = user?.id || user?._id
  const location = useLocation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const [isCreateOpen, setIsCreateOpen] = useState(false)
  const [createDefaultType, setCreateDefaultType] = useState('post')
  const [hideMobileNav, setHideMobileNav] = useState(false)

  const isMessagesRoute = location.pathname === '/messages'

  // Reset hideMobileNav when leaving /messages
  useEffect(() => {
    if (!isMessagesRoute) {
      setHideMobileNav(false)
    }
  }, [isMessagesRoute])

  // Scroll restoration on route change (skip /messages which manages its own scroll container)
  useEffect(() => {
    if (!isMessagesRoute) {
      window.scrollTo(0, 0)
    }
  }, [location.pathname, isMessagesRoute])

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
      cacheHelpers.invalidateConversations(userId)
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
      <div className="min-h-screen w-full bg-slate-50 dark:bg-slate-950">
        <Sidebar
          onCreateClick={() => openCreateModal('post')}
          unreadMessagesCount={badges.unreadMessages}
          unreadNotificationsCount={badges.unreadNotifications}
          fixedMobileNav={!isMessagesRoute}
          hideMobileNav={isMessagesRoute && hideMobileNav}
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
