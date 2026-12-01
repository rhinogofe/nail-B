const { normalizeBookingSlotHours, DEFAULT_SLOT_HOURS } = require('./bookingSlotHours')

const MAX_MINUTES = 23 * 60 + 59
const MIN_GAP_MINUTES = 60

function toMinutes(hour, minute = 0) {
  return Number(hour) * 60 + Number(minute)
}

function normalizeHm(hour, minute = 0) {
  const h = Number(hour)
  const m = Number(minute)
  if (!Number.isInteger(h) || h < 0 || h > 23) return null
  if (!Number.isInteger(m) || m < 0 || m > 59) return null
  return { hour: h, minute: m }
}

function windowToMinutes(window) {
  const start = normalizeHm(window.start_hour, window.start_minute ?? 0)
  const end = normalizeHm(window.end_hour, window.end_minute ?? 0)
  if (!start || !end) return null
  const startM = toMinutes(start.hour, start.minute)
  const endM = toMinutes(end.hour, end.minute)
  if (startM >= endM || endM > MAX_MINUTES) return null
  return { startM, endM, start, end }
}

function windowsOverlap(a, b) {
  const wa = windowToMinutes(a)
  const wb = windowToMinutes(b)
  if (!wa || !wb) return false
  return wa.startM < wb.endM && wb.startM < wa.endM
}

function getUsedHoursForWindows(windows) {
  const used = new Set()
  for (const window of windows || []) {
    const parsed = windowToMinutes(window)
    if (!parsed) continue
    for (let h = 0; h <= 23; h += 1) {
      const hStart = h * 60
      const hEnd = (h + 1) * 60
      if (hStart < parsed.endM && hEnd > parsed.startM) used.add(h)
    }
  }
  return used
}

function minutesToHm(totalMinutes) {
  const mins = Math.max(0, Math.floor(Number(totalMinutes)))
  return { hour: Math.floor(mins / 60), minute: mins % 60 }
}

function buildFullDayHourWindows({
  openHour = 9,
  lastBookingHour = 18,
  slotHours = DEFAULT_SLOT_HOURS,
  minGapMinutes = MIN_GAP_MINUTES,
}) {
  const slot = normalizeBookingSlotHours(slotHours)
  const slotLenM = slot * 60
  const timelineStart = Number(openHour) * 60
  const maxEndM = (Number(lastBookingHour) + slot) * 60
  const result = []
  let cursor = timelineStart

  while (cursor < maxEndM) {
    const space = maxEndM - cursor
    if (space >= slotLenM) {
      const endM = cursor + slotLenM
      const start = minutesToHm(cursor)
      const end = minutesToHm(endM)
      result.push({
        start_hour: start.hour,
        start_minute: start.minute,
        end_hour: end.hour,
        end_minute: end.minute,
      })
      cursor = endM
    } else if (space >= minGapMinutes) {
      const start = minutesToHm(cursor)
      const end = minutesToHm(maxEndM)
      result.push({
        start_hour: start.hour,
        start_minute: start.minute,
        end_hour: end.hour,
        end_minute: end.minute,
      })
      cursor = maxEndM
    } else {
      break
    }
  }

  return result
}

function sortWindowsByStart(windows) {
  return [...(windows || [])].sort((a, b) => {
    const wa = windowToMinutes(a)
    const wb = windowToMinutes(b)
    if (!wa || !wb) return 0
    return wa.startM - wb.startM || wa.endM - wb.endM
  })
}

function computeDayHourCascadeUpdates(windows, editedId, candidate, oldEndM) {
  const sorted = sortWindowsByStart(windows)
  const idx = sorted.findIndex((w) => String(w.id) === String(editedId))
  if (idx < 0) return { error: 'ไม่พบรายการ' }

  const updates = [{
    id: editedId,
    start_hour: candidate.start_hour,
    start_minute: candidate.start_minute,
    end_hour: candidate.end_hour,
    end_minute: candidate.end_minute,
  }]

  const newEndM = toMinutes(candidate.end_hour, candidate.end_minute)
  const next = sorted[idx + 1]
  if (next) {
    const nextParsed = windowToMinutes(next)
    if (nextParsed && nextParsed.startM === oldEndM) {
      if (newEndM >= nextParsed.endM) {
        return { error: 'เวลาสิ้นสุดยาวเกินไป ทับช่วงถัดไป' }
      }
      const start = minutesToHm(newEndM)
      updates.push({
        id: next.id,
        start_hour: start.hour,
        start_minute: start.minute,
        end_hour: next.end_hour,
        end_minute: next.end_minute ?? 0,
      })
    }
  }

  return { updates }
}

