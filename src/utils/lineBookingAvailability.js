const { getAdvanceSettings, validateBookingDateRange, todayYmdBangkok, addDaysToYmd } = require('./bookingWindow')
const { getBookingSlotHours } = require('./bookingSlotHours')
const { getShopHours } = require('./bookingHours')
const { getDayHoursForDate } = require('./bookingDayHours')
const { getDayClosureStatus } = require('./bookingDayClosures')
const { getEffectiveBookingMinGapMinutes } = require('./bookingMinGapSettings')
const {
  buildDynamicBookableSlots,
  fetchBookingsForDynamicSlots,
  fetchBlocksForDynamicSlots,
} = require('./dynamicBookingSlots')
const { formatHmLabel } = require('./clockLabel')
const { expireUnpaidBookings } = require('./unpaidExpire')

const MAX_SLOT_OFFERS = 24
const MAX_DAYS_TO_SCAN = 21

function formatThaiBookingDate(isoDate) {
  const [y, m, d] = String(isoDate).split('-').map(Number)
  if (!y || !m || !d) return String(isoDate)
  return `${d}/${m}/${y + 543}`
}

function slotOfferLabel(bookingDate, slot) {
  const start = formatHmLabel(slot.startHour, slot.startMinute ?? 0)
  const end = formatHmLabel(slot.endHour, slot.endMinute ?? 0)
  return `${formatThaiBookingDate(bookingDate)} ${start} – ${end}`
}

async function collectLineBookingSlotOffers(pool, shopId) {
  await expireUnpaidBookings(pool, shopId)
  const [{ bookUntilDate }, slotHours, shopHours, minGapMinutes] = await Promise.all([
    getAdvanceSettings(pool, shopId),
    getBookingSlotHours(pool, shopId),
    getShopHours(pool, shopId),
    getEffectiveBookingMinGapMinutes(pool, shopId),
  ])

  const today = todayYmdBangkok()
  const offers = []

  for (let i = 0; i < MAX_DAYS_TO_SCAN && offers.length < MAX_SLOT_OFFERS; i += 1) {
    const bookingDate = addDaysToYmd(today, i)
    if (bookingDate > bookUntilDate) break
    if (validateBookingDateRange(bookingDate, bookUntilDate, today)) continue

    const closure = await getDayClosureStatus(pool, shopId, bookingDate, null)
    if (closure?.is_closed) continue

    const [bookings, blocks, dayWindows] = await Promise.all([
      fetchBookingsForDynamicSlots(pool, shopId, bookingDate, null),
      fetchBlocksForDynamicSlots(pool, shopId, bookingDate),
      getDayHoursForDate(pool, shopId, bookingDate, null),
    ])

    if (blocks.some((b) => b.is_full_day)) continue

    const available = buildDynamicBookableSlots({
      slotHours,
      bookings,
      blocks,
      dayWindows,
      openHour: shopHours.openHour,
      lastBookingHour: shopHours.lastBookingHour,
      minGapMinutes,
    })

    for (const slot of available) {
      if (offers.length >= MAX_SLOT_OFFERS) break
      offers.push({
        key: String(offers.length + 1),
        booking_date: bookingDate,
        start_hour: slot.startHour,
        start_minute: slot.startMinute ?? 0,
        end_hour: slot.endHour,
        end_minute: slot.endMinute ?? 0,
        label: slotOfferLabel(bookingDate, slot),
      })
    }
  }

  return offers
}

module.exports = {
  collectLineBookingSlotOffers,
  formatThaiBookingDate,
}