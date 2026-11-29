import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { getMessageIdentity, reconcileMessages } from '../utils/messageReconciliation'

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
      // Retry once for transient failures, never for permanent client/auth/not-found errors.
      retry: (failureCount, error) => {
        const status = error?.response?.status
        if ([400, 401, 403, 404].includes(status)) return false
        return failureCount < 1
      },
    },
  },
})

const deletedMessageIdsByConversation = new Map()
const messageQueryKey = (userId, conversationId) => ['messages', userId, conversationId]
const messageTombstoneKey = (userId, conversationId) => JSON.stringify([userId, conversationId])

const getDeletedMessageIds = (userId, conversationId) => (
  deletedMessageIdsByConversation.get(messageTombstoneKey(userId, conversationId)) || new Set()
)

const rememberDeletedMessage = (userId, conversationId, message) => {
  const key = messageTombstoneKey(userId, conversationId)
  let deletedIds = deletedMessageIdsByConversation.get(key)
  if (!deletedIds) {
    deletedIds = new Set()
    deletedMessageIdsByConversation.set(key, deletedIds)
  }

  const { serverId, clientMessageId } = getMessageIdentity(message)
  if (serverId) deletedIds.add(serverId)
  if (clientMessageId) deletedIds.add(clientMessageId)
  while (deletedIds.size > 500) deletedIds.delete(deletedIds.values().next().value)
}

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
      queryClient.invalidateQueries({ queryKey: messageQueryKey(userId, conversationId) })
    }
  },

  reconcileMessageSnapshot: (userId, conversationId, currentData, serverMessages) => {
    if (!userId || !conversationId) return serverMessages || []
    return reconcileMessages(currentData, serverMessages, {
      deletedIds: getDeletedMessageIds(userId, conversationId),
    })
  },

  appendMessage: (userId, conversationId, newMessage) => {
    if (!userId || !conversationId || !newMessage) return
    const key = messageQueryKey(userId, conversationId)
    void queryClient.cancelQueries({ queryKey: key, exact: true })
    const reconciled = reconcileMessages(queryClient.getQueryData(key), [newMessage], {
      deletedIds: getDeletedMessageIds(userId, conversationId),
    })
    queryClient.setQueryData(key, reconciled)
    const identity = getMessageIdentity(newMessage)
    const reconciledMessage = reconciled.find((message) => (
      (identity.serverId && String(message.id) === identity.serverId) ||
      (identity.clientMessageId && message.client_message_id === identity.clientMessageId)
    )) || newMessage
    cacheHelpers.updateConversationPreview(userId, conversationId, {
      ...reconciledMessage,
      content: reconciledMessage.content || (
        reconciledMessage.media_type === 'image' ? 'Sent a photo' : 'Sent a video'
      ),
    })
    queryClient.invalidateQueries({ queryKey: ['conversations', userId] })
  },

  updateMessage: (userId, conversationId, clientMessageId, update) => {
    if (!userId || !conversationId || !clientMessageId || typeof update !== 'function') return
    queryClient.setQueryData(messageQueryKey(userId, conversationId), (oldData) => {
      if (!Array.isArray(oldData)) return oldData
      return oldData.map((message) => (
        message.client_message_id === clientMessageId && !getMessageIdentity(message).serverId
          ? update(message)
          : message
      ))
    })
  },

  updateConversationPreview: (userId, conversationId, message) => {
    if (!userId || !conversationId || !message) return
    queryClient.setQueryData(['conversations', userId], (oldData) => {
      if (!Array.isArray(oldData)) return oldData
      return oldData.map((conversation) => {
        if (String(conversation.id) !== String(conversationId)) return conversation

        const previous = conversation.last_message
        if (
          Number.isFinite(previous?.local_order) &&
          Number.isFinite(message.local_order) &&
          message.local_order < previous.local_order
        ) {
          return conversation
        }
        const isSameMessage = (
          previous?.id === message.id ||
          (previous?.client_message_id && previous.client_message_id === message.client_message_id)
        )
        const previousTime = Date.parse(previous?.created_at || conversation.updated_at || '') || 0
        const messageTime = Date.parse(message.created_at || '') || 0
        if (!isSameMessage && previous && messageTime < previousTime) return conversation

        return {
          ...conversation,
          last_message: message,
          updated_at: message.created_at || conversation.updated_at,
        }
      })
    })
  },

  removeMessage: (userId, conversationId, messageId) => {
    if (!userId || !conversationId || !messageId) return
    const key = messageQueryKey(userId, conversationId)
    void queryClient.cancelQueries({ queryKey: key, exact: true })
    const currentMessages = queryClient.getQueryData(key)
    if (Array.isArray(currentMessages)) {
      const deletedMessage = currentMessages.find((message) => String(message.id) === String(messageId))
      if (deletedMessage) rememberDeletedMessage(userId, conversationId, deletedMessage)
    }
    rememberDeletedMessage(userId, conversationId, { id: String(messageId) })
    queryClient.setQueryData(key, (oldData) => {
      if (!Array.isArray(oldData)) return oldData
      return oldData.filter((message) => String(message.id) !== String(messageId))
    })
    queryClient.invalidateQueries({ queryKey: ['conversations', userId] })
  },

  clearConversationMessages: (userId, conversationId) => {
    if (!userId || !conversationId) return
    const key = messageQueryKey(userId, conversationId)
    void queryClient.cancelQueries({ queryKey: key, exact: true })
    const currentMessages = queryClient.getQueryData(key)
    if (Array.isArray(currentMessages)) {
      currentMessages.forEach((message) => rememberDeletedMessage(userId, conversationId, message))
    }
    queryClient.setQueryData(key, () => [])
    queryClient.invalidateQueries({ queryKey: ['conversations', userId] })
  },

  // Complete User Cache Eviction on Logout / Switch Account
  clearUserCache: () => {
    deletedMessageIdsByConversation.clear()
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