function validateDayHourPayload(body, existingWindows, _slotHours = DEFAULT_SLOT_HOURS, excludeId = null, options = {}) {
  const { checkOverlap = true } = options
  const scheduleDate = String(body?.schedule_date || '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(scheduleDate)) {
    return { ok: false, error: 'ต้องระบุ schedule_date (YYYY-MM-DD)' }
  }

  const start = normalizeHm(body.start_hour, body.start_minute ?? 0)
  const end = normalizeHm(body.end_hour, body.end_minute ?? 0)
  if (!start || !end) {
    return { ok: false, error: 'เวลาเริ่ม/สิ้นสุดไม่ถูกต้อง' }
  }

  const startM = toMinutes(start.hour, start.minute)
  const endM = toMinutes(end.hour, end.minute)
  if (startM >= endM) {
    return { ok: false, error: 'เวลาสิ้นสุดต้องหลังเวลาเริ่ม' }
  }
  if (endM > MAX_MINUTES) {
    return { ok: false, error: 'เวลาสิ้นสุดต้องไม่เกิน 23:59' }
  }

  const candidate = {
    start_hour: start.hour,
    start_minute: start.minute,
    end_hour: end.hour,
    end_minute: end.minute,
  }
  if (checkOverlap) {
    for (const existing of existingWindows || []) {
      if (excludeId != null && String(existing.id) === String(excludeId)) continue
      if (windowsOverlap(candidate, existing)) {
        return { ok: false, error: 'ช่วงเวลาทับซ้อนกับรายการที่มีอยู่แล้ว' }
      }
    }
  }

  return {
    ok: true,
    scheduleDate,
    start_hour: start.hour,
    start_minute: start.minute,
    end_hour: end.hour,
    end_minute: end.minute,
  }
}

function normalizeGeneratedDayHourWindows(rawWindows, scheduleDate, slotHours = DEFAULT_SLOT_HOURS) {
  if (!Array.isArray(rawWindows)) {
    return { ok: false, error: 'windows ต้องเป็นรายการช่วงเวลา' }
  }
  const windows = []
  for (const window of rawWindows) {
    const validated = validateDayHourPayload(
      {
        schedule_date: scheduleDate,
        start_hour: window?.start_hour,
        start_minute: window?.start_minute ?? 0,
        end_hour: window?.end_hour,
        end_minute: window?.end_minute ?? 0,
      },
      windows,
      slotHours
    )
    if (!validated.ok) return { ok: false, error: validated.error }
    windows.push({
      start_hour: validated.start_hour,
      start_minute: validated.start_minute,
      end_hour: validated.end_hour,
      end_minute: validated.end_minute,
    })
  }
  if (!windows.length) return { ok: false, error: 'ไม่มีช่วงเวลาให้สร้าง' }
  return { ok: true, windows }
}

function isSlotWithinDayWindows(startHour, startMinute, slotHours, dayWindows) {
  const slot = normalizeBookingSlotHours(slotHours)
  const slotStartM = toMinutes(startHour, startMinute ?? 0)
  const slotEndM = slotStartM + slot * 60
  return (dayWindows || []).some((window) => {
    const parsed = windowToMinutes(window)
    if (!parsed) return false
    return slotStartM >= parsed.startM && slotEndM <= parsed.endM
  })
}

function isHourWithinDayWindows(hour, slotHours, dayWindows) {
  return isSlotWithinDayWindows(hour, 0, slotHours, dayWindows)
}

const DAY_HOUR_COLUMNS = 'id, schedule_date, start_hour, start_minute, end_hour, end_minute, staff_id, created_at'

function normalizeOptionalStaffId(staffId) {
  if (staffId == null || staffId === '') return null
  return staffId
}

