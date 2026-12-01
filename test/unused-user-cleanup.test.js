const test = require('node:test')
const assert = require('node:assert/strict')
const {
  UNUSED_USER_DAYS,
  unusedAccountIsExpired,
  shouldDeleteUnusedUser,
} = require('../src/utils/unusedUserCleanup')

const NOW = new Date('2026-12-01T16:00:00.000Z').getTime()
const DAY = 24 * 60 * 60 * 1000
const stale = { created_at: new Date(NOW - 8 * DAY).toISOString(), is_admin: false, provider: 'google' }

test('unused accounts expire after one week without a booking', () => {
  assert.equal(UNUSED_USER_DAYS, 7)
  assert.equal(unusedAccountIsExpired(stale.created_at, { now: NOW }), true)
  assert.equal(unusedAccountIsExpired(new Date(NOW - 2 * DAY).toISOString(), { now: NOW }), false)
})

test('admins and system users are never auto-deleted', () => {
  assert.equal(shouldDeleteUnusedUser(stale, { now: NOW }), true)
  assert.equal(shouldDeleteUnusedUser({ ...stale, is_admin: true }, { now: NOW }), false)
  assert.equal(shouldDeleteUnusedUser({ ...stale, provider: 'system' }, { now: NOW }), false)
  assert.equal(shouldDeleteUnusedUser(stale, { now: NOW, isShopAdmin: true }), false)
  assert.equal(shouldDeleteUnusedUser(stale, { now: NOW, hasBooking: true }), false)
})
