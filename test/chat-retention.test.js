const test = require('node:test')
const assert = require('node:assert/strict')
const {
  CHAT_RETENTION_DAYS,
  conversationIsIdle,
  systemMessageIsExpired,
} = require('../src/utils/chatRetention')

const NOW = new Date('2026-12-01T16:00:00.000Z').getTime()
const DAY = 24 * 60 * 60 * 1000

test('idle chats expire 3 days after the last message', () => {
  assert.equal(CHAT_RETENTION_DAYS, 3)
  assert.equal(conversationIsIdle(new Date(NOW - 4 * DAY).toISOString(), { now: NOW }), true)
  assert.equal(conversationIsIdle(new Date(NOW - 2 * DAY).toISOString(), { now: NOW }), false)
})

test('system messages older than 3 days expire while the thread stays', () => {
  assert.equal(systemMessageIsExpired(new Date(NOW - 4 * DAY).toISOString(), { now: NOW }), true)
  assert.equal(systemMessageIsExpired(new Date(NOW - 1 * DAY).toISOString(), { now: NOW }), false)
})
