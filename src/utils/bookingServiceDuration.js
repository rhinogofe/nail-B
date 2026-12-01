const { getDayHoursForDate } = require('./bookingDayHours')
const { getDayClosureError } = require('./bookingDayClosures')
const { getShopHours } = require('./bookingHours')
const { normalizeBookingSlotHours } = require('./bookingSlotHours')
const { getExtendByServicesSetting, getExtendPastCloseSetting } = require('./extendBookingSettings')
const {
  toMinutes,
  normalizeMinute,
  normalizeSlotInput,
  normalizeStartSlotInput,
  matchesDayWindowStart,
  matchesDayWindowSlot,
  resolveStrictSlotFromStart,
} = require('./bookingSlotTimes')
const { sumOptionDurationMinutes } = require('./bookingOptions')

function minutesToHm(totalMinutes) {
  const mins = Math.max(0, Math.floor(Number(totalMinutes)))
  const hour = Math.floor(mins / 60)
  const minute = mins % 60
  if (hour > 23 || (hour === 23 && minute > 59)) return null
  return { hour, minute }
}

function getOfferedSlotMinutes(baseSlot, slotHours = 2) {
  if (baseSlot?.endM > baseSlot?.startM) {
    return baseSlot.endM - baseSlot.startM
  }
  return normalizeBookingSlotHours(slotHours) * 60
}

const MIN_SHORTEN_MINUTES = 15

function formatShortenDuration(minutes) {
  const mins = Math.max(0, Math.floor(Number(minutes) || 0))
  const hours = Math.floor(mins / 60)
  const rem = mins % 60
  if (hours && rem) return `${hours} ชม. ${rem} นาที`
  if (hours) return `${hours} ชม.`
  return `${rem} นาที`
}

function bookingShortenFloorMinutes(extendEnabled, serviceMinutes) {
  const service = Math.max(0, Number(serviceMinutes) || 0)
  if (extendEnabled) return Math.max(MIN_SHORTEN_MINUTES, service)
  return MIN_SHORTEN_MINUTES
}

function resolveShortenedBookingEnd({
  startM,
  currentEndM,
  requestedEndM,
  extendEnabled,
  serviceMinutes = 0,
}) {
  if (![startM, currentEndM, requestedEndM].every((n) => Number.isFinite(n))) {
    return { error: 'ช่วงเวลาไม่ถูกต้อง' }
  }
  if (requestedEndM <= startM) {
    return { error: 'เวลาสิ้นสุดต้องหลังเวลาเริ่ม' }
  }
  if (requestedEndM >= currentEndM) {
    return { error: 'เวลาจบใหม่ต้องสั้นกว่าคิวปัจจุบัน' }
  }
  const floor = bookingShortenFloorMinutes(extendEnabled, serviceMinutes)
  if (requestedEndM - startM < floor) {
    const limit = formatShortenDuration(floor)
    return {
      error: extendEnabled && Math.max(0, Number(serviceMinutes) || 0) > 0
        ? `ย่อได้สั้นสุด ${limit} ตามเวลารวมบริการ`
        : `ย่อได้สั้นสุด ${limit}`,
    }
  }
  return { endM: requestedEndM, minDurationMinutes: floor }
}

function applyServiceDurationToSlot(baseSlot, totalServiceMinutes, slotHours = 2) {
  if (!baseSlot) return null
  const minMinutes = getOfferedSlotMinutes(baseSlot, slotHours)
  const serviceMinutes = Math.max(0, Number(totalServiceMinutes) || 0)
  const effectiveMinutes = Math.max(minMinutes, serviceMinutes)
  const endM = baseSlot.startM + effectiveMinutes
  if (endM > 24 * 60) return null
  const end = minutesToHm(endM)
  if (!end) return null
  return {
    ...baseSlot,
    endHour: end.hour,
    endMinute: end.minute,
    endM,
    serviceDurationMinutes: serviceMinutes,
    effectiveDurationMinutes: effectiveMinutes,
  }
}

