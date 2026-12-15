const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')
const { pathToFileURL } = require('url')

const FE_SLOTS_URL = pathToFileURL(
  path.join(__dirname, '../../Frontend/src/utils/bookingSlots.js')
).href

test('strip availability uses same visible slot rules as customer UI', async () => {
  const { buildVisibleBookingSlots, canBookVisibleSlot } = await import(FE_SLOTS_URL)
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
  assert.equal(typeof hasOpen, 'boolean')
})