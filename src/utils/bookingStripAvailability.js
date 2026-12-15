const path = require('path')
const { pathToFileURL } = require('url')
const { getShopHours } = require('./bookingHours')
const { getDayHoursBetween } = require('./bookingDayHours')
const { getBookingSlotHours, normalizeBookingDisplayMode } = require('./bookingSlotHours')
const { getExtendBookingSettings } = require('./extendBookingSettings')
const { getEffectiveBookingMinGapMinutes } = require('./bookingMinGapSettings')
const { getAdvanceSettings, validateBookingDateRange, todayYmdBangkok } = require('./bookingWindow')
const { isShopFeatureOn } = require('./shopFeatureFlags')
const { expireUnpaidBookings } = require('./unpaidExpire')
const { getShopSetting } = require('./shopSettings')

const FE_SLOTS_URL = pathToFileURL(
  path.join(__dirname, '../../../Frontend/src/utils/bookingSlots.js')
).href

let slotsModulePromise

async function getFrontendSlotsModule() {
  if (!slotsModulePromise) slotsModulePromise = import(FE_SLOTS_URL)
  return slotsModulePromise
}

function parseYmd(iso) {
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number)
  return new Date(y, m - 1, d)
}

function toYmd(date) {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function eachYmdInclusive(from, to, visitor) {
  let cursor = parseYmd(from)
  const end = parseYmd(to)
  while (cursor <= end) {
    visitor(toYmd(cursor))
    cursor.setDate(cursor.getDate() + 1)
  }
}

function countDaysInclusive(from, to) {
  let n = 0
  eachYmdInclusive(from, to, () => { n += 1 })
  return n
}

function groupRowsByDate(rows, dateKey) {
  const map = Object.create(null)
  for (const row of rows || []) {
    const key = String(row[dateKey]).slice(0, 10)
    if (!map[key]) map[key] = []
    map[key].push(row)
  }
  return map
}

function buildClosureMap(rows) {
  const map = Object.create(null)
  for (const row of rows || []) {
    const key = String(row.schedule_date).slice(0, 10)
    if (!map[key]) map[key] = { shop: false, staffIds: [] }
    if (!row.staff_id) {
      map[key].shop = true
    } else {
      const sid = String(row.staff_id)
      if (!map[key].staffIds.includes(sid)) map[key].staffIds.push(sid)
    }
  }
  return map
}

function normalizeDayHourRows(rows) {
  return (rows || []).map((row) => ({
    ...row,
    start_hour: Number(row.start_hour),
    start_minute: Number(row.start_minute ?? 0),
    end_hour: Number(row.end_hour),
    end_minute: Number(row.end_minute ?? 0),
  }))
}

function groupDayHoursByDate(rows) {
  const map = Object.create(null)
  for (const row of normalizeDayHourRows(rows)) {
    const key = String(row.schedule_date).slice(0, 10)
    if (!map[key]) map[key] = []
    map[key].push(row)
  }
  return map
}

function isStripClosedDay({ iso, closureMap, blocks, staffId }) {
  if ((blocks || []).some((b) => b.is_full_day)) return true
  const closure = closureMap[iso]
  if (closure?.shop) return true
  if (staffId && closure?.staffIds?.includes(String(staffId))) return true
  return false
}

async function isBookingDayStripStatusEnabled(poolOrClient, shopId) {
  return isShopFeatureOn(poolOrClient, shopId, 'feat_booking_day_strip_status')
}

async function computeStripAvailabilityForRange(poolOrClient, shopId, { from, to, staffId = null } = {}) {
  const fromIso = String(from || '').slice(0, 10)
  const toIso = String(to || '').slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromIso) || !/^\d{4}-\d{2}-\d{2}$/.test(toIso)) {
    const err = new Error('from และ to ต้องเป็น YYYY-MM-DD')
    err.status = 400
    throw err
  }
  if (fromIso > toIso) {
    const err = new Error('from ต้องไม่เกิน to')
    err.status = 400
    throw err
  }
  if (countDaysInclusive(fromIso, toIso) > 120) {
    const err = new Error('ช่วงวันที่ยาวเกินไป (สูงสุด 120 วัน)')
    err.status = 400
    throw err
  }

  const today = todayYmdBangkok()
  const advance = await getAdvanceSettings(poolOrClient, shopId)
  const clampFrom = fromIso < today ? today : fromIso
  const clampTo = toIso > advance.bookUntilDate ? advance.bookUntilDate : toIso
  if (clampFrom > clampTo) return {}

  await expireUnpaidBookings(poolOrClient, shopId)

  const staffFeatureOn = await isShopFeatureOn(poolOrClient, shopId, 'feat_staff')
  const resolvedStaffId = staffFeatureOn && staffId ? String(staffId) : null
  if (staffFeatureOn && !resolvedStaffId) {
    const err = new Error('ต้องระบุ staff_id เมื่อร้านเปิดระบบช่าง')
    err.status = 400
    throw err
  }

  const bookingParams = [shopId, clampFrom, clampTo]
  let staffBookingSql = ''
  if (resolvedStaffId) {
    bookingParams.push(resolvedStaffId)
    staffBookingSql = ` AND staff_id = $${bookingParams.length}`
  }

  const [
    { buildVisibleBookingSlots, canBookVisibleSlot },
    shopHours,
    slotHours,
    displayMap,
    extendSettings,
    minGapMinutes,
    bookingsRes,
    blocksRes,
    extrasRes,
    closuresRes,
    dayHoursRows,
  ] = await Promise.all([
    getFrontendSlotsModule(),
    getShopHours(poolOrClient, shopId),
    getBookingSlotHours(poolOrClient, shopId),
    getShopSetting(poolOrClient, shopId, 'booking_display_mode'),
    getExtendBookingSettings(poolOrClient, shopId),
    getEffectiveBookingMinGapMinutes(poolOrClient, shopId),
    poolOrClient.query(
      `
        SELECT id, booking_date, start_hour, start_minute, end_hour, end_minute, status, staff_id
        FROM bookings
        WHERE shop_id = $1
          AND booking_date BETWEEN $2 AND $3
          AND status != 'cancelled'
          ${staffBookingSql}
        ORDER BY booking_date ASC, start_hour ASC, start_minute ASC
      `,
      bookingParams
    ),
    poolOrClient.query(
      `
        SELECT block_date, start_hour, end_hour, is_full_day
        FROM booking_blocks
        WHERE shop_id = $1 AND block_date BETWEEN $2 AND $3
      `,
      [shopId, clampFrom, clampTo]
    ),
    poolOrClient.query(
      `
        SELECT extra_date, start_hour, end_hour
        FROM booking_extra_hours
        WHERE shop_id = $1 AND extra_date BETWEEN $2 AND $3
      `,
      [shopId, clampFrom, clampTo]
    ),
    poolOrClient.query(
      `
        SELECT schedule_date, staff_id
        FROM booking_day_closures
        WHERE shop_id = $1 AND schedule_date BETWEEN $2 AND $3
      `,
      [shopId, clampFrom, clampTo]
    ),
    getDayHoursBetween(poolOrClient, shopId, clampFrom, clampTo, resolvedStaffId),
  ])

  const displayMode = normalizeBookingDisplayMode(displayMap)
  const bookingsByDate = groupRowsByDate(bookingsRes.rows, 'booking_date')
  const blocksByDate = groupRowsByDate(blocksRes.rows, 'block_date')
  const extrasByDate = groupRowsByDate(extrasRes.rows, 'extra_date')
  const closureMap = buildClosureMap(closuresRes.rows)
  const dayHoursByDate = groupDayHoursByDate(dayHoursRows)

  const days = {}

  eachYmdInclusive(clampFrom, clampTo, (iso) => {
    if (validateBookingDateRange(iso, advance.bookUntilDate, today)) return
    const blocks = blocksByDate[iso] || []
    if (isStripClosedDay({ iso, closureMap, blocks, staffId: resolvedStaffId })) return

    const params = {
      openHour: shopHours.openHour,
      lastBookingHour: shopHours.lastBookingHour,
      extras: extrasByDate[iso] || [],
      dayWindows: dayHoursByDate[iso] || [],
      blocks,
      bookings: bookingsByDate[iso] || [],
      displayMode,
      slotHours,
      extendByServices: extendSettings.enabled,
      minGapMinutes,
    }

    const slots = buildVisibleBookingSlots(params)
    const hasOpen = slots.some((slot) => canBookVisibleSlot(slot, params))
    days[iso] = hasOpen ? 'open' : 'full'
  })

  return days
}

module.exports = {
  isBookingDayStripStatusEnabled,
  computeStripAvailabilityForRange,
}