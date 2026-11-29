import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

// ─── QueryClient Configuration ─────────────────────────────────────
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Data is considered fresh for 1 minute — no background refetch during this window
      staleTime: 60 * 1000,
      // Keep cache in memory for 10 minutes after last subscriber unmounts
      gcTime: 10 * 60 * 1000,
      // Do NOT refetch when returning to the tab — prevents skeleton flash
      refetchOnWindowFocus: false,
      refetchOnReconnect: true,
      // Retry once for transient failures, never for permanent authorization errors.
      retry: (failureCount, error) =>
        failureCount < 1 && ![401, 403].includes(error?.response?.status),
    },
  },
})

// ─── Targeted Cache Invalidation and Optimistic Update Helpers ──────
export const cacheHelpers = {
  // Feed operations
  invalidateFeed: (userId) => {
    if (userId) {
      queryClient.invalidateQueries({ queryKey: ['feed', userId] })
    }
  },

  updateFeedPost: (userId, postId, updater) => {
    if (!userId) return
    queryClient.setQueryData(['feed', userId], (oldData) => {
      if (!oldData) return oldData
      if (Array.isArray(oldData.pages)) {
        return {
          ...oldData,
          pages: oldData.pages.map((page) => {
            if (!Array.isArray(page)) return page
            const updated = page.map((p) => (p.id === postId ? updater(p) : p))
            updated.hasMore = page.hasMore
            updated.nextCursor = page.nextCursor
            return updated
          }),
        }
      }
      if (Array.isArray(oldData)) {
        const updated = oldData.map((p) => (p.id === postId ? updater(p) : p))
        updated.hasMore = oldData.hasMore
        updated.nextCursor = oldData.nextCursor
        return updated
      }
      return oldData
    })
  },

  removeFeedPost: (userId, postId) => {
    if (!userId) return
    queryClient.setQueryData(['feed', userId], (oldData) => {
      if (!oldData) return oldData
      if (Array.isArray(oldData.pages)) {
        return {
          ...oldData,
          pages: oldData.pages.map((page) => {
            if (!Array.isArray(page)) return page
            const filtered = page.filter((p) => p.id !== postId)
            filtered.hasMore = page.hasMore
            filtered.nextCursor = page.nextCursor
            return filtered
          }),
        }
      }
      if (Array.isArray(oldData)) {
        const filtered = oldData.filter((p) => p.id !== postId)
        filtered.hasMore = oldData.hasMore
        filtered.nextCursor = oldData.nextCursor
        return filtered
      }
      return oldData
    })
  },

  prependFeedPost: (userId, newPost) => {
    if (!userId || !newPost) return
    queryClient.setQueryData(['feed', userId], (oldData) => {
      if (!oldData) {
        return { pages: [[newPost]], pageParams: [null] }
      }
      if (Array.isArray(oldData.pages)) {
        const firstPage = Array.isArray(oldData.pages[0]) ? oldData.pages[0] : []
        if (firstPage.some((p) => p.id === newPost.id)) return oldData
        const nextFirst = [newPost, ...firstPage]
        nextFirst.hasMore = firstPage.hasMore
        nextFirst.nextCursor = firstPage.nextCursor
        return {
          ...oldData,
          pages: [nextFirst, ...oldData.pages.slice(1)],
        }
      }
      if (Array.isArray(oldData)) {
        if (oldData.some((p) => p.id === newPost.id)) return oldData
        const next = [newPost, ...oldData]
        next.hasMore = oldData.hasMore
        next.nextCursor = oldData.nextCursor
        return next
      }
      return oldData
    })
  },

  // Synchronize a post update across Feed, Explore, Profile, Saved, and PostDetail caches
  syncPostAcrossCaches: (userId, postId, updater) => {
    if (!userId || !postId) return
    cacheHelpers.updateFeedPost(userId, postId, updater)

    queryClient.setQueryData(['trending', userId], (oldData) => {
      if (!Array.isArray(oldData)) return oldData
      return oldData.map((p) => (p.id === postId ? updater(p) : p))
    })

    queryClient.setQueryData(['post', postId, userId], (oldPost) => {
      if (!oldPost) return oldPost
      return updater(oldPost)
    })

    queryClient.setQueryData(['saved-posts', userId], (oldData) => {
      if (!Array.isArray(oldData)) return oldData
      return oldData.map((p) => (p.id === postId ? updater(p) : p))
    })

    queryClient.setQueriesData({ queryKey: ['profile-posts'] }, (oldData) => {
      if (!Array.isArray(oldData)) return oldData
      return oldData.map((p) => (p.id === postId ? updater(p) : p))
    })
  },

  removePostAcrossCaches: (userId, postId) => {
    if (!userId || !postId) return
    cacheHelpers.removeFeedPost(userId, postId)

    queryClient.setQueryData(['trending', userId], (oldData) =>
      Array.isArray(oldData) ? oldData.filter((p) => p.id !== postId) : oldData
    )

    queryClient.setQueryData(['saved-posts', userId], (oldData) =>
      Array.isArray(oldData) ? oldData.filter((p) => p.id !== postId) : oldData
    )

    queryClient.setQueriesData({ queryKey: ['profile-posts'] }, (oldData) =>
      Array.isArray(oldData) ? oldData.filter((p) => p.id !== postId) : oldData
    )

    queryClient.removeQueries({ queryKey: ['post', postId, userId] })
  },

  // Stories operations
  invalidateStories: (userId) => {
    if (userId) {
      queryClient.invalidateQueries({ queryKey: ['stories', userId] })
    }
  },

  // Profile operations
  invalidateProfile: (username) => {
    if (username) {
      queryClient.invalidateQueries({ queryKey: ['profile', username] })
    }
  },

  invalidateProfilePosts: (username) => {
    if (username) {
      queryClient.invalidateQueries({ queryKey: ['profile-posts', username] })
    }
  },

  invalidateSavedPosts: (userId) => {
    if (userId) {
      queryClient.invalidateQueries({ queryKey: ['saved-posts', userId] })
    }
  },

  // Suggestions operations
  invalidateSuggestions: (userId) => {
    if (userId) {
      queryClient.invalidateQueries({ queryKey: ['suggestions', userId] })
    }
  },

  // Notifications operations
  invalidateNotifications: (userId) => {
    if (userId) {
      queryClient.invalidateQueries({ queryKey: ['notifications', userId] })
      queryClient.invalidateQueries({ queryKey: ['unread-badges', userId] })
    }
  },

  setNotificationRead: (userId, notificationId) => {
    if (!userId || !notificationId) return
    queryClient.setQueryData(['notifications', userId], (oldData) => {
      if (!Array.isArray(oldData)) return oldData
      return oldData.map((n) => (n.id === notificationId ? { ...n, is_read: true } : n))
    })
    queryClient.invalidateQueries({ queryKey: ['unread-badges', userId] })
  },

  setAllNotificationsRead: (userId) => {
    if (!userId) return
    queryClient.setQueryData(['notifications', userId], (oldData) => {
      if (!Array.isArray(oldData)) return oldData
      return oldData.map((n) => ({ ...n, is_read: true }))
    })
    queryClient.invalidateQueries({ queryKey: ['unread-badges', userId] })
  },

  // Chat & Messages operations
  invalidateConversations: (userId) => {
    if (userId) {
      queryClient.invalidateQueries({ queryKey: ['conversations', userId] })
      queryClient.invalidateQueries({ queryKey: ['unread-badges', userId] })
    }
  },

  invalidateMessages: (userId, conversationId) => {
    if (userId && conversationId) {
      queryClient.invalidateQueries({ queryKey: ['messages', userId, conversationId] })
    }
  },

  appendMessage: (userId, conversationId, newMessage) => {
    if (!userId || !conversationId || !newMessage) return
    queryClient.setQueryData(['messages', userId, conversationId], (oldData) => {
      if (!Array.isArray(oldData)) return [newMessage]
      if (oldData.some((m) => m.id === newMessage.id || (m._optimisticId && m._optimisticId === newMessage._optimisticId))) {
        return oldData.map((m) => (m._optimisticId === newMessage._optimisticId || m.id === newMessage.id ? newMessage : m))
      }
      return [...oldData, newMessage]
    })
    queryClient.invalidateQueries({ queryKey: ['conversations', userId] })
  },

  removeMessage: (userId, conversationId, messageId) => {
    if (!userId || !conversationId || !messageId) return
    queryClient.setQueryData(['messages', userId, conversationId], (oldData) => {
      if (!Array.isArray(oldData)) return oldData
      return oldData.filter((m) => m.id !== messageId)
    })
    queryClient.invalidateQueries({ queryKey: ['conversations', userId] })
  },

  clearConversationMessages: (userId, conversationId) => {
    if (!userId || !conversationId) return
    queryClient.setQueryData(['messages', userId, conversationId], () => [])
    queryClient.invalidateQueries({ queryKey: ['conversations', userId] })
  },

  // Complete User Cache Eviction on Logout / Switch Account
  clearUserCache: () => {
    queryClient.clear()
  },
}

// ─── Provider Component ─────────────────────────────────────────────
export const QueryProvider = ({ children }) => {
  return (
    <QueryClientProvider client={queryClient}>
      {children}
    </QueryClientProvider>
  )
}

export default QueryProvider