async function validateBookingEndWithinDay(poolOrClient, shopId, bookingDate, slot, staffId = null) {
  const allowPastClose = await getExtendPastCloseSetting(poolOrClient, shopId)
  if (allowPastClose) return null

  const dayWindows = await getDayHoursForDate(poolOrClient, shopId, bookingDate, staffId)
  if (dayWindows.length) {
    const maxEnd = Math.max(
      ...dayWindows.map((w) => toMinutes(Number(w.end_hour), normalizeMinute(w.end_minute)))
    )
    if (slot.endM > maxEnd) {
      return 'บริการที่เลือกยาวเกินเวลาเปิดรับวันนี้'
    }
    return null
  }

  const { lastBookingHour, slotHours } = await getShopHours(poolOrClient, shopId)
  const maxEndM = toMinutes(lastBookingHour + normalizeBookingSlotHours(slotHours), 0)
  if (slot.endM > maxEndM) {
    return 'บริการที่เลือกยาวเกินเวลาเปิดรับของร้าน'
  }
  return null
}

async function validateBookingStartSlot(
  poolOrClient,
  shopId,
  bookingDate,
  baseSlot,
  slotHours,
  excludeBookingId = null,
  staffId = null
) {
  const closureError = await getDayClosureError(poolOrClient, shopId, bookingDate, staffId)
  if (closureError) return closureError

  const dayWindows = await getDayHoursForDate(poolOrClient, shopId, bookingDate, staffId)
  const extendEnabled = await getExtendByServicesSetting(poolOrClient, shopId)

  if (dayWindows.length && !extendEnabled) {
    if (!matchesDayWindowStart(baseSlot, dayWindows)) {
      return 'ช่วงเวลานี้ไม่ตรงกับเวลาที่เปิดรับวันนี้'
    }
    return null
  }

  if (extendEnabled && dayWindows.length) {
    const {
      fetchBookingsForDynamicSlots,
      shouldUseDynamicCustomDaySlots,
      validateDynamicBookingStart,
    } = require('./dynamicBookingSlots')
    const bookings = await fetchBookingsForDynamicSlots(poolOrClient, shopId, bookingDate, staffId)
    if (!shouldUseDynamicCustomDaySlots({ dayWindows, extendByServices: true, bookings })) {
      if (!matchesDayWindowStart(baseSlot, dayWindows)) {
        return 'ช่วงเวลานี้ไม่ตรงกับเวลาที่เปิดรับวันนี้'
      }
      return null
    }
    return validateDynamicBookingStart(
      poolOrClient,
      shopId,
      bookingDate,
      baseSlot,
      slotHours,
      excludeBookingId,
      staffId
    )
  }

  if (extendEnabled) {
    const { validateDynamicBookingStart } = require('./dynamicBookingSlots')
    return validateDynamicBookingStart(
      poolOrClient,
      shopId,
      bookingDate,
      baseSlot,
      slotHours,
      excludeBookingId,
      staffId
    )
  }

  if (baseSlot.startMinute !== 0) {
    return 'วันนี้ใช้เวลาเปิด-ปิดปกติ (เต็มชั่วโมง)'
  }

  const { getExtraHoursForDate, isWithinExtraWindow, isWithinNormalHours } = require('./bookingHours')
  const { openHour, lastBookingHour } = await getShopHours(poolOrClient, shopId)
  if (isWithinNormalHours(baseSlot.startHour, openHour, lastBookingHour)) {
    return null
  }
  const extras = await getExtraHoursForDate(poolOrClient, shopId, bookingDate)
  if (isWithinExtraWindow(baseSlot.startHour, normalizeBookingSlotHours(slotHours), extras)) {
    return null
  }
  return `start_hour ต้องอยู่ระหว่าง ${openHour}-${lastBookingHour} หรือในช่วงเปิดเพิ่มของวันนี้`
}

