const { test } = require('node:test')
const assert = require('node:assert/strict')
const {
  parseServicesMenuRequest,
  formatDurationMin,
  formatServicePrice,
} = require('../src/utils/lineCustomerServices')

test('parseServicesMenuRequest matches บริการ only', () => {
  assert.equal(parseServicesMenuRequest('บริการ'), true)
  assert.equal(parseServicesMenuRequest(' บริการ '), true)
  assert.equal(parseServicesMenuRequest('บริการ '), true)
  assert.equal(parseServicesMenuRequest('ราคาบริการ'), false)
  assert.equal(parseServicesMenuRequest('default'), false)
  assert.equal(parseServicesMenuRequest('เมนู', 'เมนู'), true)
})

test('formatDurationMin and price', () => {
  assert.equal(formatDurationMin(45), '45 นาที')
  assert.equal(formatDurationMin(60), '1 ชม.')
  assert.equal(formatDurationMin(90), '1 ชม. 30 นาที')
  assert.equal(formatServicePrice(350), '฿350')
  assert.equal(formatServicePrice(null), 'ไม่ระบุราคา')
})