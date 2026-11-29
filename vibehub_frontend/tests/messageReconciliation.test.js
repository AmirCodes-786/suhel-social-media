import assert from 'node:assert/strict'
import test from 'node:test'
import { reconcileMessages } from '../src/utils/messageReconciliation.js'

const pendingMessage = (clientId, content = 'hello') => ({
  id: `temp:${clientId}`,
  client_message_id: clientId,
  content,
  sender: 'user-1',
  isOptimistic: true,
})

const serverMessage = (id, clientId, content = 'hello') => ({
  id,
  client_message_id: clientId,
  content,
  sender: 'user-1',
  is_read: false,
})

test('reconciles an SSE confirmation that arrives before the HTTP response', () => {
  const pending = pendingMessage('client-1')
  const afterSse = reconcileMessages([pending], [serverMessage('server-1', 'client-1')])
  const afterHttp = reconcileMessages(afterSse, [serverMessage('server-1', 'client-1')])

  assert.equal(afterHttp.length, 1)
  assert.equal(afterHttp[0].id, 'server-1')
  assert.equal(afterHttp[0].isOptimistic, false)
})

test('reconciles an HTTP confirmation followed by duplicate SSE events', () => {
  const pending = pendingMessage('client-2')
  const confirmed = serverMessage('server-2', 'client-2')
  const afterHttp = reconcileMessages([pending], [confirmed])
  const afterFirstSse = reconcileMessages(afterHttp, [confirmed])
  const result = reconcileMessages(afterFirstSse, [confirmed])

  assert.equal(result.length, 1)
  assert.equal(result[0].id, 'server-2')
})

test('preserves intentionally identical messages with distinct identities', () => {
  const first = serverMessage('server-1', 'client-1', 'same text')
  const second = serverMessage('server-2', 'client-2', 'same text')

  assert.equal(reconcileMessages([first], [second]).length, 2)
})

test('deduplicates legacy messages only by their canonical server IDs', () => {
  const first = { id: 'legacy-1', content: 'same text', sender: 'user-1' }
  const duplicate = { id: 'legacy-1', content: 'same text', sender: 'user-1' }
  const intentionalDuplicate = { id: 'legacy-2', content: 'same text', sender: 'user-1' }

  assert.deepEqual(
    reconcileMessages([first], [duplicate, intentionalDuplicate]).map((message) => message.id),
    ['legacy-1', 'legacy-2']
  )
})

test('does not reconcile unrelated messages with missing optimistic IDs', () => {
  const first = { id: 'temp-one', content: 'same', sender: 'user-1' }
  const second = { id: 'temp-two', content: 'same', sender: 'user-1' }

  assert.equal(reconcileMessages([first], [second]).length, 2)
})

test('deleted message tombstones filter stale refetch results without removing others', () => {
  const deleted = serverMessage('server-deleted', 'client-deleted')
  const retained = serverMessage('server-retained', 'client-retained')

  assert.deepEqual(
    reconcileMessages([retained], [deleted, retained], {
      deletedIds: new Set(['server-deleted', 'client-deleted']),
    }).map((message) => message.id),
    ['server-retained']
  )
})

test('keeps failed optimistic messages retryable until a server confirmation arrives', () => {
  const failed = { ...pendingMessage('client-retry'), failed: true, retryable: true }
  const stillFailed = reconcileMessages([failed], [])
  const confirmed = reconcileMessages(stillFailed, [serverMessage('server-retry', 'client-retry')])

  assert.equal(stillFailed[0].failed, true)
  assert.equal(confirmed.length, 1)
  assert.equal(confirmed[0].failed, false)
  assert.equal(confirmed[0].retryable, undefined)
})
