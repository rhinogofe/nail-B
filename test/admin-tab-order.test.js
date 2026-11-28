const test = require('node:test')
const assert = require('node:assert/strict')
const {
  ADMIN_TAB_ORDER_DEFAULT,
  normalizeAdminTabOrder,
} = require('../src/constants/adminTabOrder')

test('empty order falls back to the catalog order', () => {
  assert.deepEqual(normalizeAdminTabOrder(''), ADMIN_TAB_ORDER_DEFAULT)
  assert.deepEqual(normalizeAdminTabOrder(null), ADMIN_TAB_ORDER_DEFAULT)
})

test('saved order is kept and unknown keys are dropped', () => {
  const order = normalizeAdminTabOrder(['membership', 'nope', 'calendar', 'membership'])
  assert.equal(order[0], 'membership')
  assert.equal(order[1], 'calendar')
  assert.equal(order.includes('nope'), false)
  assert.equal(order.filter((key) => key === 'membership').length, 1)
  assert.equal(order.length, ADMIN_TAB_ORDER_DEFAULT.length)
  assert.ok(order.includes('bookings'))
})

test('comma string parses the same way', () => {
  const order = normalizeAdminTabOrder('prizes,bookings')
  assert.equal(order[0], 'prizes')
  assert.equal(order[1], 'bookings')
})