async function queryDayHourRows(poolOrClient, shopId, date, staffId) {
  const staffClause = staffId ? 'staff_id = $3' : 'staff_id IS NULL'
  const params = staffId ? [shopId, date, staffId] : [shopId, date]
  const result = await poolOrClient.query(
    `
      SELECT ${DAY_HOUR_COLUMNS}
      FROM booking_day_hours
      WHERE shop_id = $1 AND schedule_date = $2 AND ${staffClause}
      ORDER BY start_hour ASC, start_minute ASC
    `,
    params
  )
  return result.rows
}

/**
 * staffId ไม่ส่ง = เวลาทั้งร้าน (staff_id IS NULL)
 * fallback true (ค่าเริ่มต้น): ช่างมีช่วงของตัวเองใช้ช่วงนั้น ไม่งั้นใช้เวลาทั้งร้าน
 * fallback false: คืนเฉพาะช่วงของช่างคนนั้น (หน้าแอดมิน)
 */
async function getDayHoursForDate(poolOrClient, shopId, date, staffId = null, options = {}) {
  const resolvedStaffId = normalizeOptionalStaffId(staffId)
  const fallback = options.fallback !== false
  if (!resolvedStaffId) {
    return queryDayHourRows(poolOrClient, shopId, date, null)
  }
  const own = await queryDayHourRows(poolOrClient, shopId, date, resolvedStaffId)
  if (own.length || !fallback) return own
  return queryDayHourRows(poolOrClient, shopId, date, null)
}

async function getDayHoursForMonth(poolOrClient, shopId, monthYm, staffId = null) {
  const [y, m] = monthYm.split('-').map(Number)
  if (!y || !m) return []
  const fromDate = new Date(y, m - 1, 1)
  const toDate = new Date(y, m, 0)
  const from = `${fromDate.getFullYear()}-${String(fromDate.getMonth() + 1).padStart(2, '0')}-${String(fromDate.getDate()).padStart(2, '0')}`
  const to = `${toDate.getFullYear()}-${String(toDate.getMonth() + 1).padStart(2, '0')}-${String(toDate.getDate()).padStart(2, '0')}`
  const resolvedStaffId = normalizeOptionalStaffId(staffId)
  const staffClause = resolvedStaffId ? 'staff_id = $4' : 'staff_id IS NULL'
  const params = resolvedStaffId ? [shopId, from, to, resolvedStaffId] : [shopId, from, to]
  const result = await poolOrClient.query(
    `
      SELECT ${DAY_HOUR_COLUMNS}
      FROM booking_day_hours
      WHERE shop_id = $1 AND schedule_date BETWEEN $2 AND $3 AND ${staffClause}
      ORDER BY schedule_date ASC, start_hour ASC, start_minute ASC
    `,
    params
  )
  return result.rows
}

function preferStaffDayHours(rows, staffId) {
  const resolvedStaffId = normalizeOptionalStaffId(staffId)
  if (!resolvedStaffId) return (rows || []).filter((row) => !row.staff_id)
  const byDate = new Map()
  for (const row of rows || []) {
    const date = String(row.schedule_date).slice(0, 10)
    if (!byDate.has(date)) byDate.set(date, [])
    byDate.get(date).push(row)
  }
  const out = []
  for (const list of byDate.values()) {
    const own = list.filter((row) => String(row.staff_id) === String(resolvedStaffId))
    out.push(...(own.length ? own : list.filter((row) => !row.staff_id)))
  }
  return out
}

async function getDayHoursBetween(poolOrClient, shopId, from, to, staffId = null) {
  const result = await poolOrClient.query(
    `
      SELECT id, schedule_date, start_hour, start_minute, end_hour, end_minute, staff_id
      FROM booking_day_hours
      WHERE shop_id = $1 AND schedule_date BETWEEN $2 AND $3
      ORDER BY schedule_date ASC, start_hour ASC, start_minute ASC
    `,
    [shopId, from, to]
  )
  return preferStaffDayHours(result.rows, staffId)
}

module.exports = {
  MAX_MINUTES,
  MIN_GAP_MINUTES,
  toMinutes,
  normalizeHm,
  minutesToHm,
  windowToMinutes,
  windowsOverlap,
  getUsedHoursForWindows,
  buildFullDayHourWindows,
  sortWindowsByStart,
  computeDayHourCascadeUpdates,
  validateDayHourPayload,
  normalizeGeneratedDayHourWindows,
  isHourWithinDayWindows,
  getDayHoursForDate,
  getDayHoursForMonth,
  getDayHoursBetween,
  preferStaffDayHours,
}
