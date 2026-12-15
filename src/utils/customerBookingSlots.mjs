/**
 * คัดลอกจาก Frontend/src/utils/bookingSlots.js
 * ใช้คำนวณสถานะแถบวันบน API (Render deploy ได้โดยไม่ต้องมีโฟลเดอร์ Frontend)
 * ถ้าแก้กฎสล็อตฝั่งลูกค้า ควร sync ไฟล์นี้ด้วย
 */
export const MIN_SLOT_HOURS = 1
export const MAX_SLOT_HOURS = 4
export const DEFAULT_SLOT_HOURS = 2

export function normalizeBookingSlotHours(value) {
  const n = Number(value)
  if (Number.isInteger(n) && n >= MIN_SLOT_HOURS && n <= MAX_SLOT_HOURS) return n
  return DEFAULT_SLOT_HOURS
}

export function bookingEndHour(startHour, slotHours = DEFAULT_SLOT_HOURS) {
  return Number(startHour) + normalizeBookingSlotHours(slotHours)
}

export function toHourLabel(hour) {
  return formatHmLabel(hour, 0)
}

export function formatHmLabel(hour, minute = 0) {
  const h = Number(hour)
  const m = Number(minute ?? 0)
  const min = Number.isInteger(m) && m >= 0 && m <= 59 ? m : 0
  if (!Number.isFinite(h)) return `${hour}:${String(min).padStart(2, '0')}`
  if (h >= 24) {
    const clockH = h % 24
    return `${String(clockH).padStart(2, '0')}:${String(min).padStart(2, '0')} (วันถัดไป)`
  }
  if (!Number.isInteger(h) || h < 0 || h > 23) return `${hour}:${String(min).padStart(2, '0')}`
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`
}

export function formatLastBookingOptionLabel(hour, slotHours = DEFAULT_SLOT_HOURS) {
  const slot = normalizeBookingSlotHours(slotHours)
  return `${formatHmLabel(hour, 0)} (ปิด ${formatHmLabel(Number(hour) + slot, 0)})`
}

export function slotTimeLabel(hour, isSlotsBlockMode, slotHours = DEFAULT_SLOT_HOURS) {
  const slot = normalizeBookingSlotHours(slotHours)
  if (isSlotsBlockMode) return `${toHourLabel(hour)} – ${toHourLabel(hour + slot)}`
  return `${toHourLabel(hour)} – ${toHourLabel(hour + slot)}`
}

export function normalizeShopOpenHour(value) {
  const hour = Number(value)
  if (Number.isInteger(hour) && hour >= 1 && hour <= 20) return hour
  return 9
}

export function normalizeShopLastBookingHour(value, openHour = 9, slotHours = DEFAULT_SLOT_HOURS) {
  const open = normalizeShopOpenHour(openHour)
  const slot = normalizeBookingSlotHours(slotHours)
  const hour = Number(value)
  if (Number.isInteger(hour) && hour >= open + slot && hour <= 22) return hour
  return Math.max(open + slot, 18)
}

export function toMinutesFromHm(hour, minute = 0) {
  return Number(hour) * 60 + Number(minute)
}

export function makeBookingSlot(startHour, startMinute, endHour, endMinute) {
  return {
    startHour: Number(startHour),
    startMinute: Number(startMinute ?? 0),
    endHour: Number(endHour),
    endMinute: Number(endMinute ?? 0),
  }
}

export function hourToSlot(hour, slotHours = DEFAULT_SLOT_HOURS) {
  const slot = normalizeBookingSlotHours(slotHours)
  return makeBookingSlot(hour, 0, hour + slot, 0)
}

export function slotStartMinutes(slot) {
  return toMinutesFromHm(slot.startHour, slot.startMinute ?? 0)
}

export function slotEndMinutes(slot) {
  return toMinutesFromHm(slot.endHour, slot.endMinute ?? 0)
}

export function slotKey(slot) {
  return `${slot.startHour}:${slot.startMinute ?? 0}-${slot.endHour}:${slot.endMinute ?? 0}`
}

export function slotLabel(slot) {
  return `${formatHmLabel(slot.startHour, slot.startMinute)} – ${formatHmLabel(slot.endHour, slot.endMinute)}`
}

export function formatSlotDuration(slot, fallbackSlotHours = DEFAULT_SLOT_HOURS) {
  if (!slot) return `${normalizeBookingSlotHours(fallbackSlotHours)} ชั่วโมง`
  const minutes = slotEndMinutes(slot) - slotStartMinutes(slot)
  if (minutes <= 0) return `${normalizeBookingSlotHours(fallbackSlotHours)} ชั่วโมง`
  const hours = Math.floor(minutes / 60)
  const mins = minutes % 60
  if (hours && mins) return `${hours} ชั่วโมง ${mins} นาที`
  if (hours) return `${hours} ชั่วโมง`
  return `${mins} นาที`
}

export function sumOptionDurationMinutes(options, optionIds) {
  const ids = new Set((optionIds || []).map(String))
  return (options || [])
    .filter((opt) => ids.has(String(opt.id)))
    .reduce((sum, opt) => sum + Math.max(0, Number(opt.duration_min) || 0), 0)
}

export function formatDurationMinutes(minutes) {
  const mins = Math.max(0, Number(minutes) || 0)
  if (!mins) return '0 นาที'
  const hours = Math.floor(mins / 60)
  const rem = mins % 60
  if (hours && rem) return `${hours} ชม. ${rem} น.`
  if (hours) return `${hours} ชม.`
  return `${rem} น.`
}

export const MIN_GAP_SLOT_MINUTES = 60
export const DEFAULT_MIN_GAP_MINUTES = MIN_GAP_SLOT_MINUTES

export function normalizeBookingMinGapMinutes(value) {
  const n = Math.round(Number(value))
  if (!Number.isFinite(n)) return DEFAULT_MIN_GAP_MINUTES
  return Math.min(120, Math.max(15, n))
}

export function resolveEffectiveMinGapMinutes(enabled, minutes) {
  if (!enabled) return DEFAULT_MIN_GAP_MINUTES
  return normalizeBookingMinGapMinutes(minutes)
}

export function getOfferedSlotMinutes(baseSlot, slotHours = DEFAULT_SLOT_HOURS) {
  const startM = slotStartMinutes(baseSlot)
  const endM = slotEndMinutes(baseSlot)
  if (endM > startM) return endM - startM
  return normalizeBookingSlotHours(slotHours) * 60
}

export const MIN_SHORTEN_MINUTES = 15

export function bookingShortenFloorMinutes(extendByServices, serviceMinutes) {
  const service = Math.max(0, Number(serviceMinutes) || 0)
  if (extendByServices) return Math.max(MIN_SHORTEN_MINUTES, service)
  return MIN_SHORTEN_MINUTES
}

export function shortenEndHourOptions(startM, currentEndM, minDurationMinutes) {
  const start = Number(startM)
  const currentEnd = Number(currentEndM)
  const floor = Math.max(MIN_SHORTEN_MINUTES, Number(minDurationMinutes) || MIN_SHORTEN_MINUTES)
  const minEnd = start + floor
  const last = currentEnd - 1
  if (!Number.isFinite(start) || !Number.isFinite(currentEnd) || last < minEnd) return []
  const hours = []
  for (let hour = Math.floor(minEnd / 60); hour <= Math.floor(last / 60); hour += 1) {
    hours.push(hour)
  }
  return hours
}

export function evaluateShortenEnd({ startM, currentEndM, endHour, endMinute, minDurationMinutes } = {}) {
  const start = Number(startM)
  const currentEnd = Number(currentEndM)
  const hour = Number(endHour)
  const minute = Number(endMinute)
  const floor = Math.max(MIN_SHORTEN_MINUTES, Number(minDurationMinutes) || MIN_SHORTEN_MINUTES)
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return { error: 'ชั่วโมงไม่ถูกต้อง' }
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) return { error: 'นาทีต้องเป็นจำนวนเต็ม 0–59' }
  const endM = hour * 60 + minute
  const minEnd = start + floor
  if (endM === currentEnd) return { unchanged: true, endM }
  if (endM > currentEnd) return { error: 'ย่อได้แค่เวลาที่สั้นกว่าคิวปัจจุบัน' }
  if (endM <= start) return { error: 'เวลาสิ้นสุดต้องหลังเวลาเริ่ม' }
  if (endM < minEnd) {
    const minSlot = makeBookingSlot(Math.floor(start / 60), ((start % 60) + 60) % 60, Math.floor(minEnd / 60), minEnd % 60)
    return { error: `ย่อได้สั้นสุด ${slotLabel(minSlot)}` }
  }
  const slot = makeBookingSlot(Math.floor(start / 60), ((start % 60) + 60) % 60, hour, minute)
  return {
    ok: true,
    endM,
    endHour: hour,
    endMinute: minute,
    slot,
    label: slotLabel(slot),
  }
}

export function applyServiceDurationToSlot(baseSlot, totalServiceMinutes, slotHours = DEFAULT_SLOT_HOURS) {
  if (!baseSlot) return null
  const minMinutes = getOfferedSlotMinutes(baseSlot, slotHours)
  const serviceMinutes = Math.max(0, Number(totalServiceMinutes) || 0)
  const effectiveMinutes = Math.max(minMinutes, serviceMinutes)
  const startM = slotStartMinutes(baseSlot)
  const endM = startM + effectiveMinutes
  if (endM > 24 * 60) return null
  const endHour = Math.floor(endM / 60)
  const endMinute = endM % 60
  if (endHour > 23 || (endHour === 23 && endMinute > 59)) return null
  return makeBookingSlot(baseSlot.startHour, baseSlot.startMinute ?? 0, endHour, endMinute)
}

function mergeOccupiedIntervals(intervals) {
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

function dynamicBlockIntervals(blocks) {
  const result = []
  for (const block of blocks || []) {
    if (block.is_full_day) return [{ startM: 0, endM: 24 * 60, fullDay: true }]
    if (block.start_hour == null || block.end_hour == null) continue
    result.push({
      startM: Number(block.start_hour) * 60,
      endM: Number(block.end_hour) * 60,
    })
  }
  return result
}

function dynamicBookingIntervals(bookings, slotHours, excludeBookingId) {
  return (bookings || [])
    .filter((b) => b.status !== 'cancelled' && String(b.id) !== String(excludeBookingId ?? ''))
    .map((b) => {
      const slot = bookingRowToSlot(b, slotHours)
      return { startM: slotStartMinutes(slot), endM: slotEndMinutes(slot) }
    })
}

function makeDynamicSlot(startM, endM, baseDurationMinutes) {
  const hour = Math.floor(startM / 60)
  const minute = startM % 60
  const endHour = Math.floor(endM / 60)
  const endMinute = endM % 60
  return makeBookingSlot(hour, minute, endHour, endMinute)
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
      result.push(makeDynamicSlot(cursor, cursor + slotLenM))
      cursor += slotLenM
    } else if (space >= minGapMinutes) {
      result.push(makeDynamicSlot(cursor, cursor + space))
      cursor += space
    } else {
      cursor = gapEnd >= rangeEndM ? rangeEndM : nextStart
    }
  }

  return result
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
  const startM = slotStartMinutes(bookingRowToSlot(row, slotHours))
  const range = (openRanges || []).find((r) => startM >= r.startM && startM < r.endM)
  if (!range) return null
  const nextStart = occupied
    .filter((o) => o.startM > startM)
    .reduce((min, o) => Math.min(min, o.startM), range.endM)
  const gapEnd = Math.min(nextStart, range.endM)
  const space = gapEnd - startM
  if (space >= slotLenM) return makeDynamicSlot(startM, startM + slotLenM)
  if (space >= minGapMinutes) return makeDynamicSlot(startM, startM + space)
  return null
}

export function buildDynamicBookableSlots({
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
  const maxEndM = getMaxEndMinutesForDay({
    dayWindows,
    openHour,
    lastBookingHour,
    slotHours: slot,
  })
  const timelineStartM = dayWindows?.length
    ? Math.min(...normalizeDayWindows(dayWindows).map((w) => toMinutesFromHm(w.start_hour, w.start_minute)))
    : normalizeShopOpenHour(openHour) * 60

  const occupied = mergeOccupiedIntervals([
    ...dynamicBookingIntervals(bookings, slot, excludeBookingId),
    ...dynamicBlockIntervals(blocks),
  ])
  if (occupied.some((o) => o.fullDay)) return []

  const windows = normalizeDayWindows(dayWindows)
  const windowRanges = windows.length
    ? mergeDayWindowRangesForSlotLength(
      windows.map((window) => ({
        startM: toMinutesFromHm(window.start_hour, window.start_minute),
        endM: toMinutesFromHm(window.end_hour, window.end_minute),
      })),
      slot
    )
    : []
  const openRanges = windowRanges.length
    ? windowRanges
    : [{ startM: timelineStartM, endM: maxEndM }]

  const packed = openRanges.flatMap((window) => {
    if (window.endM <= window.startM) return []
    return packDynamicSlotsInRange({
      rangeStartM: window.startM,
      rangeEndM: window.endM,
      occupied,
      slotLenM,
      minGapMinutes,
    })
  })

  const kept = slotFromExcludedBookingStart({
    bookings,
    excludeBookingId,
    openRanges,
    occupied,
    slotLenM,
    minGapMinutes,
    slotHours: slot,
  })
  if (!kept || packed.some((s) => slotKey(s) === slotKey(kept))) {
    return packed
  }
  return [...packed, kept].sort((a, b) => slotStartMinutes(a) - slotStartMinutes(b))
}

export function buildDynamicTimelineSlots(params) {
  const slot = normalizeBookingSlotHours(params.slotHours)
  const booked = (params.bookings || [])
    .filter((b) => b.status !== 'cancelled' && String(b.id) !== String(params.excludeBookingId ?? ''))
    .map((b) => bookingRowToSlot(b, slot))
  const available = buildDynamicBookableSlots(params)
  return {
    booked,
    available,
    all: [...booked, ...available].sort((a, b) => slotStartMinutes(a) - slotStartMinutes(b)),
  }
}

export function isDynamicSlotAvailable(slot, params) {
  const { available } = buildDynamicTimelineSlots(params)
  return available.some((s) => slotKey(s) === slotKey(slot))
}

export function getMaxEndMinutesForDay({ dayWindows = [], openHour = 9, lastBookingHour = 18, slotHours = DEFAULT_SLOT_HOURS }) {
  const windows = normalizeDayWindows(dayWindows)
  if (windows.length) {
    return Math.max(...windows.map((w) => toMinutesFromHm(w.end_hour, w.end_minute)))
  }
  const slot = normalizeBookingSlotHours(slotHours)
  const open = normalizeShopOpenHour(openHour)
  const last = normalizeShopLastBookingHour(lastBookingHour, open, slot)
  return toMinutesFromHm(last + slot, 0)
}

export function getExtendedSlotBlockReason(baseSlot, extendedSlot, params = {}) {
  if (!baseSlot || !extendedSlot) return null
  if (slotStartMinutes(extendedSlot) !== slotStartMinutes(baseSlot)) return null
  if (slotKey(baseSlot) === slotKey(extendedSlot)) return null

  const {
    blocks = [],
    bookings = [],
    excludeBookingId = null,
    dayWindows = [],
    openHour = 9,
    lastBookingHour = 18,
    slotHours = DEFAULT_SLOT_HOURS,
    allowPastClose = false,
  } = params

  if (isSlotBlockedByMinutes(extendedSlot, blocks)) return 'blocked'
  if (hasBookingOverlapForSlot(extendedSlot, bookings, excludeBookingId)) return 'next_booking'

  const maxEnd = getMaxEndMinutesForDay({ dayWindows, openHour, lastBookingHour, slotHours })
  if (!allowPastClose && slotEndMinutes(extendedSlot) > maxEnd) return 'closing_time'

  return null
}

export function canBookExtendedSlot(baseSlot, extendedSlot, params = {}) {
  if (!baseSlot || !extendedSlot) return false
  if (slotStartMinutes(extendedSlot) !== slotStartMinutes(baseSlot)) return false
  if (slotKey(baseSlot) === slotKey(extendedSlot)) return true
  return getExtendedSlotBlockReason(baseSlot, extendedSlot, params) === null
}

export function computeEffectiveBookingSlot(baseSlot, options, optionIds, slotHours, extendEnabled = true) {
  if (!baseSlot) return null
  if (!extendEnabled) return baseSlot
  const totalMinutes = sumOptionDurationMinutes(options, optionIds)
  return applyServiceDurationToSlot(baseSlot, totalMinutes, slotHours) || baseSlot
}

export function bookingRowToSlot(booking, slotHours = DEFAULT_SLOT_HOURS) {
  const slot = normalizeBookingSlotHours(slotHours)
  const startHour = Number(booking.start_hour)
  const startMinute = Number(booking.start_minute ?? 0)
  const endHour = booking.end_hour != null ? Number(booking.end_hour) : startHour + slot
  const endMinute = Number(booking.end_minute ?? 0)
  return makeBookingSlot(startHour, startMinute, endHour, endMinute)
}

function rangesOverlap(startA, endA, startB, endB) {
  return startA < endB && startB < endA
}

function isSlotBlockedByMinutes(slot, blocks) {
  const startM = slotStartMinutes(slot)
  const endM = slotEndMinutes(slot)
  return (blocks || []).some((b) => {
    if (b.is_full_day) return true
    if (b.start_hour == null || b.end_hour == null) return false
    const blockStart = Number(b.start_hour) * 60
    const blockEnd = Number(b.end_hour) * 60
    return rangesOverlap(startM, endM, blockStart, blockEnd)
  })
}

function hasBookingOverlapForSlot(slot, bookings, excludeBookingId, slotHours = DEFAULT_SLOT_HOURS) {
  const startM = slotStartMinutes(slot)
  const endM = slotEndMinutes(slot)
  return (bookings || []).some((b) => {
    if (b.status === 'cancelled') return false
    if (String(b.id) === String(excludeBookingId ?? '')) return false
    const existing = bookingRowToSlot(b, slotHours)
    return rangesOverlap(startM, endM, slotStartMinutes(existing), slotEndMinutes(existing))
  })
}

export function findBookingForSlot(slot, bookings, slotHours = DEFAULT_SLOT_HOURS, excludeBookingId = null) {
  const startM = slotStartMinutes(slot)
  const endM = slotEndMinutes(slot)
  return (bookings || []).find((b) => {
    if (b.status === 'cancelled') return false
    if (String(b.id) === String(excludeBookingId ?? '')) return false
    const existing = bookingRowToSlot(b, slotHours)
    return rangesOverlap(startM, endM, slotStartMinutes(existing), slotEndMinutes(existing))
  }) || null
}

/** 1 รายการที่ตั้งในแอดมิน = 1 คิวจอง (แสดงเวลา ชม:นาที ตรงตามที่ตั้ง) */
export function buildDayWindowSlots({ dayWindows, blocks = [] }) {
  const windows = normalizeDayWindows(dayWindows)
  return windows
    .map((window) => makeBookingSlot(
      window.start_hour,
      window.start_minute,
      window.end_hour,
      window.end_minute,
    ))
    .filter((slot) => !isSlotBlockedByMinutes(slot, blocks))
    .sort((a, b) => slotStartMinutes(a) - slotStartMinutes(b))
}

export function canBookDayWindowSlot(slot, { blocks = [], bookings = [], excludeBookingId = null, slotHours = DEFAULT_SLOT_HOURS }) {
  if (isSlotBlockedByMinutes(slot, blocks)) return false
  if (hasBookingOverlapForSlot(slot, bookings, excludeBookingId, slotHours)) return false
  return true
}

export function getUsedHoursForDayWindows(dayWindows) {
  const used = new Set()
  for (const window of dayWindows || []) {
    const startM = toMinutesFromHm(window.start_hour, window.start_minute ?? 0)
    const endM = toMinutesFromHm(window.end_hour, window.end_minute ?? 0)
    for (let h = 0; h <= 23; h += 1) {
      const hStart = h * 60
      const hEnd = (h + 1) * 60
      if (hStart < endM && hEnd > startM) used.add(h)
    }
  }
  return used
}

function dayWindowOccupiedIntervals(dayWindows) {
  return normalizeDayWindows(dayWindows)
    .map((window) => ({
      startM: toMinutesFromHm(window.start_hour, window.start_minute),
      endM: toMinutesFromHm(window.end_hour, window.end_minute),
    }))
    .filter((i) => i.endM > i.startM)
    .sort((a, b) => a.startM - b.startM)
}

function isMinuteInsideOccupied(minute, intervals) {
  return intervals.some((i) => minute >= i.startM && minute < i.endM)
}

const MAX_DAY_END_MINUTE = 23 * 60 + 59

export function maxEndMinutesForDayHourStart(startM, dayWindows) {
  const start = Number(startM)
  const intervals = dayWindowOccupiedIntervals(dayWindows)
  const next = intervals.find((i) => i.startM > start)
  return next ? next.startM : MAX_DAY_END_MINUTE
}

/** When editing, allow extending end into the next touching slot (cascade) up to just before that slot's end. */
export function maxEndMinutesForDayHourEdit(startM, dayWindowsExceptEditing, { editingId, originalEndM, allWindows }) {
  const baseMax = maxEndMinutesForDayHourStart(startM, dayWindowsExceptEditing)
  if (editingId == null || originalEndM == null) return baseMax

  const sorted = normalizeDayWindows(allWindows || dayWindowsExceptEditing)
    .slice()
    .sort(
      (a, b) =>
        toMinutesFromHm(a.start_hour, a.start_minute)
        - toMinutesFromHm(b.start_hour, b.start_minute),
    )

  const idx = sorted.findIndex((w) => String(w.id) === String(editingId))
  if (idx < 0) return baseMax

  const next = sorted[idx + 1]
  if (!next) return baseMax

  const nextStartM = toMinutesFromHm(next.start_hour, next.start_minute ?? 0)
  const nextEndM = toMinutesFromHm(next.end_hour, next.end_minute ?? 0)
  if (nextStartM === originalEndM && nextEndM > originalEndM) {
    return Math.min(nextEndM - 1, MAX_DAY_END_MINUTE)
  }

  return baseMax
}

export function availableStartMinutesForHour(hour, dayWindows) {
  const intervals = dayWindowOccupiedIntervals(dayWindows)
  const result = []
  const hourStart = Number(hour) * 60
  for (let m = 0; m <= 59; m += 1) {
    const startM = hourStart + m
    if (startM >= MAX_DAY_END_MINUTE) break
    if (!isMinuteInsideOccupied(startM, intervals)) {
      result.push(m)
    }
  }
  return result
}

export function availableStartHoursForDay(dayWindows) {
  const hours = []
  for (let h = 0; h <= 23; h += 1) {
    if (availableStartMinutesForHour(h, dayWindows).length) hours.push(h)
  }
  return hours
}

function normalizeDayWindow(window) {
  if (!window) return null
  const start_hour = Number(window.start_hour)
  const start_minute = Number(window.start_minute ?? 0)
  const end_hour = Number(window.end_hour)
  const end_minute = Number(window.end_minute ?? 0)
  if (
    !Number.isInteger(start_hour)
    || !Number.isInteger(end_hour)
    || !Number.isInteger(start_minute)
    || !Number.isInteger(end_minute)
  ) {
    return null
  }
  return { ...window, start_hour, start_minute, end_hour, end_minute }
}

export function normalizeDayWindows(dayWindows) {
  return (dayWindows || []).map(normalizeDayWindow).filter(Boolean)
}

function isHourWithinDayWindows(hour, slotHours, dayWindows) {
  const slot = normalizeBookingSlotHours(slotHours)
  const slotStartM = hour * 60
  const slotEndM = slotStartM + slot * 60
  return normalizeDayWindows(dayWindows).some((window) => {
    const startM = toMinutesFromHm(window.start_hour, window.start_minute)
    const endM = toMinutesFromHm(window.end_hour, window.end_minute)
    return slotStartM >= startM && slotEndM <= endM
  })
}

function parseExtraWindow(extra, slotHours) {
  if (extra?.start_hour == null || extra?.end_hour == null) return null
  const start = Number(extra.start_hour)
  const end = Number(extra.end_hour)
  const slot = normalizeBookingSlotHours(slotHours)
  if (
    !Number.isInteger(start)
    || !Number.isInteger(end)
    || start < 0
    || end > 24
    || end - start < slot
  ) {
    return null
  }
  return { start, end }
}

function isHourBlocked(hour, blocks) {
  return (blocks || []).some((b) => {
    if (b.is_full_day) return true
    if (b.start_hour == null || b.end_hour == null) return false
    const start = Number(b.start_hour)
    const end = Number(b.end_hour)
    if (!Number.isInteger(start) || !Number.isInteger(end)) return false
    return hour >= start && hour < end
  })
}

function normalizeStartHour(value) {
  if (value == null || value === '') return null
  const hour = Number(value)
  if (!Number.isInteger(hour) || hour < 0 || hour > 22) return null
  return hour
}

function isAllowedBookableHour(hour, openHour, lastBookingHour, extras, dayWindows, slotHours) {
  if (dayWindows?.length) {
    return isHourWithinDayWindows(hour, slotHours, dayWindows)
  }
  const inNormal = hour >= openHour && hour <= lastBookingHour
  if (inNormal) return true
  return isWithinExtraHours(hour, extras)
}

function activeBookings(bookings, excludeBookingId) {
  return (bookings || []).filter(
    (b) =>
      b.status !== 'cancelled'
      && String(b.id) !== String(excludeBookingId ?? '')
      && normalizeStartHour(b.start_hour) != null
  )
}

function hasBookingOverlap(hour, bookings, excludeBookingId, slotHours) {
  const slot = normalizeBookingSlotHours(slotHours)
  const candidate = hourToSlot(hour, slot)
  return hasBookingOverlapForSlot(candidate, bookings, excludeBookingId, slotHours)
}

function isSlotRangeBlockedForBooking(hour, blocks, slotHours) {
  const slot = normalizeBookingSlotHours(slotHours)
  for (let h = hour; h < hour + slot; h += 1) {
    if (isHourBlocked(h, blocks)) return true
  }
  return false
}

export function isWithinExtraHours(hour, extras, slotHours = DEFAULT_SLOT_HOURS) {
  const slot = normalizeBookingSlotHours(slotHours)
  return (extras || []).some((extra) => {
    const win = parseExtraWindow(extra, slot)
    return win != null && hour >= win.start && hour + slot <= win.end
  })
}

function addExtraSlotStarts(starts, { openHour, lastBookingHour, extras, blocks, isSlotsBlockMode, slotHours }) {
  const slot = normalizeBookingSlotHours(slotHours)
  for (const extra of extras || []) {
    const win = parseExtraWindow(extra, slot)
    if (!win) continue
    let h = win.start
    while (h + slot <= win.end) {
      const outsideNormal = h < openHour || h > lastBookingHour
      if (outsideNormal && !isSlotRangeBlockedForBooking(h, blocks, slot)) {
        starts.add(h)
        h += isSlotsBlockMode ? slot : 1
      } else {
        h += 1
      }
    }
  }
}

function buildSlotsBlock({ openHour, lastBookingHour, extras, blocks, bookings, excludeBookingId, slotHours }) {
  const slot = normalizeBookingSlotHours(slotHours)
  const starts = new Set()
  let h = openHour
  while (h <= lastBookingHour) {
    if (!isSlotRangeBlockedForBooking(h, blocks, slot)) {
      starts.add(h)
      h += slot
    } else {
      h += 1
    }
  }
  for (const b of activeBookings(bookings, excludeBookingId)) {
    const start = normalizeStartHour(b.start_hour)
    if (start != null && start >= openHour && start <= lastBookingHour) starts.add(start)
  }
  addExtraSlotStarts(starts, {
    openHour,
    lastBookingHour,
    extras,
    blocks,
    isSlotsBlockMode: true,
    slotHours: slot,
  })
  for (const b of activeBookings(bookings, excludeBookingId)) {
    const start = normalizeStartHour(b.start_hour)
    if (start != null && isWithinExtraHours(start, extras, slot)) starts.add(start)
  }
  return [...starts].sort((a, b) => a - b)
}

export function buildAllSlots({
  openHour,
  lastBookingHour,
  extras = [],
  dayWindows = [],
  blocks = [],
  bookings = [],
  displayMode = 'slots_2h',
  slotHours = DEFAULT_SLOT_HOURS,
  excludeBookingId = null,
}) {
  const slot = normalizeBookingSlotHours(slotHours)
  const windows = normalizeDayWindows(dayWindows)
  if (windows.length) {
    return buildDayWindowSlots({ dayWindows: windows, blocks }).map((s) => s.startHour)
  }

  const normalizedOpen = normalizeShopOpenHour(openHour)
  const normalizedLast = normalizeShopLastBookingHour(lastBookingHour, normalizedOpen, slot)
  const slotParams = {
    openHour: normalizedOpen,
    lastBookingHour: normalizedLast,
    extras,
    blocks,
    bookings,
    excludeBookingId,
    slotHours: slot,
  }

  if (displayMode === 'slots_2h') {
    return buildSlotsBlock(slotParams)
  }

  const result = []
  const seen = new Set()
  for (let h = normalizedOpen; h <= normalizedLast; h += 1) {
    result.push(h)
    seen.add(h)
  }
  for (const extra of extras) {
    const win = parseExtraWindow(extra, slot)
    if (!win) continue
    for (let h = win.start; h + slot <= win.end; h += 1) {
      if (!seen.has(h)) {
        result.push(h)
        seen.add(h)
      }
    }
  }
  return result.sort((a, b) => a - b)
}

export function buildVisibleSlots(params) {
  const slots = buildAllSlots(params)
  if (params.displayMode === 'slots_2h') return slots
  return slots.filter((h) => !isHourBlocked(h, params.blocks))
}

export function canBookSlot(hour, params) {
  const slot = normalizeBookingSlotHours(params.slotHours)
  const openHour = normalizeShopOpenHour(params.openHour)
  const lastBookingHour = normalizeShopLastBookingHour(params.lastBookingHour, openHour, slot)
  const { extras, blocks, bookings, excludeBookingId } = params
  const windows = normalizeDayWindows(params.dayWindows)
  if (!Number.isInteger(hour) || hour < 0 || hour > 22) return false
  if (windows.length) {
    if (!isHourWithinDayWindows(hour, slot, windows)) return false
  } else {
    if (hour < openHour && !isWithinExtraHours(hour, extras, slot)) return false
    if (!isAllowedBookableHour(hour, openHour, lastBookingHour, extras, windows, slot)) return false
  }
  if (hasBookingOverlap(hour, bookings, excludeBookingId, slot)) return false
  if (isSlotRangeBlockedForBooking(hour, blocks, slot)) return false
  return true
}

export function parseSlotKey(key) {
  const m = /^(\d+):(\d+)-(\d+):(\d+)$/.exec(String(key ?? ''))
  if (!m) return null
  return makeBookingSlot(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]))
}

export function shouldUseDynamicCustomDaySlots({ dayWindows, extendByServices, bookings }) {
  const windows = normalizeDayWindows(dayWindows)
  if (!windows.length) return Boolean(extendByServices)
  if (!extendByServices) return false
  return (bookings || []).some((b) => b.status !== 'cancelled')
}

export function buildVisibleBookingSlots(params) {
  const windows = normalizeDayWindows(params.dayWindows)
  const slotHours = normalizeBookingSlotHours(params.slotHours)

  if (windows.length) {
    if (!shouldUseDynamicCustomDaySlots(params)) {
      return buildDayWindowSlots({
        dayWindows: windows,
        blocks: params.blocks || [],
      })
    }
    return buildDynamicTimelineSlots(params).all
  }

  if (params.extendByServices) {
    return buildDynamicTimelineSlots(params).all
  }

  return buildVisibleSlots(params).map((h) => hourToSlot(h, slotHours))
}

export function canBookVisibleSlot(slot, params) {
  if (normalizeDayWindows(params.dayWindows).length) {
    if (!shouldUseDynamicCustomDaySlots(params)) {
      return canBookDayWindowSlot(slot, {
        blocks: params.blocks,
        bookings: params.bookings,
        excludeBookingId: params.excludeBookingId,
        slotHours: params.slotHours,
      })
    }
    return isDynamicSlotAvailable(slot, params)
  }
  if (params.extendByServices) {
    return isDynamicSlotAvailable(slot, params)
  }
  return canBookSlot(slot.startHour, params)
}

export function buildBookableDayWindowSlots(params) {
  const windows = normalizeDayWindows(params.dayWindows)
  if (!windows.length) return []
  return buildDayWindowSlots({ dayWindows: windows, blocks: params.blocks || [] })
    .filter((slot) => canBookDayWindowSlot(slot, {
      blocks: params.blocks,
      bookings: params.bookings,
      excludeBookingId: params.excludeBookingId,
      slotHours: params.slotHours,
    }))
    .sort((a, b) => slotStartMinutes(a) - slotStartMinutes(b))
}

function slotsToSelectOptions(slots, { excludeSlotKey = null, includeSlotKey = null } = {}) {
  let filtered = slots
  if (excludeSlotKey) {
    filtered = filtered.filter((s) => slotKey(s) !== excludeSlotKey)
  }
  const options = filtered.map((s) => ({
    key: slotKey(s),
    hour: s.startHour,
    startMinute: s.startMinute,
    endHour: s.endHour,
    endMinute: s.endMinute,
    slot: s,
    label: slotLabel(s),
  }))
  if (includeSlotKey && !options.some((o) => o.key === includeSlotKey)) {
    const parsed = parseSlotKey(includeSlotKey)
    if (parsed) {
      options.push({
        key: includeSlotKey,
        hour: parsed.startHour,
        startMinute: parsed.startMinute,
        endHour: parsed.endHour,
        endMinute: parsed.endMinute,
        slot: parsed,
        label: slotLabel(parsed),
      })
      options.sort((a, b) => slotStartMinutes(a.slot) - slotStartMinutes(b.slot))
    }
  }
  return options
}

/** Bookable slots for admin/customer select — keeps all bookings in occupancy (no excludeBookingId). */
export function buildBookableSlotSelectSlots(params) {
  const occupancyParams = { ...params, excludeBookingId: null }
  const windows = normalizeDayWindows(occupancyParams.dayWindows)
  const slot = normalizeBookingSlotHours(occupancyParams.slotHours)

  if (windows.length && !shouldUseDynamicCustomDaySlots(occupancyParams)) {
    return buildBookableDayWindowSlots(occupancyParams)
  }
  if (shouldUseDynamicCustomDaySlots(occupancyParams) || occupancyParams.extendByServices) {
    return buildDynamicTimelineSlots(occupancyParams).available
  }

  const hours = buildBookableSlotHours({
    ...occupancyParams,
    slotHours: slot,
    openHour: normalizeShopOpenHour(occupancyParams.openHour),
    lastBookingHour: normalizeShopLastBookingHour(
      occupancyParams.lastBookingHour,
      occupancyParams.openHour,
      slot
    ),
  })
  return hours.map((h) => hourToSlot(h, slot))
}

export function buildBookingSlotSelectOptions(params, { excludeSlotKey = null, includeSlotKey = null } = {}) {
  const slots = buildBookableSlotSelectSlots(params)
  return slotsToSelectOptions(slots, { excludeSlotKey, includeSlotKey })
}

/** Move-to options for an existing booking: its own time is freed first, matching server validation. */
export function buildMoveBookingSlotSelectOptions(params, { movingBookingId = null, excludeSlotKey = null } = {}) {
  const bookings = movingBookingId == null
    ? params.bookings
    : (params.bookings || []).filter((b) => String(b.id) !== String(movingBookingId))
  return buildBookingSlotSelectOptions({ ...params, bookings }, { excludeSlotKey })
}

export function buildBookableSlotHours(params) {
  const slot = normalizeBookingSlotHours(params.slotHours)
  const normalized = {
    ...params,
    slotHours: slot,
    openHour: normalizeShopOpenHour(params.openHour),
    lastBookingHour: normalizeShopLastBookingHour(params.lastBookingHour, params.openHour, slot),
  }
  return buildVisibleSlots(normalized).filter((h) => canBookSlot(h, normalized))
}

export function buildBookingHourSelectOptions(params, options = {}) {
  return buildBookingSlotSelectOptions(params, options)
}