async function finalizeBookingSlotWithServices(
  poolOrClient,
  shopId,
  bookingDate,
  body,
  optionIds,
  excludeBookingId = null,
  staffId = null
) {
  const { getBookingSlotHours } = require('./bookingSlotHours')
  const slotHours = await getBookingSlotHours(poolOrClient, shopId)
  const extendEnabled = await getExtendByServicesSetting(poolOrClient, shopId)

  const baseSlot = normalizeSlotInput(body, slotHours)
  if (!baseSlot) {
    return { error: 'ช่วงเวลาไม่ถูกต้อง' }
  }

  const startError = await validateBookingStartSlot(
    poolOrClient,
    shopId,
    bookingDate,
    baseSlot,
    slotHours,
    excludeBookingId,
    staffId
  )
  if (startError) return { error: startError }

  if (!extendEnabled) {
    const startOnly = normalizeStartSlotInput(body, slotHours)
    if (!startOnly) return { error: 'ช่วงเวลาไม่ถูกต้อง' }

    const dayWindows = await getDayHoursForDate(poolOrClient, shopId, bookingDate, staffId)
    if (dayWindows.length) {
      if (!matchesDayWindowStart(startOnly, dayWindows)) {
        return { error: 'ช่วงเวลานี้ไม่ตรงกับเวลาที่เปิดรับวันนี้' }
      }
    } else if (startOnly.startMinute !== 0) {
      return { error: 'วันนี้ใช้เวลาเปิด-ปิดปกติ (เต็มชั่วโมง)' }
    } else {
      const { validateBookingStartHour } = require('./bookingHours')
      const hourError = await validateBookingStartHour(
        poolOrClient,
        shopId,
        bookingDate,
        startOnly.startHour,
        slotHours,
        staffId
      )
      if (hourError) return { error: hourError }
    }

    const strictSlot = resolveStrictSlotFromStart(startOnly, dayWindows, slotHours)
    if (!strictSlot) {
      return { error: 'ช่วงเวลานี้ไม่ตรงกับเวลาที่เปิดรับวันนี้' }
    }
    return { slot: strictSlot, slotHours, totalServiceMinutes: 0 }
  }

  const totalServiceMinutes = await sumOptionDurationMinutes(poolOrClient, shopId, optionIds)
  const slot = applyServiceDurationToSlot(baseSlot, totalServiceMinutes, slotHours)
  if (!slot) {
    return { error: 'บริการที่เลือกยาวเกินเวลาเปิดรับ' }
  }

  const endError = await validateBookingEndWithinDay(poolOrClient, shopId, bookingDate, slot, staffId)
  if (endError) return { error: endError }

  return { slot, slotHours, totalServiceMinutes }
}

async function finalizeShortenedBookingSlot(
  poolOrClient,
  shopId,
  bookingDate,
  body,
  optionIds,
  existingRow,
  staffId = null
) {
  const { getBookingSlotHours } = require('./bookingSlotHours')
  const slotHours = await getBookingSlotHours(poolOrClient, shopId)
  const extendEnabled = await getExtendByServicesSetting(poolOrClient, shopId)
  const current = normalizeSlotInput(existingRow, slotHours)
  if (!current) return { error: 'ช่วงเวลาไม่ถูกต้อง' }

  const rowDate = String(existingRow.booking_date || '').slice(0, 10)
  if (rowDate && bookingDate && rowDate !== String(bookingDate)) {
    return { error: 'ย่อเวลาใช้ได้เมื่อไม่ย้ายวัน' }
  }

  const startHour = body?.start_hour != null ? Number(body.start_hour) : current.startHour
  const startMinute = body?.start_minute != null ? Number(body.start_minute) : current.startMinute
  if (startHour !== current.startHour || startMinute !== current.startMinute) {
    return { error: 'ย่อเวลาใช้ได้เมื่อไม่ย้ายเวลาเริ่ม' }
  }
  if (body?.end_hour == null) return { error: 'กรุณาเลือกเวลาจบที่ต้องการย่อ' }

  const requested = normalizeSlotInput({
    start_hour: current.startHour,
    start_minute: current.startMinute,
    end_hour: body.end_hour,
    end_minute: body.end_minute ?? 0,
  }, slotHours)
  if (!requested) return { error: 'ช่วงเวลาไม่ถูกต้อง' }

  const totalServiceMinutes = extendEnabled
    ? await sumOptionDurationMinutes(poolOrClient, shopId, optionIds)
    : 0
  const decision = resolveShortenedBookingEnd({
    startM: current.startM,
    currentEndM: current.endM,
    requestedEndM: requested.endM,
    extendEnabled,
    serviceMinutes: totalServiceMinutes,
  })
  if (decision.error) return { error: decision.error }

  const startError = await validateBookingStartSlot(
    poolOrClient,
    shopId,
    bookingDate,
    current,
    slotHours,
    existingRow.id,
    staffId
  )
  if (startError) return { error: startError }

  const end = minutesToHm(decision.endM)
  if (!end) return { error: 'ช่วงเวลาไม่ถูกต้อง' }
  return {
    slot: {
      ...current,
      endHour: end.hour,
      endMinute: end.minute,
      endM: decision.endM,
    },
    slotHours,
    totalServiceMinutes,
  }
}

module.exports = {
  applyServiceDurationToSlot,
  validateBookingStartSlot,
  validateBookingEndWithinDay,
  finalizeBookingSlotWithServices,
  finalizeShortenedBookingSlot,
  resolveShortenedBookingEnd,
  bookingShortenFloorMinutes,
  MIN_SHORTEN_MINUTES,
}
