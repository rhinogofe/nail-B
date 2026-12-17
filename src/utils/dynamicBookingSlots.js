const { getDayHoursForDate } = require('./bookingDayHours')
const { getShopHours } = require('./bookingHours')
const { normalizeBookingSlotHours, DEFAULT_SLOT_HOURS } = require('./bookingSlotHours')
const {
  toMinutes,
  normalizeMinute,
  bookingRowToMinutes,
  rangesOverlap,
} = require('./bookingSlotTimes')

const MIN_GAP_SLOT_MINUTES = 60

function minuteToSlot(startM, endM, baseDurationMinutes) {
  const hour = Math.floor(startM / 60)
  const minute = startM % 60
  const endHour = Math.floor(endM / 60)
  const endMinute = endM % 60
  return {
    startHour: hour,
    startMinute: minute,
    endHour,
    endMinute,
    startM,
    endM,
    baseDurationMinutes,
  }
}

function mergeIntervals(intervals) {
  const sorted = [...intervals]
    .filter((i) => i.endM > i.startM)
    .sort((a, b) => a.startM - b.startM)
  const merged = []
  for (const interval of sorted) {
    const last = merged[merged.length - 1]
    if (!last || interval.startM > last.endM) {
      merged.push({ ...interval })
    } else if (interval.endM > last.endM) {
      last.endM = interval.endM
    }
  }
  return merged
}

function mergeDayWindowRangesForSlotLength(ranges, slotHours) {
  const slotLenM = normalizeBookingSlotHours(slotHours) * 60
  const sorted = [...ranges]
    .filter((i) => i.endM > i.startM)
    .sort((a, b) => a.startM - b.startM)
  const merged = []
  for (const interval of sorted) {
    const last = merged[merged.length - 1]
    if (!last || interval.startM > last.endM) {
      merged.push({ ...interval })
      continue
    }
    if (interval.startM < last.endM) {
      last.endM = Math.max(last.endM, interval.endM)
      continue
    }
    const lastLen = last.endM - last.startM
    const nextLen = interval.endM - interval.startM
    if (lastLen >= slotLenM && nextLen >= slotLenM) {
      last.endM = interval.endM
    } else {
      merged.push({ ...interval })
    }
  }
  return merged
}

function bookingIntervals(bookings, slotHours, excludeBookingId) {
  return (bookings || [])
    .filter((b) => b.status !== 'cancelled' && String(b.id) !== String(excludeBookingId ?? ''))
    .map((b) => bookingRowToMinutes(b, slotHours))
}

function blockIntervals(blocks) {
  const result = []
  for (const block of blocks || []) {
    if (block.is_full_day) {
      return [{ startM: 0, endM: 24 * 60, fullDay: true }]
    }
    if (block.start_hour == null || block.end_hour == null) continue
    result.push({
      startM: Number(block.start_hour) * 60,
      endM: Number(block.end_hour) * 60,
    })
  }
  return result
}

function getTimelineBounds({ dayWindows, openHour, lastBookingHour, slotHours }) {
  const slot = normalizeBookingSlotHours(slotHours)
  const windows = (dayWindows || []).filter(Boolean)
  if (windows.length) {
    return {
      startM: Math.min(...windows.map((w) => toMinutes(Number(w.start_hour), normalizeMinute(w.start_minute)))),
      maxEndM: Math.max(...windows.map((w) => toMinutes(Number(w.end_hour), normalizeMinute(w.end_minute)))),
    }
  }
  const open = Number(openHour)
  const last = Number(lastBookingHour)
  return {
    startM: open * 60,
    maxEndM: (last + slot) * 60,
  }
}

function normalizeDayWindowRanges(dayWindows) {
  return (dayWindows || [])
    .filter(Boolean)
    .map((w) => ({
      startM: toMinutes(Number(w.start_hour), normalizeMinute(w.start_minute)),
      endM: toMinutes(Number(w.end_hour), normalizeMinute(w.end_minute)),
    }))
    .filter((w) => w.endM > w.startM)
    .sort((a, b) => a.startM - b.startM)
}

