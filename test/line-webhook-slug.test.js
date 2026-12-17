const { test } = require('node:test')
const assert = require('node:assert/strict')
const { extractSlugFromMessage } = require('../src/utils/lineWebhookHandler')

test('extractSlugFromMessage accepts reserved shop slug default', () => {
  assert.equal(extractSlugFromMessage('default'), 'default')
  assert.equal(extractSlugFromMessage('/default/bookings'), 'default')
  assert.equal(extractSlugFromMessage('https://example.com/default'), 'default')
})

test('extractSlugFromMessage rejects invalid slugs', () => {
  assert.equal(extractSlugFromMessage('hello world'), null)
  assert.equal(extractSlugFromMessage('admin'), 'admin')
})