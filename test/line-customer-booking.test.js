const { test } = require('node:test')
const assert = require('node:assert/strict')
const {
  parseBookingMenuRequest,
  parseSlotAvailabilityRequest,
  parseBookingCancelRequest,
  parseBookingConfirmRequest,
  parseBookingEditRequest,
  parseSlotChoice,
  parseServiceChoices,
  mergeLineBookingOptionIds,
} = require('../src/utils/lineCustomerBooking')

test('parseBookingMenuRequest', () => {
  assert.equal(parseBookingMenuRequest('จอง'), true)
  assert.equal(parseBookingMenuRequest(' จอง '), true)
  assert.equal(parseBookingMenuRequest('จองคิว'), false)
  assert.equal(parseBookingMenuRequest('จองคิวนะ'), false)
  assert.equal(parseBookingMenuRequest('จองดู', 'จองดู'), true)
  assert.equal(parseBookingMenuRequest('จอง', 'จองดู'), false)
})

test('parseSlotAvailabilityRequest', () => {
  assert.equal(parseSlotAvailabilityRequest('คิวว่าง'), true)
  assert.equal(parseSlotAvailabilityRequest(' คิว ว่าง '), true)
  assert.equal(parseSlotAvailabilityRequest('จอง'), false)
})

test('parseBooking confirm and edit', () => {
  assert.equal(parseBookingConfirmRequest('ยืนยัน'), true)
  assert.equal(parseBookingConfirmRequest(' ยืนยัน '), true)
  assert.equal(parseBookingEditRequest('แก้ไข'), true)
  assert.equal(parseBookingConfirmRequest('แก้ไข'), false)
})

test('parseSlotChoice by number', () => {
  const offers = [
    { key: '1', label: '18/12/2568 10:00 – 12:00', booking_date: '2026-12-18' },
    { key: '2', label: '18/12/2568 13:00 – 15:00', booking_date: '2026-12-18' },
  ]
  assert.equal(parseSlotChoice('2', offers).key, '2')
  assert.equal(parseSlotChoice('99', offers), null)
})

test('mergeLineBookingOptionIds adds required', () => {
  assert.deepEqual(
    mergeLineBookingOptionIds(['c'], ['a', 'b']).sort(),
    ['a', 'b', 'c']
  )
  assert.deepEqual(mergeLineBookingOptionIds(['a'], ['a', 'b']).sort(), ['a', 'b'])
})

test('parseServiceChoices by number and name', () => {
  const offers = [
    {
      key: '1',
      id: 'a',
      option_name: 'เจลมือ',
      label: 'เจลมือ · ฿500 · 1 ชม.',
    },
    {
      key: '2',
      id: 'b',
      option_name: 'เจลเท้า',
      label: 'เจลเท้า · ฿400 · 1 ชม.',
    },
  ]
  assert.deepEqual(parseServiceChoices('2', offers).map((o) => o.id), ['b'])
  assert.deepEqual(parseServiceChoices('เจลมือ', offers).map((o) => o.id), ['a'])
  assert.deepEqual(parseServiceChoices('1,2', offers).map((o) => o.id), ['a', 'b'])
})