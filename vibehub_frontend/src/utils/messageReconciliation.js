const getServerId = (message) => {
  const id = message?.id ?? message?._id
  if (id == null) return null
  const value = String(id)
  return value.startsWith('temp:') || value.startsWith('temp-') ? null : value
}

const getClientMessageId = (message) => {
  const id = message?.client_message_id
  return typeof id === 'string' && id.length > 0 ? id : null
}

const matchesMessage = (left, right) => {
  const leftServerId = getServerId(left)
  const rightServerId = getServerId(right)
  if (leftServerId && rightServerId && leftServerId === rightServerId) return true

  const leftClientId = getClientMessageId(left)
  const rightClientId = getClientMessageId(right)
  if (leftClientId && rightClientId && leftClientId === rightClientId) {
    // If either message is still optimistic, client_message_id is authoritative
    // (handles cases where fallback Supabase UID differs from resolved MongoDB UID)
    if (!leftServerId || !rightServerId) {
      return true
    }
    if (
      left?.sender != null &&
      right?.sender != null &&
      String(left.sender) !== String(right.sender)
    ) {
      return false
    }
    return true
  }
  return false
}

const isDeleted = (message, deletedIds) => {
  const serverId = getServerId(message)
  const clientMessageId = getClientMessageId(message)
  return Boolean(
    (serverId && deletedIds.has(serverId)) ||
    (clientMessageId && deletedIds.has(clientMessageId))
  )
}

const isConfirmed = (message) => Boolean(getServerId(message) && !message?.isOptimistic)

const mergeMessage = (current, incoming) => {
  const currentIsConfirmed = isConfirmed(current)
  const incomingIsConfirmed = isConfirmed(incoming)
  const merged = currentIsConfirmed && !incomingIsConfirmed
    ? { ...incoming, ...current }
    : { ...current, ...incoming }

  merged.id = getServerId(incoming) || getServerId(current) || incoming.id || current.id
  merged.client_message_id = getClientMessageId(incoming) || getClientMessageId(current) || undefined

  if (currentIsConfirmed || incomingIsConfirmed) {
    merged.isOptimistic = false
    merged.failed = false
    delete merged.retryable
    delete merged.mediaFile
  } else if (incoming.failed === false) {
    delete merged.retryable
  }

  return merged
}

export const reconcileMessages = (currentMessages, incomingMessages, options = {}) => {
  const deletedIds = options.deletedIds || new Set()
  const result = []

  const addOrMerge = (message) => {
    if (!message || isDeleted(message, deletedIds)) return

    const index = result.findIndex((existing) => matchesMessage(existing, message))
    if (index === -1) {
      result.push(message)
      return
    }

    result[index] = mergeMessage(result[index], message)
  }

  if (Array.isArray(currentMessages)) currentMessages.forEach(addOrMerge)
  if (Array.isArray(incomingMessages)) incomingMessages.forEach(addOrMerge)

  return result
}

export const getMessageIdentity = (message) => ({
  serverId: getServerId(message),
  clientMessageId: getClientMessageId(message),
})
