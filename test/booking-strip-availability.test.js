const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')
const { pathToFileURL } = require('url')

const SLOTS_URL = pathToFileURL(
  path.join(__dirname, '../src/utils/customerBookingSlots.mjs')
).href

test('strip availability uses backend customerBookingSlots module', async () => {
  const { buildVisibleBookingSlots, canBookVisibleSlot } = await import(SLOTS_URL)
  const params = {
    openHour: 9,
    lastBookingHour: 18,
    extras: [],
    dayWindows: [],
    blocks: [],
    bookings: [{ id: 1, start_hour: 9, start_minute: 0, end_hour: 11, end_minute: 0, status: 'pending' }],
    displayMode: 'slots_2h',
    slotHours: 2,
    extendByServices: false,
    minGapMinutes: 60,
  }
  const slots = buildVisibleBookingSlots(params)
  const hasOpen = slots.some((slot) => canBookVisibleSlot(slot, params))
  assert.equal(hasOpen, true)
  assert.ok(slots.length > 0)
})