function shouldUseDynamicCustomDaySlots({ dayWindows, extendByServices, bookings }) {
  const windows = normalizeDayWindowRanges(dayWindows)
  if (!windows.length) return Boolean(extendByServices)
  if (!extendByServices) return false
  return (bookings || []).some((b) => b.status !== 'cancelled')
}

function slotFromExcludedBookingStart({
  bookings,
  excludeBookingId,
  openRanges,
  occupied,
  slotLenM,
  minGapMinutes,
  slotHours,
}) {
  if (excludeBookingId == null) return null
  const row = (bookings || []).find((b) => String(b.id) === String(excludeBookingId))
  if (!row || row.status === 'cancelled') return null
  const { startM } = bookingRowToMinutes(row, slotHours)
  const range = (openRanges || []).find((r) => startM >= r.startM && startM < r.endM)
  if (!range) return null
  const nextStart = occupied
    .filter((o) => o.startM > startM)
    .reduce((min, o) => Math.min(min, o.startM), range.endM)
  const gapEnd = Math.min(nextStart, range.endM)
  const space = gapEnd - startM
  if (space >= slotLenM) return minuteToSlot(startM, startM + slotLenM, slotLenM)
  if (space >= minGapMinutes) return minuteToSlot(startM, startM + space, space)
  return null
}

function packDynamicSlotsInRange({
  rangeStartM,
  rangeEndM,
  occupied,
  slotLenM,
  minGapMinutes,
}) {
  const result = []
  let cursor = rangeStartM

  while (cursor < rangeEndM) {
    const inside = occupied.find((o) => cursor >= o.startM && cursor < o.endM)
    if (inside) {
      cursor = inside.endM
      continue
    }

    const nextStart = occupied
      .filter((o) => o.startM > cursor)
      .reduce((min, o) => Math.min(min, o.startM), rangeEndM)
    const gapEnd = Math.min(nextStart, rangeEndM)
    const space = gapEnd - cursor

    if (space >= slotLenM) {
      result.push(minuteToSlot(cursor, cursor + slotLenM, slotLenM))
      cursor += slotLenM
    } else if (space >= minGapMinutes) {
      result.push(minuteToSlot(cursor, cursor + space, space))
      cursor += space
    } else {
      cursor = gapEnd >= rangeEndM ? rangeEndM : nextStart
    }
  }

  return result
}

function buildDynamicBookableSlots({
  slotHours = DEFAULT_SLOT_HOURS,
  bookings = [],
  blocks = [],
  dayWindows = [],
  openHour = 9,
  lastBookingHour = 18,
  excludeBookingId = null,
  minGapMinutes = MIN_GAP_SLOT_MINUTES,
}) {
  const slot = normalizeBookingSlotHours(slotHours)
  const slotLenM = slot * 60
  const { startM: timelineStart, maxEndM } = getTimelineBounds({
    dayWindows,
    openHour,
    lastBookingHour,
    slotHours: slot,
  })

  const occupied = mergeIntervals([
    ...bookingIntervals(bookings, slot, excludeBookingId),
    ...blockIntervals(blocks),
  ])

  if (occupied.some((o) => o.fullDay)) return []

  const windowRanges = mergeDayWindowRangesForSlotLength(
    normalizeDayWindowRanges(dayWindows),
    slot
  )
  const openRanges = windowRanges.length
    ? windowRanges
    : [{ startM: timelineStart, endM: maxEndM }]

  const packed = openRanges.flatMap((window) =>
    packDynamicSlotsInRange({
      rangeStartM: window.startM,
      rangeEndM: window.endM,
      occupied,
      slotLenM,
      minGapMinutes,
    })
  )

  const kept = slotFromExcludedBookingStart({
    bookings,
    excludeBookingId,
    openRanges,
    occupied,
    slotLenM,
    minGapMinutes,
    slotHours: slot,
  })
  if (!kept || packed.some((s) => s.startM === kept.startM && s.endM === kept.endM)) {
    return packed
  }
  return [...packed, kept].sort((a, b) => a.startM - b.startM)
}

function buildDynamicTimelineSlots(params) {
  const slot = normalizeBookingSlotHours(params.slotHours)
  const booked = (params.bookings || [])
    .filter((b) => b.status !== 'cancelled' && String(b.id) !== String(params.excludeBookingId ?? ''))
    .map((b) => {
      const { startM, endM } = bookingRowToMinutes(b, slot)
      return minuteToSlot(startM, endM, endM - startM)
    })
  const available = buildDynamicBookableSlots(params)
  const all = [...booked, ...available].sort((a, b) => a.startM - b.startM)
  return { booked, available, all }
}

function matchesDynamicSlotStart(baseSlot, availableSlots) {
  return (availableSlots || []).some(
    (s) => s.startM === baseSlot.startM && (s.startMinute ?? 0) === (baseSlot.startMinute ?? 0)
  )
}

async function fetchBookingsForDynamicSlots(poolOrClient, shopId, bookingDate, staffId = null) {
  const params = [shopId, bookingDate]
  let staffFilter = ''
  if (staffId) {
    params.push(staffId)
    staffFilter = ` AND staff_id = $${params.length}`
  }
  const result = await poolOrClient.query(
    `
      SELECT id, start_hour, start_minute, end_hour, end_minute, status, staff_id
      FROM bookings
      WHERE shop_id = $1 AND booking_date = $2 AND status != 'cancelled'
      ${staffFilter}
      ORDER BY start_hour ASC, start_minute ASC
    `,
    params
  )
  return result.rows
}

async function fetchBlocksForDynamicSlots(poolOrClient, shopId, bookingDate) {
  const result = await poolOrClient.query(
    `
      SELECT start_hour, end_hour, is_full_day
      FROM booking_blocks
      WHERE shop_id = $1 AND block_date = $2
    `,
    [shopId, bookingDate]
  )
  return result.rows
}

async function validateDynamicBookingStart(
  poolOrClient,
  shopId,
  bookingDate,
  baseSlot,
  slotHours,
  excludeBookingId = null,
  staffId = null
) {
  const { getEffectiveBookingMinGapMinutes } = require('./bookingMinGapSettings')
  const [bookings, blocks, dayWindows, shopHours, minGapMinutes] = await Promise.all([
    fetchBookingsForDynamicSlots(poolOrClient, shopId, bookingDate, staffId),
    fetchBlocksForDynamicSlots(poolOrClient, shopId, bookingDate),
    getDayHoursForDate(poolOrClient, shopId, bookingDate, staffId),
    getShopHours(poolOrClient, shopId),
    getEffectiveBookingMinGapMinutes(poolOrClient, shopId),
  ])

  const available = buildDynamicBookableSlots({
    slotHours,
    bookings,
    blocks,
    dayWindows,
    openHour: shopHours.openHour,
    lastBookingHour: shopHours.lastBookingHour,
    excludeBookingId,
    minGapMinutes,
  })

  if (!matchesDynamicSlotStart(baseSlot, available)) {
    return 'ช่วงเวลานี้ไม่เปิดรับจอง (อาจถูกเลื่อนจากคิวก่อนหน้าแล้ว)'
  }
  return null
}

function hasOverlapWithBookings(slot, bookings, slotHours, excludeBookingId) {
  return (bookings || []).some((b) => {
    if (b.status === 'cancelled') return false
    if (String(b.id) === String(excludeBookingId ?? '')) return false
    const existing = bookingRowToMinutes(b, slotHours)
    return rangesOverlap(slot.startM, slot.endM, existing.startM, existing.endM)
  })
}

module.exports = {
  MIN_GAP_SLOT_MINUTES,
  shouldUseDynamicCustomDaySlots,
  buildDynamicBookableSlots,
  buildDynamicTimelineSlots,
  matchesDynamicSlotStart,
  validateDynamicBookingStart,
  fetchBookingsForDynamicSlots,
  fetchBlocksForDynamicSlots,
  hasOverlapWithBookings,
}
