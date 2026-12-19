const { enrichShopUsage } = require('../utils/shopUsageLimit')
const router = require('express').Router()
const auth   = require('../middleware/authMiddleware')
const admin  = require('../middleware/adminMiddleware')
const shopAdminAccess = require('../middleware/shopAdminAccessMiddleware')
const resolveShop = require('../middleware/resolveShop')
const { getPool, withTransaction } = require('../db/pool')
const { getShopSetting, getShopSettings, setShopSetting, setShopSettings } = require('../utils/shopSettings')
const { getAdvanceSettings, setAdvanceSettings } = require('../utils/bookingWindow')
const {
  syncBookingOptions,
  validateOptionIds,
  validateRequiredOptions,
  normalizeOptionIds,
} = require('../utils/bookingOptions')
const { finalizeBookingSlotWithServices, finalizeShortenedBookingSlot } = require('../utils/bookingServiceDuration')
const { resolveShowcaseClip, fetchShowcaseThumbnail, showcaseReferer } = require('../utils/showcaseUrl')
const { validateBookingStartHour, validateBookingSlot, getShopHours } = require('../utils/bookingHours')
const {
  normalizeSlotInput,
  bookingRowToMinutes,
  rangesOverlap,
} = require('../utils/bookingSlotTimes')
const {
  validateDayHourPayload,
  getDayHoursForDate,
  getDayHoursForMonth,
  buildFullDayHourWindows,
  normalizeGeneratedDayHourWindows,
  windowToMinutes,
  computeDayHourCascadeUpdates,
} = require('../utils/bookingDayHours')
const { listDayClosuresForMonth, setDayClosure, getDayClosureStatus } = require('../utils/bookingDayClosures')
const { isShopFeatureOn } = require('../utils/shopFeatureFlags')
const {
  refundMembershipHold,
  deductMembershipCreditsOnComplete,
  completeBookingTotal,
} = require('../utils/membership')
const {
  getBookingSlotHours,
  bookingEndHour,
  normalizeBookingSlotHours,
  normalizeBookingDisplayMode,
  MIN_SLOT_HOURS,
  MAX_SLOT_HOURS,
} = require('../utils/bookingSlotHours')
const { getUiSettings, setUiSettings } = require('../utils/shopUiSettings')
const {
  parseBase64Image,
  saveUiImage,
  deleteStoredUiImage,
  isAllowedKind,
} = require('../utils/shopUiImages')
const crypto = require('crypto')
const { getCouponSettings, setCouponSettings, awardCompletionPoints, listCouponOffers } = require('../utils/couponSettings')
const { overlayShopPoints, setShopPoints, addShopPoints } = require('../utils/shopPoints')
const { getLinePushSettings, setLinePushSettings, enrichShopsWithLinePush, DEFAULT_TEMPLATE: LINE_NOTIFY_DEFAULT_TEMPLATE } = require('../utils/linePushSettings')
const {
  getLineCustomerBotSettings,
  setLineCustomerBotSettings,
  DEFAULT_TEMPLATES: LINE_CUSTOMER_BOT_DEFAULT_TEMPLATES,
  LineCustomerBotValidationError,
} = require('../utils/lineCustomerBotSettings')
const { syncBookingLotteryTicketSafe } = require('../utils/prizeLotteryBookingTickets')
const { isCentralLineBotEnabled } = require('../utils/lineBotMode')
const { notifyShopNewBooking } = require('../utils/bookingLineNotify')
const { notifyAdminNewBookingChat, notifyBookingCancelledChat, notifyBookingPaidChat } = require('../utils/bookingChatNotify')
const {
  getChatNotifySettings,
  setChatNotifySettings,
  DEFAULT_NEW_BOOKING_TEMPLATE,
  DEFAULT_UPCOMING_ADMIN_TEMPLATE,
  DEFAULT_UPCOMING_CUSTOMER_TEMPLATE,
  DEFAULT_CANCEL_ADMIN_TEMPLATE,
  DEFAULT_CANCEL_CUSTOMER_TEMPLATE,
  DEFAULT_PAID_ADMIN_TEMPLATE,
  DEFAULT_PAID_CUSTOMER_TEMPLATE,
  DEFAULT_SLIP_ADMIN_TEMPLATE,
} = require('../utils/chatNotifySettings')
const {
  getUnpaidExpireSettings,
  isBookingExpired,
  expireUnpaidBookings,
  MIN_HOURS,
  MAX_HOURS,
} = require('../utils/unpaidExpire')
const {
  syncShopAdminAssignment,
  attachAdminShopFields,
  resolveAdminAssignmentPermission,
  getUserAdminShopSlug,
  isSuperAdmin: userIsSuperAdmin,
} = require('../utils/shopAdmins')
const { requireChatUserAccess } = require('../utils/chatAccess')
const { emitBookingChanged, emitShopLive, attachShopEventStream } = require('../utils/bookingEvents')
const {
  createChatMessage,
  buildLatestMessagesQuery,
  buildMessagesAfterQuery,
  parseChatAfterCursor,
} = require('../utils/chatMessages')
const {
  ensureSystemChatUser,
  isSystemChatUser,
  SYSTEM_USER_NAME,
  SYSTEM_USER_EMAIL,
} = require('../utils/systemChatUser')
const { deleteChatImagesForConversation, deleteChatImageFile } = require('../utils/chatImages')
const { pushAfterAdminChatMessage } = require('../utils/fcmPush')
const {
  getRegisterShopPin,
  setRegisterShopPin,
  isValidPin,
  normalizeRegisterPhone,
} = require('../utils/registerShopPin')
const {
  getAdminSupportLineUrl,
  setAdminSupportLineUrl,
  isValidSupportLineUrl,
} = require('../utils/adminSupportLine')

router.use(resolveShop)
router.use(auth)
router.use(admin)
router.use(shopAdminAccess)

router.get('/shops', async (req, res) => {
  try {
    const pool = getPool()
    const shopReturn = 'id, slug, name, is_active, created_at, usage_limit_days, usage_started_at'
    if (req.isSuperAdmin) {
      const result = await pool.query(
        `SELECT ${shopReturn}
         FROM shops
         ORDER BY is_active DESC, name ASC`
      )
      const shops = result.rows.map(enrichShopUsage)
      return res.json(await enrichShopsWithLinePush(pool, shops))
    }
    const result = await pool.query(
      `SELECT ${shopReturn}
       FROM shops
       WHERE id = $1
       LIMIT 1`,
      [req.shop.id]
    )
    const shops = result.rows.map(enrichShopUsage)
    res.json(await enrichShopsWithLinePush(pool, shops))
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.patch('/shops/:slug/line-push-enabled', async (req, res) => {
  if (!req.isSuperAdmin) {
    return res.status(403).json({ error: 'เฉพาะแอดมินหลัก (default) เท่านั้น' })
  }
  const slug = String(req.params.slug || '').trim().toLowerCase()
  if (!slug) {
    return res.status(400).json({ error: 'slug ไม่ถูกต้อง' })
  }
  if (typeof req.body?.enabled !== 'boolean') {
    return res.status(400).json({ error: 'ต้องระบุ enabled (true/false)' })
  }
  try {
    const pool = getPool()
    const existing = await pool.query(
      `SELECT id, slug, name FROM shops WHERE slug = $1 LIMIT 1`,
      [slug]
    )
    const shop = existing.rows[0]
    if (!shop) return res.status(404).json({ error: 'ไม่พบสาขา' })

    const settings = await setLinePushSettings(pool, shop.id, { enabled: req.body.enabled })
    const refreshed = await getLinePushSettings(pool, shop.id, { shopSlug: shop.slug })
    const configured = refreshed.uses_own_bot
      ? refreshed.tokenConfigured && refreshed.secretConfigured && Boolean(refreshed.pushToId)
      : refreshed.tokenConfigured && Boolean(refreshed.pushToId)
    res.json({
      success: true,
      slug: shop.slug,
      name: shop.name,
      line_push_enabled: refreshed.pushEnabledFlag,
      line_push_configured: configured,
      line_push_ready: refreshed.pushEnabledFlag && configured,
      line_use_own_bot: refreshed.use_own_bot,
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

function addDaysYmd(ymd, days) {
  const [y, m, d] = ymd.split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  dt.setDate(dt.getDate() + days)
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
}

function normalizePhone(phone) {
  return String(phone || '').replace(/[^\d+]/g, '').trim()
}

async function assertSlotAvailable(client, shopId, bookingDate, slot, excludeId = null, staffId = null) {
  const params = [shopId, bookingDate]
  let excludeClause = ''
  if (excludeId) {
    params.push(excludeId)
    excludeClause = `AND id != $${params.length}`
  }
  let staffClause = ''
  if (staffId) {
    params.push(staffId)
    staffClause = `AND staff_id = $${params.length}`
  }
  const overlap = await client.query(
    `
      SELECT id, start_hour, start_minute, end_hour, end_minute
      FROM bookings
      WHERE shop_id = $1
        AND booking_date = $2
        AND status != 'cancelled'
        ${excludeClause}
        ${staffClause}
    `,
    params
  )
  const slotHours = await getBookingSlotHours(client, shopId)
  const hasOverlap = overlap.rows.some((row) => {
    const existing = bookingRowToMinutes(row, slotHours)
    return rangesOverlap(slot.startM, slot.endM, existing.startM, existing.endM)
  })
  if (hasOverlap) {
    const err = new Error('เวลานี้ทับกับคิวอื่น กรุณาเลือกเวลาใหม่')
    err.status = 409
    err.code = 'SLOT_TAKEN'
    throw err
  }
}

async function assertSlotNotBlocked(client, shopId, bookingDate, slot) {
  const blocked = await client.query(
    `
      SELECT id, start_hour, end_hour, is_full_day
      FROM booking_blocks
      WHERE shop_id = $1
        AND block_date = $2
    `,
    [shopId, bookingDate]
  )
  const isBlocked = blocked.rows.some((row) => {
    if (row.is_full_day) return true
    if (row.start_hour == null || row.end_hour == null) return false
    const blockStart = Number(row.start_hour) * 60
    const blockEnd = Number(row.end_hour) * 60
    return rangesOverlap(slot.startM, slot.endM, blockStart, blockEnd)
  })
  if (isBlocked) {
    const err = new Error('ช่วงเวลานี้ร้านปิดรับคิว')
    err.status = 409
    err.code = 'SLOT_BLOCKED'
    throw err
  }
}

async function resolveBookingSlot(client, shopId, body, fallbackRow = null) {
  const slotHours = await getBookingSlotHours(client, shopId)
  const slot = normalizeSlotInput(
    {
      start_hour: body.start_hour ?? fallbackRow?.start_hour,
      start_minute: body.start_minute ?? fallbackRow?.start_minute ?? 0,
      end_hour: body.end_hour ?? fallbackRow?.end_hour,
      end_minute: body.end_minute ?? fallbackRow?.end_minute ?? 0,
    },
    slotHours
  )
  if (!slot) {
    const err = new Error('ช่วงเวลาไม่ถูกต้อง')
    err.status = 400
    throw err
  }
  return { slot, slotHours }
}

async function fetchAdminBookingWithOptions(client, shopId, bookingId) {
  const result = await client.query(
    `
      SELECT
        b.id,
        b.booking_date,
        b.start_hour,
        b.start_minute,
        b.end_hour,
        b.end_minute,
        b.status,
        b.paid_via,
        b.membership_id,
        b.membership_deposit_credits,
        um.package_name AS membership_package_name,
        um.kind AS membership_kind,
        b.created_at,
        b.completed_at,
        b.total,
        u.id AS user_id,
        u.name AS user_name,
        u.email AS user_email,
        CASE WHEN u.provider = 'phone' THEN u.provider_id ELSE NULL END AS user_phone,
        NULLIF(BTRIM(u.gmail), '') AS user_gmail
      FROM bookings b
      JOIN users u ON u.id = b.user_id
      LEFT JOIN user_memberships um ON um.id = b.membership_id
      WHERE b.id = $1 AND b.shop_id = $2
    `,
    [bookingId, shopId]
  )
  if (!result.rows.length) return null
  const optionsResult = await client.query(
    `
      SELECT n.id, n.option_name, n.price
      FROM booking_nailoptions bn
      JOIN nailoption n ON n.id = bn.nailoption_id
      WHERE bn.booking_id = $1
      ORDER BY n.option_name ASC
    `,
    [bookingId]
  )
  return {
    ...result.rows[0],
    nail_options: optionsResult.rows.map((o) => ({
      id: o.id,
      option_name: o.option_name,
      price: o.price != null ? Number(o.price) : null,
    })),
  }
}

function buildDateRange(startDate, dayCount) {
  const dates = []
  let current = startDate
  for (let i = 0; i < dayCount; i += 1) {
    dates.push(current)
    current = addDaysYmd(current, 1)
  }
  return dates
}

router.get('/bookings/events', (req, res) => {
  attachShopEventStream(req, res, req.shop.id)
})

router.get('/bookings', async (req, res) => {
  const { date, status } = req.query
  const shopId = req.shop.id
  try {
    const pool = getPool()
    await expireUnpaidBookings(pool, shopId)
    const staffId = await resolveDayHoursStaffId(pool, shopId, req.query.staff_id)
    const params = [shopId]
    let where = 'WHERE b.shop_id = $1'

    if (date) {
      params.push(date)
      where += ` AND b.booking_date = $${params.length}`
    }
    if (status) {
      params.push(status)
      where += ` AND b.status = $${params.length}`
    }
    if (staffId) {
      params.push(staffId)
      where += ` AND b.staff_id = $${params.length}`
    }

    const result = await pool.query(
      `
        SELECT
          b.id,
          b.booking_date,
          b.start_hour,
          b.start_minute,
          b.end_hour,
          b.end_minute,
          b.status,
          b.paid_via,
          b.membership_id,
          b.membership_deposit_credits,
          um.package_name AS membership_package_name,
          um.kind AS membership_kind,
          b.created_at,
          b.completed_at,
          b.total,
          u.id         AS user_id,
          u.name       AS user_name,
          u.email      AS user_email,
          CASE WHEN u.provider = 'phone' THEN u.provider_id ELSE NULL END AS user_phone,
          NULLIF(BTRIM(u.gmail), '') AS user_gmail,
          u.avatar_url AS user_avatar,
          COALESCE(sup.total_points, 0) AS total_points,
          st.id        AS staff_id,
          st.name      AS staff_name,
          bps.slip_filename,
          bps.status   AS slip_status
        FROM bookings b
        JOIN users u ON u.id = b.user_id
        LEFT JOIN shop_user_points sup ON sup.user_id = u.id AND sup.shop_id = b.shop_id
        LEFT JOIN staff st ON st.id = b.staff_id
        LEFT JOIN booking_payment_slips bps ON bps.booking_id = b.id
        LEFT JOIN user_memberships um ON um.id = b.membership_id
        ${where}
        ORDER BY b.booking_date ASC, b.start_hour ASC
      `,
      params
    )

    const optionsResult = await pool.query(
      `
        SELECT b.id AS booking_id, n.id AS option_id, n.option_name, n.price
        FROM bookings b
        JOIN booking_nailoptions bn ON bn.booking_id = b.id
        JOIN nailoption n ON n.id = bn.nailoption_id
        ${where}
        ORDER BY b.booking_date ASC, b.start_hour ASC, n.option_name ASC
      `,
      params
    )

    const optionsByBookingId = {}
    for (const row of optionsResult.rows) {
      if (!optionsByBookingId[row.booking_id]) optionsByBookingId[row.booking_id] = []
      optionsByBookingId[row.booking_id].push({
        id: row.option_id,
        option_name: row.option_name,
        price: row.price != null ? Number(row.price) : null,
      })
    }

    const payload = result.rows.map((item) => ({
      ...item,
      slip_filename: item.status === 'awaiting_payment' ? item.slip_filename || null : null,
      slip_status: item.status === 'awaiting_payment' ? item.slip_status || null : null,
      nail_options: optionsByBookingId[item.id] || [],
    }))

    res.json(payload)
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message })
  }
})

router.get('/bookings/calendar-summary', async (req, res) => {
  const { month } = req.query
  if (!month || !/^\d{4}-\d{2}$/.test(String(month))) {
    return res.status(400).json({ error: 'month ต้องเป็น YYYY-MM' })
  }

  try {
    const pool = getPool()
    const shopId = req.shop.id
    const [y, m] = String(month).split('-').map(Number)
    const from = `${month}-01`
    const lastDay = new Date(y, m, 0).getDate()
    const to = `${month}-${String(lastDay).padStart(2, '0')}`

    const staffId = await resolveDayHoursStaffId(pool, shopId, req.query.staff_id)
    const params = [shopId, from, to]
    let staffClause = ''
    if (staffId) {
      params.push(staffId)
      staffClause = ` AND staff_id = $${params.length}`
    }

    const result = await pool.query(
      `
        SELECT
          to_char(booking_date, 'YYYY-MM-DD') AS date,
          COUNT(*) FILTER (WHERE status = 'awaiting_payment')::int AS unpaid_count,
          COUNT(*) FILTER (WHERE status IN ('pending', 'done'))::int AS paid_count,
          COUNT(*) FILTER (WHERE status = 'cancelled')::int AS cancelled_count
        FROM bookings
        WHERE shop_id = $1 AND booking_date BETWEEN $2 AND $3${staffClause}
        GROUP BY booking_date
        ORDER BY date ASC
      `,
      params
    )

    const days = result.rows.map((row) => ({
      date: row.date,
      unpaid_count: row.unpaid_count,
      paid_count: row.paid_count,
      cancelled_count: row.cancelled_count,
    }))

    const month_paid_count = days.reduce((sum, row) => sum + row.paid_count, 0)
    const month_unpaid_count = days.reduce((sum, row) => sum + row.unpaid_count, 0)
    const month_cancelled_count = days.reduce((sum, row) => sum + row.cancelled_count, 0)

    res.json({
      month: String(month),
      days,
      month_paid_count,
      month_unpaid_count,
      month_cancelled_count,
    })
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message })
  }
})

router.get('/revenue/summary', async (req, res) => {
  const { month } = req.query
  if (!month || !/^\d{4}-\d{2}$/.test(String(month))) {
    return res.status(400).json({ error: 'month ต้องเป็น YYYY-MM' })
  }

  try {
    const pool = getPool()
    const shopId = req.shop.id
    const [y, m] = String(month).split('-').map(Number)
    const from = `${month}-01`
    const lastDay = new Date(y, m, 0).getDate()
    const to = `${month}-${String(lastDay).padStart(2, '0')}`

    const prevDate = new Date(y, m - 2, 1)
    const prevMonth = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, '0')}`
    const prevLastDay = new Date(prevDate.getFullYear(), prevDate.getMonth() + 1, 0).getDate()
    const prevFrom = `${prevMonth}-01`
    const prevTo = `${prevMonth}-${String(prevLastDay).padStart(2, '0')}`

    const depositRate = Number(await getShopSetting(pool, shopId, 'deposit_amount')) || 300
    const staffId = await resolveDayHoursStaffId(pool, shopId, req.query.staff_id)
    const monthParams = [shopId, from, to]
    const prevParams = [shopId, prevFrom, prevTo]
    let staffClause = ''
    if (staffId) {
      monthParams.push(staffId)
      prevParams.push(staffId)
      staffClause = ` AND staff_id = $${monthParams.length}`
    }

    const result = await pool.query(
      `
        SELECT
          to_char(booking_date, 'YYYY-MM-DD') AS date,
          COUNT(*) FILTER (WHERE status = 'done')::int AS done_count,
          COUNT(*) FILTER (WHERE status = 'done' AND paid_via = 'membership_visits')::int AS visit_membership_done_count,
          COALESCE(SUM(total) FILTER (WHERE status = 'done' AND total IS NOT NULL), 0)::numeric AS total_amount
        FROM bookings
        WHERE shop_id = $1 AND booking_date BETWEEN $2 AND $3${staffClause}
        GROUP BY booking_date
        ORDER BY date ASC
      `,
      monthParams
    )

    const prevResult = await pool.query(
      `
        SELECT
          COUNT(*) FILTER (WHERE status = 'done')::int AS done_count,
          COUNT(*) FILTER (WHERE status = 'done' AND paid_via = 'membership_visits')::int AS visit_membership_done_count,
          COALESCE(SUM(total) FILTER (WHERE status = 'done' AND total IS NOT NULL), 0)::numeric AS total_amount
        FROM bookings
        WHERE shop_id = $1 AND booking_date BETWEEN $2 AND $3${staffClause}
      `,
      prevParams
    )

    const membershipParams = [shopId, from, to]
    const prevMembershipParams = [shopId, prevFrom, prevTo]
    const membershipSql = `
      SELECT
        to_char(created_at AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD') AS date,
        COUNT(*) FILTER (WHERE COALESCE(price, 0) > 0)::int AS membership_count,
        COALESCE(SUM(price) FILTER (WHERE COALESCE(price, 0) > 0), 0)::numeric AS membership_amount
      FROM user_memberships
      WHERE shop_id = $1
        AND status = 'active'
        AND (created_at AT TIME ZONE 'Asia/Bangkok')::date BETWEEN $2::date AND $3::date
      GROUP BY 1
    `
    const [membershipResult, prevMembershipResult] = await Promise.all([
      pool.query(membershipSql, membershipParams),
      pool.query(
        `
          SELECT
            COUNT(*) FILTER (WHERE COALESCE(price, 0) > 0)::int AS membership_count,
            COALESCE(SUM(price) FILTER (WHERE COALESCE(price, 0) > 0), 0)::numeric AS membership_amount
          FROM user_memberships
          WHERE shop_id = $1
            AND status = 'active'
            AND (created_at AT TIME ZONE 'Asia/Bangkok')::date BETWEEN $2::date AND $3::date
        `,
        prevMembershipParams
      ),
    ])

    const membershipByDate = new Map(
      membershipResult.rows.map((row) => [
        row.date,
        {
          membership_count: Number(row.membership_count) || 0,
          membership_amount: Number(row.membership_amount) || 0,
        },
      ])
    )

    const dayMap = new Map()
    for (const row of result.rows) {
      const doneCount = Number(row.done_count) || 0
      const visitDone = Number(row.visit_membership_done_count) || 0
      const depositCount = Math.max(0, doneCount - visitDone)
      dayMap.set(row.date, {
        date: row.date,
        done_count: doneCount,
        deposit_count: depositCount,
        deposit_amount: depositCount * depositRate,
        total_amount: Number(row.total_amount) || 0,
        membership_count: 0,
        membership_amount: 0,
      })
    }
    for (const [date, mem] of membershipByDate) {
      const cur = dayMap.get(date) || {
        date,
        done_count: 0,
        deposit_count: 0,
        deposit_amount: 0,
        total_amount: 0,
        membership_count: 0,
        membership_amount: 0,
      }
      cur.membership_count = mem.membership_count
      cur.membership_amount = mem.membership_amount
      dayMap.set(date, cur)
    }
    const days = [...dayMap.values()].sort((a, b) => a.date.localeCompare(b.date))

    const month_deposit_total = days.reduce((sum, row) => sum + row.deposit_amount, 0)
    const month_deposit_count = days.reduce((sum, row) => sum + row.deposit_count, 0)
    const month_total = days.reduce((sum, row) => sum + row.total_amount, 0)
    const month_done_count = days.reduce((sum, row) => sum + row.done_count, 0)
    const month_membership_total = days.reduce((sum, row) => sum + row.membership_amount, 0)
    const month_membership_count = days.reduce((sum, row) => sum + row.membership_count, 0)

    const prevRow = prevResult.rows[0] || {}
    const prevVisitDone = Number(prevRow.visit_membership_done_count) || 0
    const prev_month_done_count = Number(prevRow.done_count) || 0
    const prev_month_deposit_count = Math.max(0, prev_month_done_count - prevVisitDone)
    const prev_month_total = Number(prevRow.total_amount) || 0
    const prev_month_deposit_total = prev_month_deposit_count * depositRate
    const prevMem = prevMembershipResult.rows[0] || {}
    const prev_month_membership_total = Number(prevMem.membership_amount) || 0
    const prev_month_membership_count = Number(prevMem.membership_count) || 0

    function pctChange(current, previous) {
      if (previous === 0) return current === 0 ? 0 : null
      return ((current - previous) / previous) * 100
    }

    res.json({
      month: String(month),
      prev_month: prevMonth,
      deposit_rate: depositRate,
      days,
      month_deposit_total,
      month_deposit_count,
      month_total,
      month_done_count,
      month_membership_total,
      month_membership_count,
      prev_month_deposit_total,
      prev_month_total,
      prev_month_done_count,
      prev_month_membership_total,
      prev_month_membership_count,
      deposit_change_pct: pctChange(month_deposit_total, prev_month_deposit_total),
      total_change_pct: pctChange(month_total, prev_month_total),
      membership_change_pct: pctChange(month_membership_total, prev_month_membership_total),
    })
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message })
  }
})

router.post('/bookings', async (req, res) => {
  const { user_id, booking_date, start_hour, nailoption_ids, status: reqStatus, total, staff_id } = req.body
  if (!user_id || !booking_date || start_hour == null) {
    return res.status(400).json({ error: 'ต้องระบุ user_id, booking_date และ start_hour' })
  }
  if (!Array.isArray(nailoption_ids) || nailoption_ids.length === 0) {
    return res.status(400).json({ error: 'กรุณาเลือกบริการอย่างน้อย 1 รายการ' })
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(booking_date))) {
    return res.status(400).json({ error: 'รูปแบบวันที่ไม่ถูกต้อง' })
  }

  const allowedStatuses = ['awaiting_payment', 'pending', 'done']
  const status = allowedStatuses.includes(reqStatus) ? reqStatus : 'pending'
  const startHourNum = Number(start_hour)
  if (!Number.isInteger(startHourNum)) {
    return res.status(400).json({ error: 'start_hour ไม่ถูกต้อง' })
  }

  const totalProvided = total !== undefined && total !== null && total !== ''
  const totalNum = totalProvided ? Number(total) : null
  if (status === 'done' && (!totalProvided || !Number.isFinite(totalNum) || totalNum < 0)) {
    return res.status(400).json({ error: 'สถานะทำเสร็จแล้วต้องระบุยอดเงิน' })
  }
  if (totalProvided && (!Number.isFinite(totalNum) || totalNum < 0)) {
    return res.status(400).json({ error: 'ยอดเงินไม่ถูกต้อง' })
  }

  try {
    const pool = getPool()
    const shopId = req.shop.id

    const staffFeatureOn = await isShopFeatureOn(pool, shopId, 'feat_staff')
    const activeStaff = await pool.query(
      `SELECT COUNT(*)::int AS n FROM staff WHERE shop_id = $1 AND is_active = true`,
      [shopId]
    )
    let resolvedStaffId = null
    if (staffFeatureOn && activeStaff.rows[0].n > 0) {
      if (!staff_id) return res.status(400).json({ error: 'กรุณาเลือกช่าง' })
      const staffRow = await pool.query(
        `SELECT id FROM staff WHERE id = $1 AND shop_id = $2 AND is_active = true LIMIT 1`,
        [staff_id, shopId]
      )
      if (!staffRow.rows.length) return res.status(400).json({ error: 'ไม่พบช่างหรือช่างปิดรับคิว' })
      resolvedStaffId = staffRow.rows[0].id
    }

    const slotHours = await getBookingSlotHours(pool, shopId)
    const slotError = await validateBookingSlot(
      pool, shopId, booking_date, req.body, slotHours, null, resolvedStaffId
    )
    if (slotError) {
      return res.status(400).json({ error: slotError })
    }

    const optionIds = normalizeOptionIds(nailoption_ids)
    if (!optionIds.length) {
      return res.status(400).json({ error: 'กรุณาเลือกบริการอย่างน้อย 1 รายการ' })
    }

    const booking = await withTransaction(async (client) => {
      const userRes = await client.query(`SELECT id FROM users WHERE id = $1`, [user_id])
      if (!userRes.rows.length) {
        const err = new Error('ไม่พบผู้ใช้')
        err.status = 404
        throw err
      }

      const isValidOptions = await validateOptionIds(client, shopId, optionIds, null)
      if (!isValidOptions) {
        const err = new Error('รายการบริการที่เลือกไม่ถูกต้อง')
        err.status = 400
        throw err
      }
      const requiredError = await validateRequiredOptions(client, shopId, optionIds, booking_date)
      if (requiredError) {
        const err = new Error(requiredError)
        err.status = 400
        throw err
      }

      const finalized = await finalizeBookingSlotWithServices(
        client,
        shopId,
        booking_date,
        req.body,
        optionIds,
        null,
        resolvedStaffId
      )
      if (finalized.error) {
        const err = new Error(finalized.error)
        err.status = 400
        throw err
      }
      const slot = finalized.slot
      await assertSlotNotBlocked(client, shopId, booking_date, slot)
      await assertSlotAvailable(client, shopId, booking_date, slot, null, resolvedStaffId)

      const completedAt = status === 'done' ? new Date() : null
      const bookingTotal = totalProvided ? totalNum : null

      const inserted = await client.query(
        `
          INSERT INTO bookings (
            shop_id, user_id, booking_date,
            start_hour, start_minute, end_hour, end_minute,
            status, total, completed_at, staff_id
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
          RETURNING id
        `,
        [
          shopId,
          user_id,
          booking_date,
          slot.startHour,
          slot.startMinute,
          slot.endHour,
          slot.endMinute,
          status,
          bookingTotal,
          completedAt,
          resolvedStaffId,
        ]
      )
      const bookingId = inserted.rows[0].id

      await syncBookingOptions(client, bookingId, optionIds)

      let awardedPoints = 0
      if (status === 'done') {
        const couponSettings = await getCouponSettings(client, shopId)
        let completionOverride = undefined
        if (couponSettings.manualCompletionPoints) {
          if (!Object.prototype.hasOwnProperty.call(req.body || {}, 'completion_points')) {
            const err = new Error('กรุณาระบุแต้มที่ให้ลูกค้า')
            err.status = 400
            throw err
          }
          const manualPoints = Number(req.body.completion_points)
          if (!Number.isInteger(manualPoints) || manualPoints < 0) {
            const err = new Error('แต้มต้องเป็นจำนวนเต็มที่ไม่ติดลบ')
            err.status = 400
            throw err
          }
          completionOverride = manualPoints
        }
        awardedPoints = await awardCompletionPoints(client, shopId, user_id, bookingId, completionOverride)
      }

      return { booking: await fetchAdminBookingWithOptions(client, shopId, bookingId), awardedPoints }
    })

    await syncBookingLotteryTicketSafe(getPool(), shopId, booking.booking.id)

    const doneMsg =
      booking.awardedPoints > 0
        ? `บันทึกคิวย้อนหลังแล้ว (+${booking.awardedPoints} แต้ม)`
        : 'บันทึกคิวย้อนหลังแล้ว'
    res.status(201).json({
      success: true,
      message: status === 'done' ? doneMsg : 'เพิ่มคิวแล้ว',
      booking: booking.booking,
    })
    notifyShopNewBooking(getPool(), shopId, booking.booking.id).catch(() => null)
    if (status !== 'done') {
      notifyAdminNewBookingChat(getPool(), shopId, booking.booking.id).catch(() => null)
    }
    emitBookingChanged(shopId, {
      type: 'created',
      booking_id: booking.booking.id,
      booking_date,
    })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    if (err.code === '23505') {
      return res.status(409).json({ error: 'เวลานี้ถูกจองแล้ว กรุณาเลือกเวลาอื่น' })
    }
    res.status(500).json({ error: err.message })
  }
})

router.patch('/bookings/:id/restore', async (req, res) => {
  const targetStatus = req.body?.status === 'pending' ? 'pending' : 'awaiting_payment'
  const shopId = req.shop.id
  let restoredDate = null

  const hasStartHour = Object.prototype.hasOwnProperty.call(req.body || {}, 'start_hour')
  const hasBookingDate = Object.prototype.hasOwnProperty.call(req.body || {}, 'booking_date')
  if (hasStartHour && !Number.isInteger(Number(req.body.start_hour))) {
    return res.status(400).json({ error: 'start_hour ไม่ถูกต้อง' })
  }
  if (hasBookingDate && !/^\d{4}-\d{2}-\d{2}$/.test(String(req.body.booking_date))) {
    return res.status(400).json({ error: 'รูปแบบวันที่ไม่ถูกต้อง' })
  }

  try {
    await withTransaction(async (client) => {
      const existing = await client.query(
        `SELECT id, booking_date, start_hour, start_minute, end_hour, end_minute, status, staff_id FROM bookings WHERE id = $1 AND shop_id = $2 FOR UPDATE`,
        [req.params.id, shopId]
      )
      if (!existing.rows.length || existing.rows[0].status !== 'cancelled') {
        const err = new Error('ไม่พบคิวที่ยกเลิกแล้ว')
        err.status = 404
        throw err
      }

      const row = existing.rows[0]
      restoredDate = String(row.booking_date).slice(0, 10)
      const moving = hasStartHour || hasBookingDate
      const targetDate = hasBookingDate ? String(req.body.booking_date) : restoredDate

      let slot
      if (moving) {
        const optionRes = await client.query(
          `SELECT nailoption_id FROM booking_nailoptions WHERE booking_id = $1`,
          [row.id]
        )
        const optionIds = optionRes.rows.map((r) => r.nailoption_id)
        const slotHours = await getBookingSlotHours(client, shopId)
        const slotBody = {
          start_hour: hasStartHour ? req.body.start_hour : row.start_hour,
          start_minute: req.body.start_minute ?? (hasStartHour ? 0 : (row.start_minute ?? 0)),
        }
        const slotError = await validateBookingSlot(client, shopId, targetDate, slotBody, slotHours, row.id, row.staff_id)
        if (slotError) {
          const err = new Error(slotError)
          err.status = 400
          throw err
        }
        const finalized = await finalizeBookingSlotWithServices(
          client,
          shopId,
          targetDate,
          slotBody,
          optionIds,
          row.id,
          row.staff_id
        )
        if (finalized.error) {
          const err = new Error(finalized.error)
          err.status = 400
          throw err
        }
        slot = finalized.slot
        restoredDate = targetDate
      } else {
        const resolved = await resolveBookingSlot(client, shopId, {}, row)
        slot = resolved.slot
      }

      await assertSlotNotBlocked(client, shopId, targetDate, slot)
      await assertSlotAvailable(client, shopId, targetDate, slot, row.id, row.staff_id)

      if (moving) {
        await client.query(
          `
            UPDATE bookings
            SET
              status = $1,
              booking_date = $2,
              start_hour = $3,
              start_minute = $4,
              end_hour = $5,
              end_minute = $6,
              completed_at = NULL,
              created_at = CASE WHEN $1 = 'awaiting_payment' THEN NOW() ELSE created_at END
            WHERE id = $7 AND shop_id = $8 AND status = 'cancelled'
          `,
          [
            targetStatus,
            targetDate,
            slot.startHour,
            slot.startMinute,
            slot.endHour,
            slot.endMinute,
            row.id,
            shopId,
          ]
        )
      } else {
        await client.query(
          `
            UPDATE bookings
            SET
              status = $1,
              completed_at = NULL,
              created_at = CASE WHEN $1 = 'awaiting_payment' THEN NOW() ELSE created_at END
            WHERE id = $2 AND shop_id = $3 AND status = 'cancelled'
          `,
          [targetStatus, row.id, shopId]
        )
      }

      if (targetStatus === 'awaiting_payment') {
        const { deletePaymentSlipByBookingId } = require('../utils/bookingPaymentSlips')
        await deletePaymentSlipByBookingId(client, row.id)
      }
    })

    await syncBookingLotteryTicketSafe(getPool(), shopId, req.params.id)

    const message =
      targetStatus === 'pending'
        ? 'คืนสถานะจองแล้ว (ชำระแล้ว / รอให้บริการ)'
        : 'คืนสถานะจองแล้ว (รอชำระเงิน · เริ่มนับเวลาชำระใหม่)'

    res.json({ success: true, message })
    emitBookingChanged(shopId, {
      type: 'restored',
      booking_id: req.params.id,
      booking_date: restoredDate,
    })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message, code: err.code })
    res.status(500).json({ error: err.message })
  }
})

router.patch('/bookings/:id/cancel-unpaid', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const result = await pool.query(
      `
        UPDATE bookings
        SET status = 'cancelled'
        WHERE id = $1
          AND shop_id = $2
          AND status = 'awaiting_payment'
        RETURNING id, booking_date
      `,
      [req.params.id, shopId]
    )

    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'ไม่พบคิวที่รอชำระเงินให้ยกเลิก' })
    }

    const { deletePaymentSlipByBookingId } = require('../utils/bookingPaymentSlips')
    await deletePaymentSlipByBookingId(pool, req.params.id)

    res.json({ success: true, message: 'ยกเลิกคิวที่ยังไม่ชำระเงินแล้ว' })
    const row = result.rows[0]
    emitBookingChanged(shopId, {
      type: 'cancelled',
      booking_id: row.id,
      booking_date: row.booking_date,
    })
    notifyBookingCancelledChat(pool, shopId, req.params.id).catch(() => null)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.patch('/bookings/:id/cancel-paid', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const result = await withTransaction(async (client) => {
      const found = await client.query(
        `
          SELECT id, shop_id, booking_date, paid_via, membership_id, membership_deposit_credits
          FROM bookings
          WHERE id = $1 AND shop_id = $2 AND status = 'pending'
          FOR UPDATE
        `,
        [req.params.id, shopId]
      )
      const row = found.rows[0]
      if (!row) return null
      await refundMembershipHold(client, row)
      await client.query(
        `UPDATE bookings SET status = 'cancelled' WHERE id = $1 AND shop_id = $2`,
        [row.id, shopId]
      )
      return row
    })

    if (!result) {
      return res.status(404).json({ error: 'ไม่พบคิวที่ชำระแล้วให้ยกเลิก' })
    }

    const { deletePaymentSlipByBookingId } = require('../utils/bookingPaymentSlips')
    await deletePaymentSlipByBookingId(pool, req.params.id)
    await syncBookingLotteryTicketSafe(pool, shopId, req.params.id)

    res.json({
      success: true,
      message: 'ยกเลิกคิวชำระแล้วแล้ว ช่วงเวลานี้ว่างให้จองใหม่ได้',
    })
    emitBookingChanged(shopId, {
      type: 'cancelled',
      booking_id: result.id,
      booking_date: result.booking_date,
    })
    notifyBookingCancelledChat(pool, shopId, req.params.id).catch(() => null)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.delete('/bookings/:id', async (req, res) => {
  const shopId = req.shop.id
  let deletedDate = null
  try {
    await withTransaction(async (client) => {
      const bookingRes = await client.query(
        `SELECT id, status, booking_date FROM bookings WHERE id = $1 AND shop_id = $2`,
        [req.params.id, shopId]
      )
      if (!bookingRes.rows.length) {
        const err = new Error('ไม่พบรายการจอง')
        err.status = 404
        throw err
      }
      if (bookingRes.rows[0].status !== 'cancelled') {
        const err = new Error('ลบได้เฉพาะคิวที่ยกเลิกแล้ว')
        err.status = 400
        throw err
      }
      deletedDate = String(bookingRes.rows[0].booking_date).slice(0, 10)
      const { deletePaymentSlipByBookingId } = require('../utils/bookingPaymentSlips')
      await deletePaymentSlipByBookingId(client, req.params.id)
      await client.query(`DELETE FROM point_logs WHERE booking_id = $1`, [req.params.id])
      const result = await client.query(
        `DELETE FROM bookings WHERE id = $1 AND shop_id = $2 AND status = 'cancelled'`,
        [req.params.id, shopId]
      )
      if (result.rowCount === 0) {
        const err = new Error('ไม่พบรายการจอง')
        err.status = 404
        throw err
      }
    })
    res.json({ success: true, message: 'ลบรายการจองแล้ว' })
    emitBookingChanged(shopId, {
      type: 'deleted',
      booking_id: req.params.id,
      booking_date: deletedDate,
    })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.get('/blocks', async (req, res) => {
  const month = req.query.month || new Date().toISOString().slice(0, 7)
  const [y, m] = month.split('-').map(Number)
  if (!y || !m) return res.status(400).json({ error: 'month ต้องเป็น YYYY-MM' })

  const fromDate = new Date(y, m - 1, 1)
  const toDate = new Date(y, m, 0)
  const from = `${fromDate.getFullYear()}-${String(fromDate.getMonth() + 1).padStart(2, '0')}-${String(fromDate.getDate()).padStart(2, '0')}`
  const to = `${toDate.getFullYear()}-${String(toDate.getMonth() + 1).padStart(2, '0')}-${String(toDate.getDate()).padStart(2, '0')}`

  try {
    const pool = getPool()
    const shopId = req.shop.id
    const result = await pool.query(
      `
        SELECT id, block_date, start_hour, end_hour, is_full_day, note, created_at
        FROM booking_blocks
        WHERE shop_id = $1 AND block_date BETWEEN $2 AND $3
        ORDER BY block_date ASC, is_full_day DESC, start_hour ASC
      `,
      [shopId, from, to]
    )
    res.json(result.rows)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.post('/blocks', async (req, res) => {
  const { block_date, is_full_day, start_hour, end_hour, note } = req.body
  if (!block_date) return res.status(400).json({ error: 'ต้องระบุ block_date' })
  if (!is_full_day) {
    if (start_hour == null || end_hour == null) {
      return res.status(400).json({ error: 'ต้องระบุ start_hour และ end_hour' })
    }
    if (start_hour < 0 || end_hour > 24 || end_hour <= start_hour) {
      return res.status(400).json({ error: 'ช่วงเวลาปิดไม่ถูกต้อง' })
    }
  }

  try {
    const pool = getPool()
    const shopId = req.shop.id
    const result = await pool.query(
      `
        INSERT INTO booking_blocks (shop_id, block_date, start_hour, end_hour, is_full_day, note)
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id, block_date, start_hour, end_hour, is_full_day, note, created_at
      `,
      [
        shopId,
        block_date,
        is_full_day ? null : start_hour,
        is_full_day ? null : end_hour,
        Boolean(is_full_day),
        note || null,
      ]
    )
    emitShopLive(shopId, 'schedule', { booking_date: block_date })
    res.status(201).json({ success: true, block: result.rows[0] })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.post('/blocks/bulk', async (req, res) => {
  const { start_date, days, is_full_day, start_hour, end_hour, note } = req.body
  const dayCount = Number(days)

  if (!start_date) return res.status(400).json({ error: 'ต้องระบุ start_date' })
  if (!Number.isInteger(dayCount) || dayCount < 1 || dayCount > 90) {
    return res.status(400).json({ error: 'days ต้องอยู่ระหว่าง 1-90' })
  }
  if (!is_full_day) {
    if (start_hour == null || end_hour == null) {
      return res.status(400).json({ error: 'ต้องระบุ start_hour และ end_hour' })
    }
    if (start_hour < 0 || end_hour > 24 || end_hour <= start_hour) {
      return res.status(400).json({ error: 'ช่วงเวลาปิดไม่ถูกต้อง' })
    }
  }

  const dates = buildDateRange(start_date, dayCount)
  const fullDay = Boolean(is_full_day)
  const startH = fullDay ? null : start_hour
  const endH = fullDay ? null : end_hour
  const blockNote = note || null

  try {
    const shopId = req.shop.id
    const result = await withTransaction(async (client) => {
      let created = 0
      let skipped = 0

      for (const blockDate of dates) {
        if (fullDay) {
          const exists = await client.query(
            `SELECT 1 FROM booking_blocks WHERE shop_id = $1 AND block_date = $2 AND is_full_day = true LIMIT 1`,
            [shopId, blockDate]
          )
          if (exists.rows.length > 0) {
            skipped += 1
            continue
          }
        } else {
          const exists = await client.query(
            `
              SELECT 1 FROM booking_blocks
              WHERE shop_id = $1
                AND block_date = $2
                AND (
                  is_full_day = true
                  OR (is_full_day = false AND start_hour = $3 AND end_hour = $4)
                )
              LIMIT 1
            `,
            [shopId, blockDate, startH, endH]
          )
          if (exists.rows.length > 0) {
            skipped += 1
            continue
          }
        }

        await client.query(
          `
            INSERT INTO booking_blocks (shop_id, block_date, start_hour, end_hour, is_full_day, note)
            VALUES ($1, $2, $3, $4, $5, $6)
          `,
          [shopId, blockDate, startH, endH, fullDay, blockNote]
        )
        created += 1
      }

      return { created, skipped, total: dates.length, end_date: dates[dates.length - 1] }
    })

    const skipHint = fullDay ? 'วันที่ปิดทั้งวันอยู่แล้ว' : 'วันที่มีช่วงเวลานี้หรือปิดทั้งวันอยู่แล้ว'
    emitShopLive(shopId, 'schedule')
    res.status(201).json({
      success: true,
      message: `ปิดรับคิวแล้ว ${result.created} วัน (ข้าม ${result.skipped} วัน — ${skipHint})`,
      ...result,
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.delete('/blocks/:id', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const result = await pool.query(
      `DELETE FROM booking_blocks WHERE id = $1 AND shop_id = $2`,
      [req.params.id, shopId]
    )

    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'ไม่พบรายการปิดวันเวลา' })
    }
    emitShopLive(shopId, 'schedule')
    res.json({ success: true })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/extra-hours', async (req, res) => {
  const month = req.query.month || new Date().toISOString().slice(0, 7)
  const [y, m] = month.split('-').map(Number)
  if (!y || !m) return res.status(400).json({ error: 'month ต้องเป็น YYYY-MM' })

  const fromDate = new Date(y, m - 1, 1)
  const toDate = new Date(y, m, 0)
  const from = `${fromDate.getFullYear()}-${String(fromDate.getMonth() + 1).padStart(2, '0')}-${String(fromDate.getDate()).padStart(2, '0')}`
  const to = `${toDate.getFullYear()}-${String(toDate.getMonth() + 1).padStart(2, '0')}-${String(toDate.getDate()).padStart(2, '0')}`

  try {
    const pool = getPool()
    const shopId = req.shop.id
    const result = await pool.query(
      `
        SELECT id, extra_date, start_hour, end_hour, note, created_at
        FROM booking_extra_hours
        WHERE shop_id = $1 AND extra_date BETWEEN $2 AND $3
        ORDER BY extra_date ASC, start_hour ASC
      `,
      [shopId, from, to]
    )
    res.json(result.rows)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.post('/extra-hours', async (req, res) => {
  const { extra_date, start_hour, end_hour, note } = req.body
  if (!extra_date) return res.status(400).json({ error: 'ต้องระบุ extra_date' })
  if (start_hour == null || end_hour == null) {
    return res.status(400).json({ error: 'ต้องระบุ start_hour และ end_hour' })
  }
  if (start_hour < 0 || end_hour > 24 || end_hour <= start_hour) {
    return res.status(400).json({ error: 'ช่วงเวลาเปิดเพิ่มไม่ถูกต้อง' })
  }

  try {
    const pool = getPool()
    const shopId = req.shop.id
    const slotHours = await getBookingSlotHours(pool, shopId)
    if (end_hour - start_hour < slotHours) {
      return res.status(400).json({
        error: `ช่วงเปิดเพิ่มต้องยาวอย่างน้อย ${slotHours} ชั่วโมง (ตามความยาวคิว)`,
      })
    }
    const result = await pool.query(
      `
        INSERT INTO booking_extra_hours (shop_id, extra_date, start_hour, end_hour, note)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id, extra_date, start_hour, end_hour, note, created_at
      `,
      [shopId, extra_date, start_hour, end_hour, note || null]
    )
    emitShopLive(shopId, 'schedule', { booking_date: extra_date })
    res.status(201).json({ success: true, extra: result.rows[0] })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.delete('/extra-hours/:id', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const result = await pool.query(
      `DELETE FROM booking_extra_hours WHERE id = $1 AND shop_id = $2`,
      [req.params.id, shopId]
    )

    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'ไม่พบรายการเปิดเพิ่ม' })
    }
    emitShopLive(shopId, 'schedule')
    res.json({ success: true })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

async function resolveDayHoursStaffId(pool, shopId, raw) {
  if (raw == null || raw === '' || raw === 'null') return null
  const row = await pool.query(
    `SELECT id FROM staff WHERE id = $1 AND shop_id = $2 LIMIT 1`,
    [raw, shopId]
  )
  if (!row.rows.length) {
    const err = new Error('ไม่พบช่าง')
    err.status = 400
    throw err
  }
  return row.rows[0].id
}

function sendDayHoursError(res, err) {
  if (err.status) return res.status(err.status).json({ error: err.message })
  return res.status(500).json({ error: err.message })
}

router.get('/day-hours', async (req, res) => {
  const month = req.query.month || new Date().toISOString().slice(0, 7)
  if (!/^\d{4}-\d{2}$/.test(month)) {
    return res.status(400).json({ error: 'month ต้องเป็น YYYY-MM' })
  }
  try {
    const pool = getPool()
    const staffId = await resolveDayHoursStaffId(pool, req.shop.id, req.query.staff_id)
    const rows = await getDayHoursForMonth(pool, req.shop.id, month, staffId)
    res.json(rows)
  } catch (err) {
    sendDayHoursError(res, err)
  }
})

router.get('/day-hours/:date', async (req, res) => {
  const date = String(req.params.date || '')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ error: 'date ต้องเป็น YYYY-MM-DD' })
  }
  try {
    const pool = getPool()
    const staffId = await resolveDayHoursStaffId(pool, req.shop.id, req.query.staff_id)
    const rows = await getDayHoursForDate(pool, req.shop.id, date, staffId, { fallback: false })
    res.json(rows)
  } catch (err) {
    sendDayHoursError(res, err)
  }
})

router.post('/day-hours', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const staffId = await resolveDayHoursStaffId(pool, shopId, req.body?.staff_id)
    const slotHours = await getBookingSlotHours(pool, shopId)
    const scheduleDate = String(req.body?.schedule_date || '').trim()
    const existing = await getDayHoursForDate(pool, shopId, scheduleDate, staffId, { fallback: false })
    const validated = validateDayHourPayload(req.body, existing, slotHours)
    if (!validated.ok) return res.status(400).json({ error: validated.error })

    const result = await pool.query(
      `
        INSERT INTO booking_day_hours (
          shop_id, staff_id, schedule_date, start_hour, start_minute, end_hour, end_minute
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, staff_id, schedule_date, start_hour, start_minute, end_hour, end_minute, created_at
      `,
      [
        shopId,
        staffId,
        validated.scheduleDate,
        validated.start_hour,
        validated.start_minute,
        validated.end_hour,
        validated.end_minute,
      ]
    )
    emitShopLive(shopId, 'schedule', { booking_date: validated.scheduleDate })
    res.status(201).json(result.rows[0])
  } catch (err) {
    sendDayHoursError(res, err)
  }
})

router.post('/day-hours/generate-full-day', async (req, res) => {
  const scheduleDate = String(req.body?.schedule_date || '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(scheduleDate)) {
    return res.status(400).json({ error: 'schedule_date ต้องเป็น YYYY-MM-DD' })
  }

  try {
    const pool = getPool()
    const shopId = req.shop.id
    const staffId = await resolveDayHoursStaffId(pool, shopId, req.body?.staff_id)
    const replace = req.body?.replace === true
    const existing = await getDayHoursForDate(pool, shopId, scheduleDate, staffId, { fallback: false })
    if (existing.length && !replace) {
      return res.status(409).json({ error: 'วันนี้มีช่วงเวลาอยู่แล้ว กดยืนยันเพื่อแทนที่ทั้งหมด' })
    }

    const [shopHours, slotHours] = await Promise.all([
      getShopHours(pool, shopId),
      getBookingSlotHours(pool, shopId),
    ])
    let windows
    if (Array.isArray(req.body?.windows)) {
      const normalized = normalizeGeneratedDayHourWindows(req.body.windows, scheduleDate, slotHours)
      if (!normalized.ok) return res.status(400).json({ error: normalized.error })
      windows = normalized.windows
    } else {
      windows = buildFullDayHourWindows({
        openHour: shopHours.openHour,
        lastBookingHour: shopHours.lastBookingHour,
        slotHours,
      })
      if (!windows.length) {
        return res.status(400).json({ error: 'ไม่สามารถสร้างช่วงเวลาจากเวลาเปิด-ปิดปกติได้' })
      }
    }

    const rows = await withTransaction(async (client) => {
      if (existing.length) {
        await client.query(
          `DELETE FROM booking_day_hours WHERE shop_id = $1 AND schedule_date = $2 AND staff_id IS NOT DISTINCT FROM $3`,
          [shopId, scheduleDate, staffId]
        )
      }

      const inserted = []
      for (const window of windows) {
        const result = await client.query(
          `
            INSERT INTO booking_day_hours (
              shop_id, staff_id, schedule_date, start_hour, start_minute, end_hour, end_minute
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            RETURNING id, staff_id, schedule_date, start_hour, start_minute, end_hour, end_minute, created_at
          `,
          [
            shopId,
            staffId,
            scheduleDate,
            window.start_hour,
            window.start_minute,
            window.end_hour,
            window.end_minute,
          ]
        )
        inserted.push(result.rows[0])
      }
      return inserted
    })

    emitShopLive(shopId, 'schedule', { booking_date: scheduleDate })
    res.status(201).json({ success: true, count: rows.length, rows })
  } catch (err) {
    sendDayHoursError(res, err)
  }
})

router.patch('/day-hours/:id', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const slotHours = await getBookingSlotHours(pool, shopId)
    const existingRows = await pool.query(
      `
        SELECT id, staff_id, schedule_date, start_hour, start_minute, end_hour, end_minute
        FROM booking_day_hours
        WHERE id = $1 AND shop_id = $2
      `,
      [req.params.id, shopId]
    )
    const current = existingRows.rows[0]
    if (!current) return res.status(404).json({ error: 'ไม่พบรายการ' })

    const scheduleDate = String(current.schedule_date).slice(0, 10)
    const dayWindows = await getDayHoursForDate(pool, shopId, scheduleDate, current.staff_id, { fallback: false })
    const oldParsed = windowToMinutes(current)
    if (!oldParsed) return res.status(400).json({ error: 'ข้อมูลเวลาเดิมไม่ถูกต้อง' })

    const validated = validateDayHourPayload(
      {
        schedule_date: scheduleDate,
        start_hour: req.body?.start_hour ?? current.start_hour,
        start_minute: req.body?.start_minute ?? current.start_minute ?? 0,
        end_hour: req.body?.end_hour ?? current.end_hour,
        end_minute: req.body?.end_minute ?? current.end_minute ?? 0,
      },
      dayWindows,
      slotHours,
      current.id,
      { checkOverlap: false }
    )
    if (!validated.ok) return res.status(400).json({ error: validated.error })

    const cascade = computeDayHourCascadeUpdates(
      dayWindows,
      current.id,
      {
        start_hour: validated.start_hour,
        start_minute: validated.start_minute,
        end_hour: validated.end_hour,
        end_minute: validated.end_minute,
      },
      oldParsed.endM
    )
    if (cascade.error) return res.status(400).json({ error: cascade.error })

    const updatingIds = new Set(cascade.updates.map((u) => String(u.id)))
    const updatedRows = await withTransaction(async (client) => {
      const result = []
      for (const patch of cascade.updates) {
        const others = dayWindows.filter((w) => !updatingIds.has(String(w.id)))
        const overlap = validateDayHourPayload(
          {
            schedule_date: scheduleDate,
            start_hour: patch.start_hour,
            start_minute: patch.start_minute,
            end_hour: patch.end_hour,
            end_minute: patch.end_minute,
          },
          others,
          slotHours
        )
        if (!overlap.ok) {
          const err = new Error(overlap.error)
          err.status = 400
          throw err
        }

        const row = await client.query(
          `
            UPDATE booking_day_hours
            SET
              start_hour = $1,
              start_minute = $2,
              end_hour = $3,
              end_minute = $4
            WHERE id = $5 AND shop_id = $6
            RETURNING id, schedule_date, start_hour, start_minute, end_hour, end_minute, created_at
          `,
          [
            patch.start_hour,
            patch.start_minute,
            patch.end_hour,
            patch.end_minute,
            patch.id,
            shopId,
          ]
        )
        result.push(row.rows[0])
      }
      return result
    })

    emitShopLive(shopId, 'schedule', { booking_date: scheduleDate })
    res.json({
      success: true,
      updated: updatedRows,
      cascaded: updatedRows.length > 1,
    })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.delete('/day-hours/:id', async (req, res) => {
  try {
    const pool = getPool()
    const result = await pool.query(
      `DELETE FROM booking_day_hours WHERE id = $1 AND shop_id = $2 RETURNING id, schedule_date`,
      [req.params.id, req.shop.id]
    )
    if (!result.rows.length) return res.status(404).json({ error: 'ไม่พบรายการ' })
    emitShopLive(req.shop.id, 'schedule', {
      booking_date: String(result.rows[0].schedule_date || '').slice(0, 10) || null,
    })
    res.json({ success: true })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/day-closures', async (req, res) => {
  const month = req.query.month || new Date().toISOString().slice(0, 7)
  if (!/^\d{4}-\d{2}$/.test(month)) {
    return res.status(400).json({ error: 'month ต้องเป็น YYYY-MM' })
  }
  try {
    const pool = getPool()
    const staffId = await resolveDayHoursStaffId(pool, req.shop.id, req.query.staff_id)
    const rows = await listDayClosuresForMonth(pool, req.shop.id, month, staffId)
    res.json(rows)
  } catch (err) {
    sendDayHoursError(res, err)
  }
})

router.post('/day-closures', async (req, res) => {
  const scheduleDate = String(req.body?.schedule_date || '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(scheduleDate)) {
    return res.status(400).json({ error: 'schedule_date ต้องเป็น YYYY-MM-DD' })
  }
  if (typeof req.body?.closed !== 'boolean') {
    return res.status(400).json({ error: 'ต้องระบุ closed เป็น true หรือ false' })
  }
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const staffId = await resolveDayHoursStaffId(pool, shopId, req.body?.staff_id)
    await setDayClosure(pool, shopId, scheduleDate, staffId, req.body.closed)
    const status = await getDayClosureStatus(pool, shopId, scheduleDate, staffId)
    emitShopLive(shopId, 'schedule', { booking_date: scheduleDate })
    res.json({ success: true, ...status })
  } catch (err) {
    sendDayHoursError(res, err)
  }
})

router.get('/settings/deposit', async (req, res) => {
  try {
    const pool = getPool()
    const { getDepositSettings } = require('../utils/depositSettings')
    const settings = await getDepositSettings(pool, req.shop.id)
    res.json({
      deposit_amount: settings.depositAmount,
      full_payment_enabled: settings.fullPaymentEnabled,
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.patch('/settings/deposit', async (req, res) => {
  const hasAmount = Object.prototype.hasOwnProperty.call(req.body || {}, 'deposit_amount')
  const hasFullPayment = Object.prototype.hasOwnProperty.call(req.body || {}, 'full_payment_enabled')
  if (!hasAmount && !hasFullPayment) {
    return res.status(400).json({ error: 'ต้องระบุ deposit_amount หรือ full_payment_enabled' })
  }

  let depositAmount
  if (hasAmount) {
    depositAmount = Number(req.body.deposit_amount)
    if (!Number.isFinite(depositAmount) || depositAmount <= 0) {
      return res.status(400).json({ error: 'deposit_amount ต้องมากกว่า 0' })
    }
  }

  const fullPaymentEnabled = hasFullPayment ? Boolean(req.body.full_payment_enabled) : undefined

  try {
    const pool = getPool()
    const { setDepositSettings } = require('../utils/depositSettings')
    const settings = await setDepositSettings(pool, req.shop.id, {
      depositAmount,
      fullPaymentEnabled,
    })
    emitShopLive(req.shop.id, 'settings')
    res.json({
      success: true,
      deposit_amount: settings.depositAmount,
      full_payment_enabled: settings.fullPaymentEnabled,
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/settings/coupon', async (req, res) => {
  try {
    const pool = getPool()
    const settings = await getCouponSettings(pool, req.shop.id)
    res.json({
      discount_percent: settings.discountPercent,
      required_points: settings.requiredPoints,
      completion_points: settings.completionPoints,
      manual_completion_points: settings.manualCompletionPoints,
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.patch('/settings/coupon', async (req, res) => {
  const discountPercent = Number(req.body?.discount_percent)
  const requiredPoints = Number(req.body?.required_points)
  const completionPoints = Number(req.body?.completion_points)
  const hasManual = Object.prototype.hasOwnProperty.call(req.body || {}, 'manual_completion_points')
  const manualCompletionPoints = hasManual ? Boolean(req.body.manual_completion_points) : undefined
  if (!Number.isInteger(discountPercent) || discountPercent < 1 || discountPercent > 100) {
    return res.status(400).json({ error: 'discount_percent ต้องอยู่ระหว่าง 1-100' })
  }
  if (!Number.isInteger(requiredPoints) || requiredPoints < 1) {
    return res.status(400).json({ error: 'required_points ต้องมากกว่า 0' })
  }
  if (!Number.isInteger(completionPoints) || completionPoints < 0) {
    return res.status(400).json({ error: 'completion_points ต้องเป็นจำนวนเต็มที่ไม่ติดลบ' })
  }
  try {
    const pool = getPool()
    const settings = await setCouponSettings(pool, req.shop.id, {
      discountPercent,
      requiredPoints,
      completionPoints,
      manualCompletionPoints,
    })
    emitShopLive(req.shop.id, 'settings')
    res.json({
      success: true,
      discount_percent: settings.discountPercent,
      required_points: settings.requiredPoints,
      completion_points: settings.completionPoints,
      manual_completion_points: settings.manualCompletionPoints,
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/settings/line-push', async (req, res) => {
  try {
    const pool = getPool()
    const slug = req.shop.slug
    const settings = await getLinePushSettings(pool, req.shop.id, { shopSlug: slug })
    const customerBot = await getLineCustomerBotSettings(pool, req.shop.id)
    res.json({
      enabled: settings.pushEnabledFlag,
      can_edit_enabled: Boolean(req.isSuperAdmin),
      central_bot_enabled: settings.central_bot_enabled,
      use_own_bot: settings.use_own_bot,
      uses_own_bot: settings.uses_own_bot,
      can_edit_use_own_bot: Boolean(req.isSuperAdmin && settings.central_bot_enabled),
      push_to_id: settings.pushToId,
      token_masked: settings.tokenMasked,
      secret_masked: settings.secretMasked,
      token_configured: settings.tokenConfigured,
      secret_configured: settings.secretConfigured,
      token_from_env: settings.tokenFromEnv,
      webhook_url: settings.webhookPath,
      notify_template: settings.notifyTemplate,
      default_template: LINE_NOTIFY_DEFAULT_TEMPLATE,
      customer_bot_enabled: customerBot.enabled,
      customer_bot_templates: customerBot.templates,
      customer_bot_default_templates: LINE_CUSTOMER_BOT_DEFAULT_TEMPLATES,
      customer_bot_template_meta: customerBot.template_meta,
      customer_bot_command_groups: customerBot.template_command_groups,
      customer_bot_triggers: customerBot.triggers,
      customer_bot_default_triggers: customerBot.default_triggers,
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.patch('/settings/line-push', async (req, res) => {
  try {
    const pool = getPool()
    const slug = req.shop.slug
    const partial = {}
    if (typeof req.body?.enabled === 'boolean') {
      if (!req.isSuperAdmin) {
        return res.status(403).json({ error: 'เฉพาะแอดมินหลักเท่านั้นที่เปิด/ปิดแจ้งเตือน LINE ได้' })
      }
      partial.enabled = req.body.enabled
    }
    if (typeof req.body?.use_own_bot === 'boolean') {
      if (!req.isSuperAdmin) {
        return res.status(403).json({ error: 'เฉพาะแอดมินหลักเท่านั้นที่เปิดโหมดบอทของร้านเอง (Premium) ได้' })
      }
      if (!isCentralLineBotEnabled()) {
        return res.status(400).json({ error: 'บอทกลางปิดอยู่ — ทุกสาขาใช้บอทของตัวเองอยู่แล้ว' })
      }
      partial.useOwnBot = req.body.use_own_bot
    }
    if (req.body?.push_to_id != null) partial.pushToId = req.body.push_to_id
    if (req.body?.notify_template != null) partial.notifyTemplate = req.body.notify_template
    if (req.body?.channel_access_token != null) {
      partial.channelAccessToken = req.body.channel_access_token
    }
    if (req.body?.channel_secret != null) {
      partial.channelSecret = req.body.channel_secret
    }
    const settings = await setLinePushSettings(pool, req.shop.id, partial)
    const pushRefreshed = await getLinePushSettings(pool, req.shop.id, { shopSlug: slug })
    let customerBot = await getLineCustomerBotSettings(pool, req.shop.id)
    if (pushRefreshed.uses_own_bot) {
      if (typeof req.body?.customer_bot_enabled === 'boolean') {
        customerBot = await setLineCustomerBotSettings(pool, req.shop.id, {
          enabled: req.body.customer_bot_enabled,
        })
      }
      if (req.body?.customer_bot_templates && typeof req.body.customer_bot_templates === 'object') {
        customerBot = await setLineCustomerBotSettings(pool, req.shop.id, {
          templates: req.body.customer_bot_templates,
        })
      }
      if (req.body?.customer_bot_triggers && typeof req.body.customer_bot_triggers === 'object') {
        customerBot = await setLineCustomerBotSettings(pool, req.shop.id, {
          triggers: req.body.customer_bot_triggers,
        }, { shopSlug: slug })
      }
    }
    res.json({
      success: true,
      enabled: pushRefreshed.pushEnabledFlag,
      can_edit_enabled: Boolean(req.isSuperAdmin),
      central_bot_enabled: pushRefreshed.central_bot_enabled,
      use_own_bot: pushRefreshed.use_own_bot,
      uses_own_bot: pushRefreshed.uses_own_bot,
      can_edit_use_own_bot: Boolean(req.isSuperAdmin && pushRefreshed.central_bot_enabled),
      push_to_id: pushRefreshed.pushToId,
      token_masked: pushRefreshed.tokenMasked,
      secret_masked: pushRefreshed.secretMasked,
      token_configured: pushRefreshed.tokenConfigured,
      secret_configured: pushRefreshed.secretConfigured,
      token_from_env: pushRefreshed.tokenFromEnv,
      webhook_url: pushRefreshed.webhookPath,
      notify_template: pushRefreshed.notifyTemplate,
      customer_bot_enabled: customerBot.enabled,
      customer_bot_templates: customerBot.templates,
      customer_bot_default_templates: LINE_CUSTOMER_BOT_DEFAULT_TEMPLATES,
      customer_bot_template_meta: customerBot.template_meta,
      customer_bot_command_groups: customerBot.template_command_groups,
      customer_bot_triggers: customerBot.triggers,
      customer_bot_default_triggers: customerBot.default_triggers,
    })
  } catch (err) {
    const status = err instanceof LineCustomerBotValidationError ? 400 : 500
    res.status(status).json({ error: err.message })
  }
})

router.post('/settings/line-push/test', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const settings = await getLinePushSettings(pool, shopId)
    if (!req.isSuperAdmin && !settings.pushEnabledFlag) {
      return res.status(403).json({ error: 'แอดมินหลักปิดแจ้งเตือน LINE ไว้ — ติดต่อแอดมินหลักเพื่อเปิด' })
    }
    const testMessage = req.body?.message
      || `✅ ทดสอบแจ้งเตือน LINE จาก ${req.shop.name}\nเวลา: ${new Date().toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' })}`
    const result = await notifyShopNewBooking(pool, shopId, null, {
      test: true,
      testMessage,
    })
    if (result.skipped) {
      const hint = settings.uses_own_bot
        ? 'ยังตั้งค่า LINE ไม่ครบ — กรอก Channel Access Token, Channel Secret และ User/Group ID'
        : 'ยังตั้งค่า LINE ไม่ครบ — ตั้ง User/Group ID (หรือทักบอทกลาง slug ร้าน)'
      return res.status(400).json({ error: hint })
    }
    if (!result.ok) {
      if (result.status === 401) {
        const hint = settings.uses_own_bot
          ? 'Channel Access Token ไม่ถูกต้อง — กด Issue ใหม่ที่ LINE Developers แล้วอัปเดตในแอดมิน (อย่าใส่ Channel secret)'
          : 'Channel Access Token ไม่ถูกต้อง — กด Issue ใหม่ที่ LINE Developers แล้วอัปเดต LINE_BOT_CHANNEL_ACCESS_TOKEN บน server'
        return res.status(502).json({ error: hint })
      }
      return res.status(502).json({
        error: result.error || 'ส่ง LINE ไม่สำเร็จ ตรวจสอบ Token และ User/Group ID',
      })
    }
    res.json({ success: true, message: 'ส่งข้อความทดสอบแล้ว' })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/settings/chat-notify', async (req, res) => {
  try {
    const pool = getPool()
    const settings = await getChatNotifySettings(pool, req.shop.id)
    res.json({
      new_booking_enabled: settings.newBookingEnabled,
      upcoming_admin_enabled: settings.upcomingAdminEnabled,
      upcoming_customer_enabled: settings.upcomingCustomerEnabled,
      upcoming_minutes: settings.upcomingMinutes,
      cancel_admin_enabled: settings.cancelAdminEnabled,
      cancel_customer_enabled: settings.cancelCustomerEnabled,
      paid_admin_enabled: settings.paidAdminEnabled,
      paid_customer_enabled: settings.paidCustomerEnabled,
      slip_admin_enabled: settings.slipAdminEnabled,
      new_booking_template: settings.newBookingTemplate,
      upcoming_admin_template: settings.upcomingAdminTemplate,
      upcoming_customer_template: settings.upcomingCustomerTemplate,
      cancel_admin_template: settings.cancelAdminTemplate,
      cancel_customer_template: settings.cancelCustomerTemplate,
      paid_admin_template: settings.paidAdminTemplate,
      paid_customer_template: settings.paidCustomerTemplate,
      slip_admin_template: settings.slipAdminTemplate,
      default_new_booking_template: DEFAULT_NEW_BOOKING_TEMPLATE,
      default_upcoming_admin_template: DEFAULT_UPCOMING_ADMIN_TEMPLATE,
      default_upcoming_customer_template: DEFAULT_UPCOMING_CUSTOMER_TEMPLATE,
      default_cancel_admin_template: DEFAULT_CANCEL_ADMIN_TEMPLATE,
      default_cancel_customer_template: DEFAULT_CANCEL_CUSTOMER_TEMPLATE,
      default_paid_admin_template: DEFAULT_PAID_ADMIN_TEMPLATE,
      default_paid_customer_template: DEFAULT_PAID_CUSTOMER_TEMPLATE,
      default_slip_admin_template: DEFAULT_SLIP_ADMIN_TEMPLATE,
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.patch('/settings/chat-notify', async (req, res) => {
  try {
    const pool = getPool()
    const partial = {}
    if (typeof req.body?.new_booking_enabled === 'boolean') {
      partial.newBookingEnabled = req.body.new_booking_enabled
    }
    if (typeof req.body?.upcoming_admin_enabled === 'boolean') {
      partial.upcomingAdminEnabled = req.body.upcoming_admin_enabled
    }
    if (typeof req.body?.upcoming_customer_enabled === 'boolean') {
      partial.upcomingCustomerEnabled = req.body.upcoming_customer_enabled
    }
    if (typeof req.body?.cancel_admin_enabled === 'boolean') {
      partial.cancelAdminEnabled = req.body.cancel_admin_enabled
    }
    if (typeof req.body?.cancel_customer_enabled === 'boolean') {
      partial.cancelCustomerEnabled = req.body.cancel_customer_enabled
    }
    if (typeof req.body?.paid_admin_enabled === 'boolean') {
      partial.paidAdminEnabled = req.body.paid_admin_enabled
    }
    if (typeof req.body?.paid_customer_enabled === 'boolean') {
      partial.paidCustomerEnabled = req.body.paid_customer_enabled
    }
    if (typeof req.body?.slip_admin_enabled === 'boolean') {
      partial.slipAdminEnabled = req.body.slip_admin_enabled
    }
    if (req.body?.upcoming_minutes != null) {
      partial.upcomingMinutes = req.body.upcoming_minutes
    }
    if (req.body?.new_booking_template != null) {
      partial.newBookingTemplate = req.body.new_booking_template
    }
    if (req.body?.upcoming_admin_template != null) {
      partial.upcomingAdminTemplate = req.body.upcoming_admin_template
    }
    if (req.body?.upcoming_customer_template != null) {
      partial.upcomingCustomerTemplate = req.body.upcoming_customer_template
    }
    if (req.body?.cancel_admin_template != null) {
      partial.cancelAdminTemplate = req.body.cancel_admin_template
    }
    if (req.body?.cancel_customer_template != null) {
      partial.cancelCustomerTemplate = req.body.cancel_customer_template
    }
    if (req.body?.paid_admin_template != null) {
      partial.paidAdminTemplate = req.body.paid_admin_template
    }
    if (req.body?.paid_customer_template != null) {
      partial.paidCustomerTemplate = req.body.paid_customer_template
    }
    if (req.body?.slip_admin_template != null) {
      partial.slipAdminTemplate = req.body.slip_admin_template
    }
    const settings = await setChatNotifySettings(pool, req.shop.id, partial)
    res.json({
      success: true,
      new_booking_enabled: settings.newBookingEnabled,
      upcoming_admin_enabled: settings.upcomingAdminEnabled,
      upcoming_customer_enabled: settings.upcomingCustomerEnabled,
      upcoming_minutes: settings.upcomingMinutes,
      cancel_admin_enabled: settings.cancelAdminEnabled,
      cancel_customer_enabled: settings.cancelCustomerEnabled,
      paid_admin_enabled: settings.paidAdminEnabled,
      paid_customer_enabled: settings.paidCustomerEnabled,
      slip_admin_enabled: settings.slipAdminEnabled,
      new_booking_template: settings.newBookingTemplate,
      upcoming_admin_template: settings.upcomingAdminTemplate,
      upcoming_customer_template: settings.upcomingCustomerTemplate,
      cancel_admin_template: settings.cancelAdminTemplate,
      cancel_customer_template: settings.cancelCustomerTemplate,
      paid_admin_template: settings.paidAdminTemplate,
      paid_customer_template: settings.paidCustomerTemplate,
      slip_admin_template: settings.slipAdminTemplate,
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/support-line', async (req, res) => {
  try {
    const pool = getPool()
    const url = await getAdminSupportLineUrl(pool)
    const configured = Boolean(url && isValidSupportLineUrl(url))
    res.json({ url: configured ? url : '', configured })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.patch('/support-line', async (req, res) => {
  if (req.shop.slug !== 'default' || !req.isSuperAdmin) {
    return res.status(403).json({ error: 'เฉพาะแอดมินหลัก (default) เท่านั้น' })
  }
  try {
    const pool = getPool()
    const url = await setAdminSupportLineUrl(pool, req.body?.url)
    const configured = Boolean(url)
    res.json({ success: true, url, configured })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.get('/settings/register-pin', async (req, res) => {
  if (req.shop.slug !== 'default' || !req.isSuperAdmin) {
    return res.status(403).json({ error: 'เฉพาะแอดมินหลัก (default) เท่านั้น' })
  }
  try {
    const pool = getPool()
    const pin = await getRegisterShopPin(pool)
    res.json({ pin, configured: isValidPin(pin) })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.patch('/settings/register-pin', async (req, res) => {
  if (req.shop.slug !== 'default' || !req.isSuperAdmin) {
    return res.status(403).json({ error: 'เฉพาะแอดมินหลัก (default) เท่านั้น' })
  }
  try {
    const pool = getPool()
    const pin = await setRegisterShopPin(pool, req.body?.pin)
    res.json({ success: true, pin, configured: isValidPin(pin) })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.get('/settings/unpaid-auto-cancel', async (req, res) => {
  try {
    const pool = getPool()
    const settings = await getUnpaidExpireSettings(pool, req.shop.id)
    res.json({
      enabled: settings.enabled,
      expire_hours: settings.expireHours,
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.patch('/settings/unpaid-auto-cancel', async (req, res) => {
  const enabled = req.body?.enabled !== false && req.body?.enabled !== 'false'
  const hours = Number(req.body?.expire_hours)
  if (!Number.isInteger(hours) || hours < MIN_HOURS || hours > MAX_HOURS) {
    return res.status(400).json({
      error: `expire_hours ต้องเป็นจำนวนเต็มระหว่าง ${MIN_HOURS}-${MAX_HOURS}`,
    })
  }

  try {
    const pool = getPool()
    await setShopSettings(pool, req.shop.id, {
      unpaid_auto_cancel_enabled: enabled ? 'true' : 'false',
      unpaid_expire_hours: String(hours),
    })
    emitShopLive(req.shop.id, 'settings')
    res.json({ success: true, enabled, expire_hours: hours })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/settings/shop-hours', async (req, res) => {
  try {
    const pool = getPool()
    const hours = await getShopHours(pool, req.shop.id)
    res.json({
      open_hour: hours.openHour,
      last_booking_hour: hours.lastBookingHour,
      slot_hours: hours.slotHours,
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.patch('/settings/shop-hours', async (req, res) => {
  const open = Number(req.body?.open_hour)
  const last = Number(req.body?.last_booking_hour)
  if (!Number.isInteger(open) || open < 1 || open > 20)
    return res.status(400).json({ error: 'open_hour ต้องอยู่ระหว่าง 1-20' })
  try {
    const pool = getPool()
    const slotHours = await getBookingSlotHours(pool, req.shop.id)
    if (!Number.isInteger(last) || last < open + slotHours || last > 22) {
      return res.status(400).json({
        error: `last_booking_hour ต้องมากกว่า open_hour อย่างน้อย ${slotHours} และไม่เกิน 22`,
      })
    }
    await setShopSettings(pool, req.shop.id, {
      shop_open_hour: String(open),
      shop_last_booking_hour: String(last),
    })
    emitShopLive(req.shop.id, 'schedule')
    res.json({ success: true, open_hour: open, last_booking_hour: last })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/settings/advance-days', async (req, res) => {
  try {
    const pool = getPool()
    const settings = await getAdvanceSettings(pool, req.shop.id)
    res.json({
      advance_days: settings.advanceDays,
      book_until_date: settings.bookUntilDate,
      extend_enabled: settings.extendEnabled !== false,
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.patch('/settings/advance-days', async (req, res) => {
  try {
    const pool = getPool()
    const hasDays = Object.prototype.hasOwnProperty.call(req.body || {}, 'advance_days')
    const hasExtend = Object.prototype.hasOwnProperty.call(req.body || {}, 'extend_enabled')

    if (!hasDays && !hasExtend) {
      return res.status(400).json({ error: 'ไม่มีข้อมูลให้บันทึก' })
    }

    const payload = {}
    if (hasDays) payload.advanceDays = Number(req.body.advance_days)
    if (hasExtend) {
      payload.extendEnabled = req.body.extend_enabled !== false && req.body.extend_enabled !== 'false'
    }

    const settings = await setAdvanceSettings(pool, req.shop.id, payload)
    emitShopLive(req.shop.id, 'schedule')
    res.json({
      success: true,
      advance_days: settings.advanceDays,
      book_until_date: settings.bookUntilDate,
      extend_enabled: settings.extendEnabled !== false,
    })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.get('/settings/booking-display', async (req, res) => {
  try {
    const pool = getPool()
    const value = await getShopSetting(pool, req.shop.id, 'booking_display_mode')
    const mode = normalizeBookingDisplayMode(value)
    res.json({ display_mode: mode })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.patch('/settings/booking-display', async (req, res) => {
  const mode = req.body?.display_mode === 'slots_2h' ? 'slots_2h' : 'normal'
  try {
    const pool = getPool()
    await setShopSetting(pool, req.shop.id, 'booking_display_mode', mode)
    emitShopLive(req.shop.id, 'schedule')
    res.json({ success: true, display_mode: mode })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/settings/booking-slot-hours', async (req, res) => {
  try {
    const pool = getPool()
    const slotHours = await getBookingSlotHours(pool, req.shop.id)
    res.json({ slot_hours: slotHours })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.patch('/settings/booking-slot-hours', async (req, res) => {
  const slotHours = normalizeBookingSlotHours(req.body?.slot_hours)
  try {
    const pool = getPool()
    await setShopSetting(pool, req.shop.id, 'booking_slot_hours', String(slotHours))
    emitShopLive(req.shop.id, 'schedule')
    res.json({ success: true, slot_hours: slotHours })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/settings/extend-booking-by-services', async (req, res) => {
  try {
    const pool = getPool()
    const { getExtendBookingSettings } = require('../utils/extendBookingSettings')
    const settings = await getExtendBookingSettings(pool, req.shop.id)
    res.json({
      enabled: settings.enabled,
      past_close_enabled: settings.pastCloseEnabled,
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/settings/booking-min-gap', async (req, res) => {
  try {
    const pool = getPool()
    const { getBookingMinGapSettings } = require('../utils/bookingMinGapSettings')
    const settings = await getBookingMinGapSettings(pool, req.shop.id)
    res.json(settings)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.patch('/settings/booking-min-gap', async (req, res) => {
  const hasEnabled = typeof req.body?.enabled === 'boolean'
  const hasMinutes = req.body?.minutes != null

  if (!hasEnabled && !hasMinutes) {
    return res.status(400).json({ error: 'ต้องระบุค่าที่ต้องการบันทึก' })
  }

  try {
    const pool = getPool()
    const { normalizeBookingMinGapMinutes, getBookingMinGapSettings } = require('../utils/bookingMinGapSettings')

    if (hasEnabled) {
      await setShopSetting(
        pool,
        req.shop.id,
        'booking_min_gap_enabled',
        req.body.enabled ? 'true' : 'false'
      )
    }
    if (hasMinutes) {
      const minutes = normalizeBookingMinGapMinutes(req.body.minutes)
      await setShopSetting(pool, req.shop.id, 'booking_min_gap_minutes', String(minutes))
    }

    const settings = await getBookingMinGapSettings(pool, req.shop.id)
    emitShopLive(req.shop.id, 'schedule')
    res.json({ success: true, ...settings })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.patch('/settings/extend-booking-by-services', async (req, res) => {
  const hasEnabled = typeof req.body?.enabled === 'boolean'
  const hasPastClose = typeof req.body?.past_close_enabled === 'boolean'

  if (!hasEnabled && !hasPastClose) {
    return res.status(400).json({ error: 'ต้องระบุค่าที่ต้องการบันทึก' })
  }

  try {
    const pool = getPool()
    if (hasEnabled) {
      await setShopSetting(
        pool,
        req.shop.id,
        'extend_booking_by_services',
        req.body.enabled ? 'true' : 'false'
      )
    }
    if (hasPastClose) {
      await setShopSetting(
        pool,
        req.shop.id,
        'extend_booking_past_close',
        req.body.past_close_enabled ? 'true' : 'false'
      )
    }

    const { getExtendBookingSettings } = require('../utils/extendBookingSettings')
    const settings = await getExtendBookingSettings(pool, req.shop.id)
    emitShopLive(req.shop.id, 'schedule')
    res.json({
      success: true,
      enabled: settings.enabled,
      past_close_enabled: settings.pastCloseEnabled,
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/settings/ui', async (req, res) => {
  try {
    const pool = getPool()
    const settings = await getUiSettings(pool, req.shop.id)
    res.json(settings)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.patch('/settings/ui', async (req, res) => {
  try {
    const pool = getPool()
    const settings = await setUiSettings(pool, req.shop.id, req.body || {})
    emitShopLive(req.shop.id, 'settings')
    res.json({ success: true, settings })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.post('/settings/ui/upload', async (req, res) => {
  try {
    const kind = String(req.body?.kind || '').toLowerCase()
    if (!isAllowedKind(kind)) {
      return res.status(400).json({ error: 'ประเภทรูปต้องเป็น logo, hero หรือ kshop_qr' })
    }

    const parsed = parseBase64Image(req.body?.image_data, req.body?.image_mime)
    if (!parsed) return res.status(400).json({ error: 'ต้องส่งรูปภาพ' })
    if (parsed.error) return res.status(400).json({ error: parsed.error })

    const pool = getPool()
    const shopId = req.shop.id
    const settingKey = kind === 'logo'
      ? 'ui_logo_url'
      : kind === 'hero'
        ? 'ui_hero_image_url'
        : 'ui_kshop_qr_url'
    const current = await getUiSettings(pool, shopId)

    const saved = await saveUiImage(shopId, kind, parsed.buffer, parsed.ext)
    await deleteStoredUiImage(shopId, current[settingKey])

    const patch = { [settingKey]: saved.url }
    if (kind === 'kshop_qr') {
      patch.ui_promptpay_id = ''
    }

    const settings = await setUiSettings(pool, shopId, patch)
    emitShopLive(shopId, 'settings')
    res.json({ success: true, kind, url: saved.url, settings })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

function generateAdminCouponCode(length = 10) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const bytes = crypto.randomBytes(length)
  let code = ''
  for (let i = 0; i < length; i += 1) {
    code += chars[bytes[i] % chars.length]
  }
  return code
}

async function generateUniqueAdminCouponCode(client) {
  for (let i = 0; i < 10; i += 1) {
    const code = generateAdminCouponCode(10)
    const found = await client.query(
      `SELECT id FROM coupons WHERE coupon_code = $1 LIMIT 1`,
      [code]
    )
    if (!found.rows[0]) return code
  }
  const err = new Error('ไม่สามารถสร้างคูปองได้ กรุณาลองใหม่')
  err.status = 500
  throw err
}

async function findUserForShopGrant(pool, shop, userId) {
  const id = String(userId || '').trim()
  if (!id) return null
  if (shop.slug === 'default') {
    const row = await pool.query(`SELECT id, name FROM users WHERE id = $1 LIMIT 1`, [id])
    return row.rows[0] || null
  }
  const row = await pool.query(
    `
      SELECT u.id, u.name
      FROM users u
      WHERE u.id = $1
        AND (
          EXISTS (SELECT 1 FROM bookings b WHERE b.user_id = u.id AND b.shop_id = $2)
          OR EXISTS (SELECT 1 FROM shop_user_points p WHERE p.user_id = u.id AND p.shop_id = $2)
          OR EXISTS (SELECT 1 FROM coupons c WHERE c.user_id = u.id AND c.shop_id = $2)
          OR EXISTS (SELECT 1 FROM shop_admins sa WHERE sa.user_id = u.id AND sa.shop_id = $2)
        )
      LIMIT 1
    `,
    [id, shop.id]
  )
  return row.rows[0] || null
}

router.post('/coupons/grant', async (req, res) => {
  const userId = String(req.body?.user_id || '').trim()
  if (!userId) return res.status(400).json({ error: 'เลือกลูกค้าที่จะมอบคูปอง' })

  try {
    const pool = getPool()
    const shopId = req.shop.id
    const customer = await findUserForShopGrant(pool, req.shop, userId)
    if (!customer) {
      return res.status(404).json({ error: 'ไม่พบลูกค้าในร้านนี้' })
    }

    const offerId = String(req.body?.offer_id || '').trim()
    let discountPercent = null
    let offerName = String(req.body?.offer_name || '').trim() || 'คูปองจากสาขา'
    let validDays = null
    let linkedOfferId = null

    if (offerId) {
      const offers = await listCouponOffers(pool, shopId)
      const offer = offers.find((item) => String(item.id) === offerId)
      if (!offer || offer.is_active === false) {
        return res.status(400).json({ error: 'แบบคูปองไม่ถูกต้องหรือปิดอยู่' })
      }
      discountPercent = Number(offer.discount_percent)
      offerName = offer.name
      validDays = offer.valid_days == null ? null : Number(offer.valid_days)
      linkedOfferId = offer.id
    } else {
      discountPercent = Math.round(Number(req.body?.discount_percent))
      if (!Number.isInteger(discountPercent) || discountPercent < 1 || discountPercent > 100) {
        return res.status(400).json({ error: 'ส่วนลดต้องอยู่ระหว่าง 1 ถึง 100%' })
      }
      const rawDays = req.body?.valid_days
      if (rawDays != null && rawDays !== '') {
        const days = Math.round(Number(rawDays))
        if (!Number.isInteger(days) || days < 1) {
          return res.status(400).json({ error: 'วันหมดอายุต้องเป็นจำนวนเต็มอย่างน้อย 1' })
        }
        validDays = days
      }
    }

    const coupon = await withTransaction(async (client) => {
      const code = await generateUniqueAdminCouponCode(client)
      const created = await client.query(
        `
          INSERT INTO coupons (
            user_id, shop_id, coupon_code, discount_percent, required_points,
            offer_id, offer_name, expires_at
          )
          VALUES (
            $1, $2, $3, $4, 0, $5, $6,
            CASE WHEN $7::int IS NULL THEN NULL ELSE NOW() + make_interval(days => $7::int) END
          )
          RETURNING id, coupon_code, discount_percent, offer_name, expires_at, created_at
        `,
        [customer.id, shopId, code, discountPercent, linkedOfferId, offerName, validDays]
      )
      return created.rows[0]
    })

    res.status(201).json({
      success: true,
      message: `มอบคูปอง ${coupon.coupon_code} ให้ ${customer.name} แล้ว`,
      coupon,
      user: customer,
    })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.post('/users/:id/grant-points', async (req, res) => {
  const delta = Math.round(Number(req.body?.points))
  if (!Number.isInteger(delta) || delta < 1) {
    return res.status(400).json({ error: 'จำนวนแต้มต้องเป็นจำนวนเต็มอย่างน้อย 1' })
  }
  if (delta > 100000) {
    return res.status(400).json({ error: 'มอบแต้มได้ไม่เกิน 100,000 ต่อครั้ง' })
  }

  try {
    const pool = getPool()
    const shopId = req.shop.id
    const customer = await findUserForShopGrant(pool, req.shop, req.params.id)
    if (!customer) return res.status(404).json({ error: 'ไม่พบลูกค้าในร้านนี้' })

    const totalPoints = await withTransaction(async (client) => {
      const balance = await addShopPoints(client, shopId, customer.id, delta)
      await client.query(
        `INSERT INTO point_logs (user_id, shop_id, points) VALUES ($1, $2, $3)`,
        [customer.id, shopId, delta]
      )
      return balance
    })

    res.json({
      success: true,
      message: `มอบแต้ม +${delta} ให้ ${customer.name} แล้ว (รวม ${totalPoints} แต้ม)`,
      user: { ...customer, total_points: totalPoints },
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.patch('/coupons/use', async (req, res) => {
  const couponCode = String(req.body?.coupon_code || '').trim().toUpperCase()
  if (!couponCode) {
    return res.status(400).json({ error: 'กรุณาระบุรหัสคูปอง' })
  }

  try {
    const pool = getPool()
    const result = await pool.query(
      `
        UPDATE coupons
        SET is_used = true, used_at = NOW()
        WHERE coupon_code = $1
          AND shop_id = $2
          AND is_used = false
          AND (expires_at IS NULL OR expires_at > NOW())
        RETURNING id, coupon_code, discount_percent, user_id, expires_at
      `,
      [couponCode, req.shop.id]
    )

    if (!result.rows[0]) {
      const expired = await pool.query(
        `
          SELECT expires_at
          FROM coupons
          WHERE coupon_code = $1 AND shop_id = $2 AND is_used = false AND expires_at <= NOW()
          LIMIT 1
        `,
        [couponCode, req.shop.id]
      )
      if (expired.rows[0]) return res.status(400).json({ error: 'คูปองนี้หมดอายุแล้ว' })
      return res.status(404).json({ error: 'ไม่พบคูปองของสาขานี้ หรือคูปองถูกใช้ไปแล้ว' })
    }

    res.json({ success: true, message: 'ใช้คูปองเรียบร้อยแล้ว', coupon: result.rows[0] })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.patch('/bookings/:id/confirm-payment', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    await expireUnpaidBookings(pool, shopId)
    const settings = await getUnpaidExpireSettings(pool, shopId)

    const found = await pool.query(
      `SELECT id, status, created_at, booking_date FROM bookings WHERE id = $1 AND shop_id = $2`,
      [req.params.id, shopId]
    )
    const row = found.rows[0]
    if (!row || row.status !== 'awaiting_payment') {
      return res.status(404).json({ error: 'ไม่พบคิวที่รอยืนยันชำระเงิน' })
    }

    if (isBookingExpired(row.created_at, settings.expireHours, settings.enabled)) {
      await pool.query(
        `UPDATE bookings SET status = 'cancelled' WHERE id = $1 AND shop_id = $2 AND status = 'awaiting_payment'`,
        [req.params.id, shopId]
      )
      const { deletePaymentSlipByBookingId } = require('../utils/bookingPaymentSlips')
      await deletePaymentSlipByBookingId(pool, req.params.id)
      notifyBookingCancelledChat(pool, shopId, req.params.id).catch(() => null)
      emitBookingChanged(shopId, {
        type: 'auto_cancelled',
        booking_id: row.id,
        booking_date: row.booking_date,
      })
      return res.status(409).json({ error: 'คิวหมดเวลาชำระแล้ว ถูกยกเลิกอัตโนมัติ' })
    }

    const result = await pool.query(
      `
        UPDATE bookings
        SET status = 'pending'
        WHERE id = $1
          AND shop_id = $2
          AND status = 'awaiting_payment'
        RETURNING id, booking_date
      `,
      [req.params.id, shopId]
    )

    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'ไม่พบคิวที่รอยืนยันชำระเงิน' })
    }

    const { markBookingSlipConfirmed } = require('../utils/bookingPaymentSlips')
    await markBookingSlipConfirmed(pool, req.params.id, req.user?.id ?? null)
    await syncBookingLotteryTicketSafe(pool, shopId, req.params.id)

    res.json({ success: true, message: 'ยืนยันชำระเงินแล้ว คิวพร้อมให้บริการ' })
    emitBookingChanged(shopId, {
      type: 'payment_confirmed',
      booking_id: result.rows[0].id,
      booking_date: result.rows[0].booking_date,
    })
    notifyBookingPaidChat(pool, shopId, req.params.id).catch(() => null)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.patch('/bookings/:id/revert-payment', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const result = await withTransaction(async (client) => {
      const found = await client.query(
        `
          SELECT id, shop_id, booking_date, paid_via, membership_id, membership_deposit_credits
          FROM bookings
          WHERE id = $1 AND shop_id = $2 AND status = 'pending'
          FOR UPDATE
        `,
        [req.params.id, shopId]
      )
      const row = found.rows[0]
      if (!row) return null
      await refundMembershipHold(client, row)
      const updated = await client.query(
        `
          UPDATE bookings
          SET status = 'awaiting_payment', created_at = NOW()
          WHERE id = $1 AND shop_id = $2
          RETURNING id, booking_date
        `,
        [row.id, shopId]
      )
      return updated.rows[0]
    })

    if (!result) {
      return res.status(404).json({ error: 'ไม่พบคิวที่ชำระแล้ว / รอให้บริการ' })
    }

    const { deletePaymentSlipByBookingId } = require('../utils/bookingPaymentSlips')
    await deletePaymentSlipByBookingId(pool, req.params.id)
    await syncBookingLotteryTicketSafe(pool, shopId, req.params.id)

    res.json({
      success: true,
      message: 'เปลี่ยนเป็นรอชำระเงินแล้ว · เริ่มนับเวลาชำระใหม่',
    })
    emitBookingChanged(shopId, {
      type: 'payment_reverted',
      booking_id: result.id,
      booking_date: result.booking_date,
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.patch('/bookings/:id/complete', async (req, res) => {
  try {
    const shopId = req.shop.id
    const pool = getPool()
    const couponSettings = await getCouponSettings(pool, shopId)
    let completionOverride = undefined
    if (couponSettings.manualCompletionPoints) {
      if (!Object.prototype.hasOwnProperty.call(req.body || {}, 'completion_points')) {
        return res.status(400).json({ error: 'กรุณาระบุแต้มที่ให้ลูกค้า' })
      }
      const manualPoints = Number(req.body.completion_points)
      if (!Number.isInteger(manualPoints) || manualPoints < 0) {
        return res.status(400).json({ error: 'แต้มต้องเป็นจำนวนเต็มที่ไม่ติดลบ' })
      }
      completionOverride = manualPoints
    }

    let completedDate = null
    let creditSettlement = null
    const awardedPoints = await withTransaction(async (client) => {
      const found = await client.query(
        `SELECT * FROM bookings WHERE id = $1 AND shop_id = $2 AND status = 'pending'`,
        [req.params.id, shopId]
      )
      if (!found.rows[0]) {
        const err = new Error('ไม่พบคิว หรือทำเสร็จแล้ว')
        err.status = 404
        throw err
      }
      const row = found.rows[0]
      completedDate = row.booking_date
      const total = completeBookingTotal(row, req.body?.total)

      await client.query(
        `UPDATE bookings SET status = 'done', completed_at = NOW(), total = $3 WHERE id = $1 AND shop_id = $2`,
        [row.id, shopId, total]
      )

      if (row.paid_via === 'membership_credits') {
        creditSettlement = await deductMembershipCreditsOnComplete(client, {
          shopId,
          userId: row.user_id,
          membershipId: row.membership_id,
          depositCredits: row.membership_deposit_credits,
          total,
        })
      }

      return awardCompletionPoints(client, shopId, row.user_id, row.id, completionOverride)
    })

    let creditNote = ''
    if (creditSettlement?.deducted > 0 && creditSettlement.shortfall > 0) {
      creditNote = ` · หักเครดิต ${creditSettlement.deducted} บาท ยังขาด ${creditSettlement.shortfall} บาท`
    } else if (creditSettlement?.deducted > 0) {
      creditNote = ` · หักเครดิต ${creditSettlement.deducted} บาท`
    } else if (creditSettlement?.shortfall > 0) {
      creditNote = ` · เครดิตไม่พอ ยังต้องชำระ ${creditSettlement.shortfall} บาท`
    }
    const msg =
      awardedPoints > 0
        ? `เสร็จแล้ว! ลูกค้าได้รับ +${awardedPoints} แต้ม${creditNote}`
        : `เสร็จแล้ว!${creditNote}`
    res.json({ success: true, message: msg, completion_points: awardedPoints })
    emitBookingChanged(shopId, {
      type: 'completed',
      booking_id: req.params.id,
      booking_date: completedDate,
    })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.patch('/bookings/:id', async (req, res) => {
  if (!('total' in req.body)) {
    return res.status(400).json({ error: 'กรุณาระบุยอดเงิน' })
  }
  const total = Number(req.body.total)
  if (!Number.isFinite(total) || total < 0) {
    return res.status(400).json({ error: 'ยอดเงินไม่ถูกต้อง' })
  }

  const hasOptions = 'nailoption_ids' in req.body
  if (hasOptions && !Array.isArray(req.body.nailoption_ids)) {
    return res.status(400).json({ error: 'nailoption_ids ต้องเป็น array' })
  }

  const hasUserId = 'user_id' in req.body
  const userId = hasUserId ? req.body.user_id : null
  if (hasUserId && !userId) {
    return res.status(400).json({ error: 'กรุณาเลือกลูกค้า' })
  }

  const hasStartHour = 'start_hour' in req.body
  const startHourNum = hasStartHour ? Number(req.body.start_hour) : null
  if (hasStartHour && !Number.isInteger(startHourNum)) {
    return res.status(400).json({ error: 'start_hour ไม่ถูกต้อง' })
  }

  const hasBookingDate = 'booking_date' in req.body
  const bookingDate = hasBookingDate ? String(req.body.booking_date) : null
  if (hasBookingDate && !/^\d{4}-\d{2}-\d{2}$/.test(bookingDate)) {
    return res.status(400).json({ error: 'รูปแบบวันที่ไม่ถูกต้อง' })
  }

  try {
    const shopId = req.shop.id
    const booking = await withTransaction(async (client) => {
      const existing = await client.query(
        `SELECT id, booking_date, start_hour, start_minute, end_hour, end_minute, status, staff_id FROM bookings WHERE id = $1 AND shop_id = $2 FOR UPDATE`,
        [req.params.id, shopId]
      )
      if (existing.rowCount === 0) throw { status: 404, message: 'ไม่พบคิว' }
      const row = existing.rows[0]
      if (row.status === 'cancelled') {
        throw { status: 404, message: 'ไม่พบคิว หรือไม่สามารถแก้ไขได้' }
      }

      const effectiveDate = hasBookingDate ? bookingDate : String(row.booking_date).slice(0, 10)
      const dateChanged = hasBookingDate && bookingDate !== String(row.booking_date).slice(0, 10)

      if (hasUserId) {
        const userRes = await client.query(`SELECT id FROM users WHERE id = $1`, [userId])
        if (!userRes.rows.length) {
          throw { status: 400, message: 'ไม่พบลูกค้าที่เลือก' }
        }
      }

      const optionIds = hasOptions ? normalizeOptionIds(req.body.nailoption_ids) : null
      if (optionIds !== null) {
        if (!optionIds.length) {
          throw { status: 400, message: 'กรุณาเลือกบริการอย่างน้อย 1 รายการ' }
        }
        const isValidOptions = await validateOptionIds(client, shopId, optionIds, null)
        if (!isValidOptions) {
          throw { status: 400, message: 'รายการบริการที่เลือกไม่ถูกต้อง' }
        }
        const requiredError = await validateRequiredOptions(client, shopId, optionIds, effectiveDate)
        if (requiredError) {
          throw { status: 400, message: requiredError }
        }
      }

      let effectiveSlot = null
      let slotHours = null
      const currentOptionsRes = await client.query(
        `SELECT nailoption_id FROM booking_nailoptions WHERE booking_id = $1`,
        [req.params.id]
      )
      const currentOptionIds = currentOptionsRes.rows.map((r) => r.nailoption_id)
      const effectiveOptionIds = optionIds !== null ? optionIds : currentOptionIds
      const sameOptionIds = (a, b) => {
        const left = [...new Set((a || []).map(String))].sort()
        const right = [...new Set((b || []).map(String))].sort()
        return left.length === right.length && left.every((id, i) => id === right[i])
      }
      const optionsUnchanged = optionIds === null || sameOptionIds(optionIds, currentOptionIds)

      const wantsShorten = req.body?.shorten_end === true
      slotHours = await getBookingSlotHours(client, shopId)
      const existingSlot = normalizeSlotInput(row, slotHours)
      const requestedStartM = hasStartHour
        ? Number(req.body.start_hour) * 60 + Number(req.body.start_minute ?? 0)
        : existingSlot?.startM
      const requestedEndProvided = req.body.end_hour != null
      const requestedEndM = requestedEndProvided
        ? Number(req.body.end_hour) * 60 + Number(req.body.end_minute ?? 0)
        : null
      const startUnchanged = Boolean(
        existingSlot && requestedStartM === existingSlot.startM
      )
      const endUnchanged = !requestedEndProvided || requestedEndM === existingSlot?.endM
      // แก้ยอด/ลูกค้า/บริการเดิมโดยไม่ย้ายวัน-เวลา — ต้องไม่ไปคำนวณ end ใหม่ (โดยเฉพาะคิว done)
      const preserveExistingTimes =
        !dateChanged &&
        startUnchanged &&
        endUnchanged &&
        !wantsShorten &&
        optionsUnchanged

      const shouldFinalizeSlot =
        !preserveExistingTimes &&
        (hasStartHour || hasBookingDate || optionIds !== null || wantsShorten)

      if (shouldFinalizeSlot && wantsShorten) {
        const shortened = await finalizeShortenedBookingSlot(
          client,
          shopId,
          effectiveDate,
          req.body,
          effectiveOptionIds,
          row,
          row.staff_id
        )
        if (shortened.error) {
          throw { status: 400, message: shortened.error }
        }
        effectiveSlot = shortened.slot
        slotHours = shortened.slotHours
        await assertSlotNotBlocked(client, shopId, effectiveDate, effectiveSlot)
        await assertSlotAvailable(client, shopId, effectiveDate, effectiveSlot, req.params.id, row.staff_id)
      } else if (shouldFinalizeSlot) {
        const slotBody = {
          start_hour: hasStartHour ? req.body.start_hour : row.start_hour,
          start_minute: hasStartHour
            ? (req.body.start_minute ?? 0)
            : (row.start_minute ?? 0),
        }
        // คง end เดิมเป็นฐาน — ถ้าไม่ส่งมา (เช่น กดบันทึกจากฟอร์มแก้ยอด) จะได้ไม่ถูกขยายตามสล็อตร้าน
        if (requestedEndProvided) {
          slotBody.end_hour = req.body.end_hour
          slotBody.end_minute = req.body.end_minute ?? 0
        } else if (row.end_hour != null) {
          slotBody.end_hour = row.end_hour
          slotBody.end_minute = row.end_minute ?? 0
        }

        const keepingSameStart =
          !dateChanged &&
          existingSlot &&
          Number(slotBody.start_hour) * 60 + Number(slotBody.start_minute ?? 0) === existingSlot.startM &&
          (req.body.end_hour == null ||
            (Number(req.body.end_hour) * 60 + Number(req.body.end_minute ?? 0) === existingSlot.endM))
        // คิวทำเสร็จแล้วที่ไม่ได้ย้ายวัน/เวลา — อนุญาตแก้ยอด/ลูกค้า/บริการโดยไม่บังคับว่าช่วงเดิมยังเปิดรับอยู่
        const relaxHoursForDone = row.status === 'done' && keepingSameStart

        if (!relaxHoursForDone) {
          const slotError = await validateBookingSlot(
            client,
            shopId,
            effectiveDate,
            slotBody,
            slotHours,
            req.params.id,
            row.staff_id
          )
          if (slotError) {
            throw { status: 400, message: slotError }
          }
        }

        const finalized = await finalizeBookingSlotWithServices(
          client,
          shopId,
          effectiveDate,
          slotBody,
          effectiveOptionIds,
          req.params.id,
          row.staff_id
        )
        if (finalized.error) {
          throw { status: 400, message: finalized.error }
        }
        effectiveSlot = finalized.slot
        slotHours = finalized.slotHours

        const slotChanged = !existingSlot
          || effectiveSlot.startM !== existingSlot.startM
          || effectiveSlot.endM !== existingSlot.endM

        if (!relaxHoursForDone || slotChanged) {
          await assertSlotNotBlocked(client, shopId, effectiveDate, effectiveSlot)
        }
        if (dateChanged || slotChanged) {
          await assertSlotAvailable(client, shopId, effectiveDate, effectiveSlot, req.params.id, row.staff_id)
        }
      }

      const updates = ['total = $1']
      const params = [total]
      let paramIdx = 2

      if (hasUserId) {
        updates.push(`user_id = $${paramIdx}`)
        params.push(userId)
        paramIdx += 1
      }

      if (hasBookingDate) {
        updates.push(`booking_date = $${paramIdx}`)
        params.push(bookingDate)
        paramIdx += 1
      }

      if (hasStartHour && effectiveSlot) {
        updates.push(`start_hour = $${paramIdx}`)
        params.push(effectiveSlot.startHour)
        paramIdx += 1
        updates.push(`start_minute = $${paramIdx}`)
        params.push(effectiveSlot.startMinute)
        paramIdx += 1
        updates.push(`end_hour = $${paramIdx}`)
        params.push(effectiveSlot.endHour)
        paramIdx += 1
        updates.push(`end_minute = $${paramIdx}`)
        params.push(effectiveSlot.endMinute)
        paramIdx += 1
      } else if ((hasBookingDate || optionIds !== null || wantsShorten) && effectiveSlot) {
        updates.push(`start_hour = $${paramIdx}`)
        params.push(effectiveSlot.startHour)
        paramIdx += 1
        updates.push(`start_minute = $${paramIdx}`)
        params.push(effectiveSlot.startMinute)
        paramIdx += 1
        updates.push(`end_hour = $${paramIdx}`)
        params.push(effectiveSlot.endHour)
        paramIdx += 1
        updates.push(`end_minute = $${paramIdx}`)
        params.push(effectiveSlot.endMinute)
        paramIdx += 1
      }

      params.push(req.params.id, shopId)
      const idParam = paramIdx
      const shopParam = paramIdx + 1

      const result = await client.query(
        `
          UPDATE bookings
          SET ${updates.join(', ')}
          WHERE id = $${idParam}
            AND shop_id = $${shopParam}
            AND status != 'cancelled'
          RETURNING id, user_id, booking_date, start_hour, start_minute, end_hour, end_minute, status, total, created_at, completed_at
        `,
        params
      )

      if (optionIds !== null) {
        await syncBookingOptions(client, req.params.id, optionIds)
      }

      const optionsResult = await client.query(
        `
          SELECT n.id, n.option_name
          FROM booking_nailoptions bn
          JOIN nailoption n ON n.id = bn.nailoption_id
          WHERE bn.booking_id = $1
          ORDER BY n.option_name ASC
        `,
        [req.params.id]
      )

      return {
        ...result.rows[0],
        nail_options: optionsResult.rows.map((o) => ({
          id: o.id,
          option_name: o.option_name,
        })),
      }
    })

    res.json({ success: true, message: 'บันทึกแล้ว', booking })
    emitBookingChanged(shopId, {
      type: 'updated',
      booking_id: booking.id,
      booking_date: booking.booking_date,
    })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    if (err.code === '23505') {
      return res.status(409).json({ error: 'เวลานี้ถูกจองแล้ว กรุณาเลือกเวลาอื่น' })
    }
    res.status(500).json({ error: err.message })
  }
})

router.get('/users', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const showAllUsers = req.shop.slug === 'default'
    const bookedScope = String(req.query.booked_scope || 'all').trim()
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 200)
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0)
    const q = String(req.query.q || '').trim()
    const bookingLookup = req.query.lookup === 'booking'

    const params = [shopId]
    const filters = []

    if (showAllUsers && bookedScope === 'default_shop' && req.isSuperAdmin) {
      filters.push(`EXISTS (
        SELECT 1 FROM bookings b_default_scope
        WHERE b_default_scope.user_id = u.id AND b_default_scope.shop_id = $1
      )`)
    }

    if (!showAllUsers) {
      const scopeFilter = `(
        EXISTS (
          SELECT 1 FROM shop_admins sa_scope
          WHERE sa_scope.user_id = u.id AND sa_scope.shop_id = $1
        )
        OR EXISTS (
          SELECT 1 FROM bookings b_scope
          WHERE b_scope.user_id = u.id AND b_scope.shop_id = $1
        )
      )`
      const lookupPhone = normalizeRegisterPhone(q)
      if (bookingLookup && q) {
        // Customers are global; a branch may book someone new only by their exact phone/email, not browse everyone.
        params.push(q.toLowerCase())
        const exactParam = `$${params.length}`
        params.push(/^0\d{9}$/.test(lookupPhone) ? lookupPhone : '')
        const phoneParam = `$${params.length}`
        filters.push(`(
          ${scopeFilter}
          OR LOWER(COALESCE(u.email, '')) = ${exactParam}
          OR LOWER(COALESCE(u.gmail, '')) = ${exactParam}
          OR (${phoneParam} <> '' AND u.provider = 'phone' AND u.provider_id = ${phoneParam})
        )`)
      } else {
        filters.push(scopeFilter)
      }
    }

    if (q) {
      params.push(`%${q}%`)
      const searchParam = `$${params.length}`
      const phoneDigits = q.replace(/\D/g, '')
      params.push(phoneDigits.length >= 3 ? `%${phoneDigits}%` : `%${q}%`)
      const phoneSearchParam = `$${params.length}`
      filters.push(`(
        u.name ILIKE ${searchParam}
        OR COALESCE(u.email, '') ILIKE ${searchParam}
        OR COALESCE(u.gmail, '') ILIKE ${searchParam}
        OR COALESCE(u.provider_id, '') ILIKE ${searchParam}
        OR COALESCE(u.provider_id, '') ILIKE ${phoneSearchParam}
      )`)
    }

    const whereClause = filters.length ? `WHERE ${filters.join(' AND ')}` : ''

    const baseCte = `
      WITH user_stats AS (
      SELECT
          u.id, u.name, u.email, u.avatar_url, u.provider, u.provider_id, u.admin_note,
          u.is_admin, COALESCE(sup.total_points, 0) AS total_points, u.created_at,
        COUNT(b.id)::int AS total_bookings,
          SUM(CASE WHEN b.status = 'done' THEN 1 ELSE 0 END)::int AS completed_bookings,
          SUM(CASE WHEN b.status = 'cancelled' THEN 1 ELSE 0 END)::int AS cancelled_bookings,
          (
            SELECT bool_or(s.slug = 'default')
            FROM shop_admins sa
            JOIN shops s ON s.id = sa.shop_id
            WHERE sa.user_id = u.id
          ) AS is_super_admin,
          (
            SELECT s.slug
            FROM shop_admins sa
            JOIN shops s ON s.id = sa.shop_id
            WHERE sa.user_id = u.id
            ORDER BY CASE WHEN s.slug = 'default' THEN 0 ELSE 1 END, s.slug
            LIMIT 1
          ) AS admin_shop_slug
      FROM users u
        LEFT JOIN bookings b ON b.user_id = u.id AND b.shop_id = $1
        LEFT JOIN shop_user_points sup ON sup.user_id = u.id AND sup.shop_id = $1
        ${whereClause}
        GROUP BY u.id, u.name, u.email, u.avatar_url, u.provider, u.provider_id, u.admin_note, u.is_admin, sup.total_points, u.created_at
      )
    `

    const countResult = await pool.query(
      `${baseCte} SELECT COUNT(*)::int AS total FROM user_stats`,
      params
    )
    const total = countResult.rows[0]?.total ?? 0

    params.push(limit, offset)
    const limitParam = `$${params.length - 1}`
    const offsetParam = `$${params.length}`

    const result = await pool.query(
      `${baseCte}
       SELECT * FROM user_stats
       ORDER BY is_admin DESC, total_points DESC, created_at DESC
       LIMIT ${limitParam} OFFSET ${offsetParam}`,
      params
    )

    const users = result.rows.map((row) => ({
      ...row,
      is_super_admin: Boolean(row.is_super_admin),
      admin_shop_slug: row.is_admin ? (row.admin_shop_slug || null) : null,
    }))

    res.json({
      users,
      total,
      limit,
      offset,
      has_more: offset + users.length < total,
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/users/:id/bookings', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const userRes = await pool.query(
      `SELECT u.id, u.name, u.email, u.provider, u.provider_id, COALESCE(sup.total_points, 0) AS total_points, u.created_at
       FROM users u
       LEFT JOIN shop_user_points sup ON sup.user_id = u.id AND sup.shop_id = $2
       WHERE u.id = $1`,
      [req.params.id, shopId]
    )
    if (!userRes.rows[0]) {
      return res.status(404).json({ error: 'ไม่พบผู้ใช้' })
    }

    if (req.shop.slug !== 'default') {
      const scoped = await pool.query(
        `SELECT 1 FROM bookings WHERE user_id = $1 AND shop_id = $2 LIMIT 1`,
        [req.params.id, shopId]
      )
      if (!scoped.rows.length) {
        return res.status(404).json({ error: 'ไม่พบผู้ใช้ในสาขานี้' })
      }
    }

    const bookingsRes = await pool.query(
      `
        SELECT
          b.id,
          b.booking_date,
          b.start_hour,
          b.start_minute,
          b.end_hour,
          b.end_minute,
          b.status,
          b.created_at,
          b.completed_at,
          b.total
        FROM bookings b
        WHERE b.user_id = $1 AND b.shop_id = $2
        ORDER BY b.booking_date DESC, b.start_hour DESC
      `,
      [req.params.id, shopId]
    )

    const optionsRes = await pool.query(
      `
        SELECT b.id AS booking_id, n.id AS option_id, n.option_name
        FROM bookings b
        JOIN booking_nailoptions bn ON bn.booking_id = b.id
        JOIN nailoption n ON n.id = bn.nailoption_id
        WHERE b.user_id = $1 AND b.shop_id = $2
        ORDER BY b.booking_date DESC, b.start_hour DESC, n.option_name ASC
      `,
      [req.params.id, shopId]
    )

    const optionsByBookingId = {}
    for (const row of optionsRes.rows) {
      if (!optionsByBookingId[row.booking_id]) optionsByBookingId[row.booking_id] = []
      optionsByBookingId[row.booking_id].push({
        id: row.option_id,
        option_name: row.option_name,
      })
    }

    res.json({
      user: userRes.rows[0],
      bookings: bookingsRes.rows.map((item) => ({
        ...item,
        nail_options: optionsByBookingId[item.id] || [],
      })),
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.post('/users/staff', async (req, res) => {
  const name = String(req.body?.name || '').trim()
  const phone = normalizePhone(req.body?.phone)
  if (!name) return res.status(400).json({ error: 'กรุณาระบุชื่อ' })
  if (!phone || phone.length < 9) return res.status(400).json({ error: 'กรุณาระบุเบอร์โทรให้ถูกต้อง' })

  if (!req.isSuperAdmin && req.shop.slug === 'default') {
    return res.status(403).json({ error: 'แอดมินสาขาไม่สามารถเพิ่มช่างที่สาขาหลักได้' })
  }

  let adminShopSlug = req.isSuperAdmin
    ? String(req.body?.admin_shop_slug || 'default').trim().toLowerCase()
    : req.shop.slug

  if (!req.isSuperAdmin) {
    adminShopSlug = req.shop.slug
  }
  if (!req.isSuperAdmin && adminShopSlug === 'default') {
    return res.status(403).json({ error: 'เพิ่มช่างได้เฉพาะสาขาของคุณเท่านั้น' })
  }

  try {
    const pool = getPool()
    const shopRes = await pool.query(
      `SELECT id, slug, name FROM shops WHERE slug = $1 LIMIT 1`,
      [adminShopSlug]
    )
    if (!shopRes.rows[0]) {
      return res.status(400).json({ error: 'ไม่พบสาขาที่เลือก' })
    }

    const userRow = await withTransaction(async (client) => {
      const found = await client.query(
        `
          SELECT id, name, is_admin
          FROM users
          WHERE provider = 'phone'
            AND provider_id = $1
            AND lower(trim(name)) = lower(trim($2))
          LIMIT 1
        `,
        [phone, name]
      )

      let userId
      if (found.rows[0]) {
        userId = found.rows[0].id
        if (await userIsSuperAdmin(client, userId)) {
          throw { status: 403, message: 'ไม่สามารถจัดการแอดมินหลักได้' }
        }
        const targetSlug = await getUserAdminShopSlug(client, userId)
        if (targetSlug && targetSlug !== adminShopSlug) {
          throw { status: 403, message: 'ผู้ใช้นี้เป็นแอดมินสาขาอื่นอยู่แล้ว' }
        }
        if (found.rows[0].is_admin && targetSlug === adminShopSlug) {
          throw { status: 409, message: 'ผู้ใช้นี้เป็นแอดมินสาขานี้อยู่แล้ว' }
        }
        await client.query(`UPDATE users SET is_admin = true WHERE id = $1`, [userId])
      } else {
        const created = await client.query(
          `
            INSERT INTO users (name, email, avatar_url, provider, provider_id, is_admin)
            VALUES ($1, $2, NULL, 'phone', $3, true)
            RETURNING id
          `,
          [name, `${phone}@phone.local`, phone]
        )
        userId = created.rows[0].id
      }

      await syncShopAdminAssignment(client, userId, {
        isAdmin: true,
        adminShopSlug,
      })

      const full = await client.query(
        `
          SELECT id, name, email, avatar_url, provider, provider_id, admin_note, is_admin, total_points, created_at
          FROM users WHERE id = $1
        `,
        [userId]
      )
      return full.rows[0]
    })

    const enriched = await overlayShopPoints(pool, req.shop.id, await attachAdminShopFields(pool, userRow))
    res.status(201).json({
      success: true,
      user: {
        ...enriched,
        total_bookings: 0,
        completed_bookings: 0,
        cancelled_bookings: 0,
      },
    })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    if (err.code === '23505') {
      return res.status(409).json({ error: 'ชื่อและเบอร์นี้ถูกใช้แล้ว' })
    }
    res.status(500).json({ error: err.message })
  }
})

router.patch('/users/:id/set-admin', async (req, res) => {
  const { is_admin, admin_shop_slug } = req.body
  if (req.params.id === req.user.id && !is_admin) {
    return res.status(400).json({ error: 'ไม่สามารถถอดสิทธิ์แอดมินของตัวเองได้' })
  }
  const grant = Boolean(is_admin)
  try {
    const pool = getPool()
    const permission = await resolveAdminAssignmentPermission(pool, req, req.params.id, {
      grant,
      adminShopSlug: admin_shop_slug,
    })
    if (!permission.ok) {
      return res.status(permission.status || 403).json({ error: permission.error })
    }
    const slug = grant ? permission.slug : (permission.slug || req.shop.slug)
    await withTransaction(async (client) => {
      await client.query(`UPDATE users SET is_admin = $1 WHERE id = $2`, [grant, req.params.id])
      await syncShopAdminAssignment(client, req.params.id, {
        isAdmin: grant,
        adminShopSlug: slug,
      })
    })
    res.json({ success: true, admin_shop_slug: grant ? slug : null })
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message })
  }
})

router.patch('/users/:id', async (req, res) => {
  const has = (key) => Object.prototype.hasOwnProperty.call(req.body, key)
  const fields = []
  const params = []

  if (has('name')) {
    const name = String(req.body.name || '').trim()
    if (!name) return res.status(400).json({ error: 'กรุณาระบุชื่อ' })
    params.push(name)
    fields.push(`name = $${params.length}`)
  }

  if (has('email')) {
    const email = String(req.body.email || '').trim()
    if (!email) return res.status(400).json({ error: 'กรุณาระบุอีเมล' })
    params.push(email)
    fields.push(`email = $${params.length}`)
  }

  let nextShopPoints = null
  if (has('total_points')) {
    const totalPoints = Number(req.body.total_points)
    if (!Number.isInteger(totalPoints) || totalPoints < 0) {
      return res.status(400).json({ error: 'แต้มต้องเป็นจำนวนเต็มที่ไม่ติดลบ' })
    }
    nextShopPoints = totalPoints
  }

  if (has('admin_note')) {
    const adminNote = String(req.body.admin_note || '').trim() || null
    params.push(adminNote)
    fields.push(`admin_note = $${params.length}`)
  }

  if (has('is_admin')) {
    if (req.params.id === req.user.id && !req.body.is_admin) {
      return res.status(400).json({ error: 'ไม่สามารถถอดสิทธิ์แอดมินของตัวเองได้' })
    }
    params.push(Boolean(req.body.is_admin))
    fields.push(`is_admin = $${params.length}`)
  }

  if (!fields.length && nextShopPoints == null && !has('login_id') && !has('admin_shop_slug')) {
    return res.status(400).json({ error: 'ไม่มีข้อมูลให้แก้ไข' })
  }

  if (has('admin_shop_slug') || (has('is_admin') && req.body.is_admin)) {
    try {
      const pool = getPool()
      const grant = has('is_admin') ? Boolean(req.body.is_admin) : true
      const permission = await resolveAdminAssignmentPermission(pool, req, req.params.id, {
        grant,
        adminShopSlug: req.body.admin_shop_slug,
      })
      if (!permission.ok) {
        return res.status(permission.status || 403).json({ error: permission.error })
      }
      req.resolvedAdminShopSlug = permission.slug
    } catch (err) {
      return res.status(500).json({ error: err.message })
    }
  } else if (has('is_admin') && !req.body.is_admin) {
    try {
      const pool = getPool()
      const permission = await resolveAdminAssignmentPermission(pool, req, req.params.id, {
        grant: false,
        adminShopSlug: null,
      })
      if (!permission.ok) {
        return res.status(permission.status || 403).json({ error: permission.error })
      }
    } catch (err) {
      return res.status(500).json({ error: err.message })
    }
  }

  try {
    const pool = getPool()
    const existing = await pool.query(
      `SELECT provider, provider_id, email, name FROM users WHERE id = $1`,
      [req.params.id]
    )
    if (!existing.rows.length) {
      return res.status(404).json({ error: 'ไม่พบผู้ใช้' })
    }
    const current = existing.rows[0]

    if (has('login_id')) {
      if (current.provider !== 'phone') {
        return res.status(400).json({ error: 'แก้ไขรหัสล็อกอินได้เฉพาะบัญชีเบอร์โทร' })
      }
      const phone = normalizePhone(req.body.login_id)
      if (!phone) {
        return res.status(400).json({ error: 'กรุณาระบุเบอร์โทร' })
      }
      const dup = await pool.query(
        `SELECT id FROM users
         WHERE provider = 'phone' AND provider_id = $1 AND lower(trim(name)) = lower(trim($2)) AND id != $3
         LIMIT 1`,
        [phone, has('name') ? String(req.body.name).trim() : current.name, req.params.id]
      )
      if (dup.rows.length) {
        return res.status(409).json({ error: 'ชื่อและเบอร์นี้ถูกใช้แล้ว' })
      }
      params.push(phone)
      fields.push(`provider_id = $${params.length}`)
      if (!has('email') && String(current.email || '').endsWith('@phone.local')) {
        params.push(`${phone}@phone.local`)
        fields.push(`email = $${params.length}`)
      }
    }

    if (!fields.length) {
      if (!has('admin_shop_slug') && nextShopPoints == null) {
        return res.status(400).json({ error: 'ไม่มีข้อมูลให้แก้ไข' })
      }
      if (has('admin_shop_slug')) {
        const current = await pool.query(`SELECT is_admin FROM users WHERE id = $1`, [req.params.id])
        if (!current.rows[0]?.is_admin) {
          return res.status(400).json({ error: 'ผู้ใช้นี้ยังไม่ใช่แอดมิน' })
        }
        await syncShopAdminAssignment(pool, req.params.id, {
          isAdmin: true,
          adminShopSlug: req.resolvedAdminShopSlug || req.body.admin_shop_slug || 'default',
        })
      }
      if (nextShopPoints != null) {
        await setShopPoints(pool, req.shop.id, req.params.id, nextShopPoints)
      }
      const shopId = req.shop.id
      const stats = await pool.query(
        `
          SELECT
            COUNT(*)::int AS total_bookings,
            SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END)::int AS completed_bookings,
            SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END)::int AS cancelled_bookings
          FROM bookings
          WHERE user_id = $1 AND shop_id = $2
        `,
        [req.params.id, shopId]
      )
      const fullUser = await pool.query(
        `SELECT id, name, email, avatar_url, provider, provider_id, admin_note, is_admin, total_points, created_at
         FROM users WHERE id = $1`,
        [req.params.id]
      )
      const enriched = await overlayShopPoints(
        pool,
        shopId,
        await attachAdminShopFields(pool, fullUser.rows[0])
      )
      return res.json({
        success: true,
        user: {
          ...enriched,
          total_bookings: stats.rows[0]?.total_bookings || 0,
          completed_bookings: stats.rows[0]?.completed_bookings || 0,
          cancelled_bookings: stats.rows[0]?.cancelled_bookings || 0,
        },
      })
    }

    params.push(req.params.id)

    const result = await pool.query(
      `
        UPDATE users
        SET ${fields.join(', ')}
        WHERE id = $${params.length}
        RETURNING id, name, email, avatar_url, provider, provider_id, admin_note, is_admin, total_points, created_at
      `,
      params
    )

    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'ไม่พบผู้ใช้' })
    }

    const userId = req.params.id
    if (has('is_admin') || has('admin_shop_slug')) {
      const adminFlag = has('is_admin') ? Boolean(req.body.is_admin) : result.rows[0].is_admin
      if (adminFlag) {
        await syncShopAdminAssignment(pool, userId, {
          isAdmin: true,
          adminShopSlug: req.resolvedAdminShopSlug || req.body.admin_shop_slug || 'default',
        })
      } else if (has('is_admin')) {
        await pool.query(`DELETE FROM shop_admins WHERE user_id = $1`, [userId])
      }
    }

    const user = result.rows[0]
    const shopId = req.shop.id
    if (nextShopPoints != null) {
      await setShopPoints(pool, shopId, user.id, nextShopPoints)
    }
    const stats = await pool.query(
      `
        SELECT
          COUNT(*)::int AS total_bookings,
          SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END)::int AS completed_bookings,
          SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END)::int AS cancelled_bookings
        FROM bookings
        WHERE user_id = $1 AND shop_id = $2
      `,
      [user.id, shopId]
    )

    const enriched = await overlayShopPoints(pool, shopId, await attachAdminShopFields(pool, user))

    res.json({
      success: true,
      user: {
        ...enriched,
        total_bookings: stats.rows[0]?.total_bookings || 0,
        completed_bookings: stats.rows[0]?.completed_bookings || 0,
        cancelled_bookings: stats.rows[0]?.cancelled_bookings || 0,
      },
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.delete('/users/:id', async (req, res) => {
  const userId = req.params.id
  if (userId === req.user.id) {
    return res.status(400).json({ error: 'ไม่สามารถลบบัญชีของตัวเองได้' })
  }
  try {
    const shopId = req.shop.id
    await withTransaction(async (client) => {
      const userRes = await client.query(
        `SELECT id, is_admin FROM users WHERE id = $1`,
        [userId]
      )
      if (!userRes.rows.length) {
        const err = new Error('ไม่พบผู้ใช้')
        err.status = 404
        throw err
      }
      if (userRes.rows[0].is_admin) {
        const err = new Error('ไม่สามารถลบบัญชีแอดมินได้')
        err.status = 400
        throw err
      }
      await client.query(
        `DELETE FROM point_logs WHERE user_id = $1 AND booking_id IN (SELECT id FROM bookings WHERE user_id = $1 AND shop_id = $2)`,
        [userId, shopId]
      )
      await client.query(
        `DELETE FROM booking_nailoptions
         WHERE booking_id IN (SELECT id FROM bookings WHERE user_id = $1 AND shop_id = $2)`,
        [userId, shopId]
      )
      await client.query(`DELETE FROM bookings WHERE user_id = $1 AND shop_id = $2`, [userId, shopId])
      await client.query(`DELETE FROM shop_user_points WHERE user_id = $1`, [userId])
      await client.query(`DELETE FROM coupons WHERE user_id = $1`, [userId])
      await client.query(`DELETE FROM users WHERE id = $1`, [userId])
    })
    res.json({ success: true })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

// ─── Service categories (หมวดหมู่บริการ) ─────────────────────

const NAILOPTION_OPTION_FIELDS = `
  n.id, n.option_name, n.description, n.price, n.duration_min, n.is_active, n.is_required, n.color,
  n.show_from_date, n.show_to_date, n.sort_order, n.category_id,
  c.name AS category_name, COALESCE(c.sort_order, 9999) AS category_sort_order,
  n.created_at, n.updated_at
`

const NAILOPTION_OPTION_JOINS = `
  FROM nailoption n
  LEFT JOIN service_categories c ON c.id = n.category_id AND c.shop_id = n.shop_id
`

async function resolveCategoryId(pool, shopId, categoryId) {
  if (categoryId == null || categoryId === '') return null
  const id = String(categoryId).trim()
  if (!id) return null
  const result = await pool.query(
    `SELECT id FROM service_categories WHERE id = $1 AND shop_id = $2 LIMIT 1`,
    [id, shopId]
  )
  if (!result.rows[0]) return { error: 'ไม่พบหมวดหมู่' }
  return id
}

router.get('/service-categories', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const result = await pool.query(
      `
      SELECT id, name, description, sort_order, is_active, created_at, updated_at
      FROM service_categories
      WHERE shop_id = $1
      ORDER BY sort_order ASC, name ASC
    `,
      [shopId]
    )
    res.json(result.rows)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.post('/service-categories', async (req, res) => {
  const name = String(req.body?.name || '').trim()
  const description = String(req.body?.description || '').trim() || null
  const sort_order = Number(req.body?.sort_order ?? 0)
  const is_active = req.body?.is_active !== false

  if (!name) return res.status(400).json({ error: 'กรุณาระบุชื่อหมวดหมู่' })

  try {
    const pool = getPool()
    const shopId = req.shop.id
    const result = await pool.query(
      `
        INSERT INTO service_categories (shop_id, name, description, sort_order, is_active)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id, name, description, sort_order, is_active, created_at, updated_at
      `,
      [shopId, name, description, sort_order, is_active]
    )
    emitShopLive(shopId, 'options')
    res.status(201).json({ success: true, category: result.rows[0] })
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'ชื่อหมวดหมู่ซ้ำ กรุณาใช้ชื่ออื่น' })
    }
    res.status(500).json({ error: err.message })
  }
})

router.patch('/service-categories/:id', async (req, res) => {
  const name = String(req.body?.name || '').trim()
  const description = String(req.body?.description || '').trim() || null
  const sort_order = Number(req.body?.sort_order ?? 0)
  const is_active = Boolean(req.body?.is_active)

  if (!name) return res.status(400).json({ error: 'กรุณาระบุชื่อหมวดหมู่' })

  try {
    const pool = getPool()
    const shopId = req.shop.id
    const result = await pool.query(
      `
        UPDATE service_categories
        SET
          name = $1,
          description = $2,
          sort_order = $3,
          is_active = $4,
          updated_at = NOW()
        WHERE id = $5 AND shop_id = $6
        RETURNING id, name, description, sort_order, is_active, created_at, updated_at
      `,
      [name, description, sort_order, is_active, req.params.id, shopId]
    )
    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'ไม่พบหมวดหมู่' })
    }
    emitShopLive(shopId, 'options')
    res.json({ success: true, category: result.rows[0] })
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'ชื่อหมวดหมู่ซ้ำ กรุณาใช้ชื่ออื่น' })
    }
    res.status(500).json({ error: err.message })
  }
})

router.delete('/service-categories/:id', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const result = await pool.query(
      `DELETE FROM service_categories WHERE id = $1 AND shop_id = $2`,
      [req.params.id, shopId]
    )
    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'ไม่พบหมวดหมู่' })
    }
    emitShopLive(shopId, 'options')
    res.json({ success: true, message: 'ลบหมวดหมู่แล้ว' })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// ─── Nailoption CRUD ───────────────────────────────────────────

function parseOptionalDate(value) {
  if (value == null || value === '') return null
  const date = String(value).trim().slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return { error: 'รูปแบบวันที่ไม่ถูกต้อง (YYYY-MM-DD)' }
  }
  return date
}

function validateShowDateRange(showFrom, showTo) {
  if (showFrom && showTo && showFrom > showTo) {
    return { error: 'วันเริ่มแสดงต้องไม่เกินวันสิ้นสุดแสดง' }
  }
  return null
}

function parseOptionalColor(value) {
  if (value == null || value === '') return null
  const color = String(value).trim()
  if (!/^#[0-9A-Fa-f]{6}$/.test(color)) {
    return { error: 'color ต้องเป็นรูปแบบ #RRGGBB' }
  }
  return color
}

router.get('/nailoptions', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const result = await pool.query(
      `
      SELECT ${NAILOPTION_OPTION_FIELDS}
      ${NAILOPTION_OPTION_JOINS}
      WHERE n.shop_id = $1
      ORDER BY category_sort_order ASC, n.sort_order ASC, n.created_at ASC, n.option_name ASC
    `,
      [shopId]
    )
    res.json(result.rows)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.post('/nailoptions', async (req, res) => {
  const option_name = String(req.body?.option_name || '').trim()
  const description = String(req.body?.description || '').trim() || null
  const price = Number(req.body?.price)
  const duration_min = Number(req.body?.duration_min)
  const is_active = req.body?.is_active !== false
  const is_required = Boolean(req.body?.is_required)
  const showFromParsed = parseOptionalDate(req.body?.show_from_date)
  const showToParsed = parseOptionalDate(req.body?.show_to_date)
  const colorParsed = parseOptionalColor(req.body?.color)

  if (!option_name) return res.status(400).json({ error: 'กรุณาระบุชื่อบริการ' })
  if (!Number.isFinite(price) || price < 0) {
    return res.status(400).json({ error: 'ราคาไม่ถูกต้อง' })
  }
  if (!Number.isFinite(duration_min) || duration_min < 0) {
    return res.status(400).json({ error: 'ระยะเวลา (นาที) ต้องไม่ติดลบ' })
  }
  if (showFromParsed?.error) return res.status(400).json({ error: showFromParsed.error })
  if (showToParsed?.error) return res.status(400).json({ error: showToParsed.error })
  if (colorParsed?.error) return res.status(400).json({ error: colorParsed.error })
  const rangeError = validateShowDateRange(showFromParsed, showToParsed)
  if (rangeError) return res.status(400).json(rangeError)

  try {
    const pool = getPool()
    const shopId = req.shop.id
    const categoryParsed = await resolveCategoryId(pool, shopId, req.body?.category_id)
    if (categoryParsed?.error) return res.status(400).json({ error: categoryParsed.error })
    const orderRes = await pool.query(
      `SELECT COALESCE(MAX(sort_order), 0) + 1 AS next_order FROM nailoption WHERE shop_id = $1`,
      [shopId]
    )
    const sort_order = Number(orderRes.rows[0]?.next_order) || 1
    const result = await pool.query(
      `
        INSERT INTO nailoption (
          shop_id, option_name, description, price, duration_min, is_active, is_required, color,
          show_from_date, show_to_date, sort_order, category_id
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        RETURNING id, option_name, description, price, duration_min, is_active, is_required, color,
                  show_from_date, show_to_date, sort_order, category_id, created_at, updated_at
      `,
      [shopId, option_name, description, price, duration_min, is_active, is_required, colorParsed, showFromParsed, showToParsed, sort_order, categoryParsed]
    )
    emitShopLive(shopId, 'options')
    res.status(201).json({ success: true, option: result.rows[0] })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.patch('/nailoptions/:id', async (req, res) => {
  const option_name = String(req.body?.option_name || '').trim()
  const description = String(req.body?.description || '').trim() || null
  const price = Number(req.body?.price)
  const duration_min = Number(req.body?.duration_min)
  const is_active = Boolean(req.body?.is_active)
  const is_required = Boolean(req.body?.is_required)
  const showFromParsed = parseOptionalDate(req.body?.show_from_date)
  const showToParsed = parseOptionalDate(req.body?.show_to_date)
  const colorParsed = parseOptionalColor(req.body?.color)

  if (!option_name) return res.status(400).json({ error: 'กรุณาระบุชื่อบริการ' })
  if (!Number.isFinite(price) || price < 0) {
    return res.status(400).json({ error: 'ราคาไม่ถูกต้อง' })
  }
  if (!Number.isFinite(duration_min) || duration_min < 0) {
    return res.status(400).json({ error: 'ระยะเวลา (นาที) ต้องไม่ติดลบ' })
  }
  if (showFromParsed?.error) return res.status(400).json({ error: showFromParsed.error })
  if (showToParsed?.error) return res.status(400).json({ error: showToParsed.error })
  if (colorParsed?.error) return res.status(400).json({ error: colorParsed.error })
  const rangeError = validateShowDateRange(showFromParsed, showToParsed)
  if (rangeError) return res.status(400).json(rangeError)

  try {
    const pool = getPool()
    const shopId = req.shop.id
    const categoryParsed = await resolveCategoryId(pool, shopId, req.body?.category_id)
    if (categoryParsed?.error) return res.status(400).json({ error: categoryParsed.error })
    const result = await pool.query(
      `
        UPDATE nailoption
        SET
          option_name = $1,
          description = $2,
          price = $3,
          duration_min = $4,
          is_active = $5,
          is_required = $6,
          color = $7,
          show_from_date = $8,
          show_to_date = $9,
          category_id = $10,
          updated_at = NOW()
        WHERE id = $11 AND shop_id = $12
        RETURNING id, option_name, description, price, duration_min, is_active, is_required, color,
                  show_from_date, show_to_date, sort_order, category_id, created_at, updated_at
      `,
      [option_name, description, price, duration_min, is_active, is_required, colorParsed, showFromParsed, showToParsed, categoryParsed, req.params.id, shopId]
    )

    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'ไม่พบรายการบริการ' })
    }

    emitShopLive(shopId, 'options')
    res.json({ success: true, option: result.rows[0] })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.patch('/nailoptions/:id/move', async (req, res) => {
  const direction = req.body?.direction === 'down' ? 'down' : 'up'
  const scopeDate = req.body?.date
  const scopeEveryDay = req.body?.scope === 'everyday'

  if (scopeDate && !/^\d{4}-\d{2}-\d{2}$/.test(String(scopeDate))) {
    return res.status(400).json({ error: 'date ต้องเป็น YYYY-MM-DD' })
  }

  try {
    const shopId = req.shop.id
    await withTransaction(async (client) => {
      let listRes
      if (scopeEveryDay) {
        listRes = await client.query(
          `
            SELECT id, sort_order
            FROM nailoption
            WHERE shop_id = $1 AND show_from_date IS NULL AND show_to_date IS NULL
            ORDER BY sort_order ASC, created_at ASC, option_name ASC
            FOR UPDATE
          `,
          [shopId]
        )
      } else if (scopeDate) {
        listRes = await client.query(
          `
            SELECT id, sort_order
            FROM nailoption
            WHERE shop_id = $1
              AND (show_from_date IS NULL OR show_from_date <= $2)
              AND (show_to_date IS NULL OR show_to_date >= $2)
            ORDER BY sort_order ASC, created_at ASC, option_name ASC
            FOR UPDATE
          `,
          [shopId, scopeDate]
        )
      } else {
        listRes = await client.query(
          `
            SELECT id, sort_order
            FROM nailoption
            WHERE shop_id = $1
            ORDER BY sort_order ASC, created_at ASC, option_name ASC
            FOR UPDATE
          `,
          [shopId]
        )
      }

      const list = listRes.rows
      const index = list.findIndex((row) => row.id === req.params.id)
      if (index === -1) {
        const err = new Error('ไม่พบรายการบริการในรายการที่จัดลำดับ')
        err.status = 404
        throw err
      }

      const swapIndex = direction === 'up' ? index - 1 : index + 1
      if (swapIndex < 0 || swapIndex >= list.length) return

      const current = list[index]
      const neighbor = list[swapIndex]

      await client.query(
        `UPDATE nailoption SET sort_order = $1, updated_at = NOW() WHERE id = $2 AND shop_id = $3`,
        [neighbor.sort_order, current.id, shopId]
      )
      await client.query(
        `UPDATE nailoption SET sort_order = $1, updated_at = NOW() WHERE id = $2 AND shop_id = $3`,
        [current.sort_order, neighbor.id, shopId]
      )
    })

    emitShopLive(shopId, 'options')
    res.json({ success: true, message: 'จัดลำดับแล้ว' })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.delete('/nailoptions/:id', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const optionId = req.params.id

    const activeUse = await pool.query(
      `
        SELECT 1
        FROM booking_nailoptions bn
        JOIN bookings b ON b.id = bn.booking_id
        WHERE bn.nailoption_id = $1
          AND b.shop_id = $2
          AND b.status IN ('awaiting_payment', 'pending')
        LIMIT 1
      `,
      [optionId, shopId]
    )

    if (activeUse.rows.length > 0) {
      return res.status(409).json({
        error:
          'บริการนี้ยังถูกใช้ในคิวที่รอชำระหรือรอให้บริการ ให้ปิดการใช้งาน (ไม่แสดง) แทนการลบ',
      })
    }

    await pool.query(`DELETE FROM booking_nailoptions WHERE nailoption_id = $1`, [optionId])

    const result = await pool.query(
      `DELETE FROM nailoption WHERE id = $1 AND shop_id = $2`,
      [optionId, shopId]
    )

    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'ไม่พบรายการบริการ' })
    }

    emitShopLive(shopId, 'options')
    res.json({ success: true, message: 'ลบรายการบริการแล้ว' })
  } catch (err) {
    if (err.code === '23503') {
      return res.status(409).json({
        error: 'บริการนี้ถูกใช้ในคิวจองแล้ว ให้ปิดการใช้งาน (ไม่แสดง) แทนการลบ',
      })
    }
    res.status(500).json({ error: err.message })
  }
})

// ─── Service locations (ปุ่มลัดเพิ่มสถานที่) ─────────────────

function normalizeMapUrl(value) {
  const url = String(value ?? '').trim()
  if (!url) return { value: null }
  if (!/^https?:\/\//i.test(url)) {
    return { error: 'ลิงก์แผนที่ต้องขึ้นต้องด้วย http:// หรือ https://' }
  }
  return { value: url }
}

router.get('/service-locations', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const result = await pool.query(
      `
      SELECT id, name, color, description, map_url, sort_order, is_active, created_at, updated_at
      FROM service_locations
      WHERE shop_id = $1
      ORDER BY sort_order ASC, name ASC
    `,
      [shopId]
    )
    res.json(result.rows)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.post('/service-locations', async (req, res) => {
  const name = String(req.body?.name || '').trim()
  const description = String(req.body?.description || '').trim() || null
  const colorParsed = parseOptionalColor(req.body?.color || '#3b82f6')
  const sort_order = Number(req.body?.sort_order ?? 0)
  const is_active = req.body?.is_active !== false
  const mapUrlParsed = normalizeMapUrl(req.body?.map_url)

  if (!name) return res.status(400).json({ error: 'กรุณาระบุชื่อสถานที่' })
  if (colorParsed?.error) return res.status(400).json({ error: colorParsed.error })
  if (mapUrlParsed.error) return res.status(400).json({ error: mapUrlParsed.error })

  try {
    const pool = getPool()
    const shopId = req.shop.id
    const result = await pool.query(
      `
        INSERT INTO service_locations (shop_id, name, color, description, map_url, sort_order, is_active)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, name, color, description, map_url, sort_order, is_active, created_at, updated_at
      `,
      [shopId, name, colorParsed, description || `สถานที่ให้บริการ ${name}`, mapUrlParsed.value, sort_order, is_active]
    )
    emitShopLive(shopId, 'options')
    res.status(201).json({ success: true, location: result.rows[0] })
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'ชื่อสถานที่ซ้ำ กรุณาใช้ชื่ออื่น' })
    }
    res.status(500).json({ error: err.message })
  }
})

router.patch('/service-locations/:id', async (req, res) => {
  const name = String(req.body?.name || '').trim()
  const description = String(req.body?.description || '').trim() || null
  const colorParsed = parseOptionalColor(req.body?.color)
  const sort_order = Number(req.body?.sort_order ?? 0)
  const is_active = Boolean(req.body?.is_active)
  const mapUrlParsed = normalizeMapUrl(req.body?.map_url)

  if (!name) return res.status(400).json({ error: 'กรุณาระบุชื่อสถานที่' })
  if (colorParsed?.error) return res.status(400).json({ error: colorParsed.error })
  if (mapUrlParsed.error) return res.status(400).json({ error: mapUrlParsed.error })

  try {
    const pool = getPool()
    const shopId = req.shop.id
    const result = await pool.query(
      `
        UPDATE service_locations
        SET
          name = $1,
          color = $2,
          description = $3,
          map_url = $4,
          sort_order = $5,
          is_active = $6,
          updated_at = NOW()
        WHERE id = $7 AND shop_id = $8
        RETURNING id, name, color, description, map_url, sort_order, is_active, created_at, updated_at
      `,
      [name, colorParsed, description || `สถานที่ให้บริการ ${name}`, mapUrlParsed.value, sort_order, is_active, req.params.id, shopId]
    )
    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'ไม่พบสถานที่' })
    }
    emitShopLive(shopId, 'options')
    res.json({ success: true, location: result.rows[0] })
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'ชื่อสถานที่ซ้ำ กรุณาใช้ชื่ออื่น' })
    }
    res.status(500).json({ error: err.message })
  }
})

router.delete('/service-locations/:id', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const result = await pool.query(
      `DELETE FROM service_locations WHERE id = $1 AND shop_id = $2`,
      [req.params.id, shopId]
    )
    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'ไม่พบสถานที่' })
    }
    emitShopLive(shopId, 'options')
    res.json({ success: true, message: 'ลบสถานที่แล้ว' })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/showcase-clips', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const result = await pool.query(
      `
        SELECT id, source, tiktok_url, video_id, title, thumbnail_url, sort_order, is_active, created_at, updated_at
        FROM showcase_clips
        WHERE shop_id = $1
        ORDER BY sort_order ASC, created_at DESC
      `,
      [shopId]
    )
    res.json(result.rows)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.post('/showcase-clips', async (req, res) => {
  const mediaUrl = String(req.body?.tiktok_url || req.body?.clip_url || '').trim()
  const title = String(req.body?.title || '').trim() || null
  const is_active = req.body?.is_active !== false

  if (!mediaUrl) {
    return res.status(400).json({ error: 'กรุณาวางลิงก์คลิป TikTok หรือ Instagram' })
  }

  try {
    const resolved = await resolveShowcaseClip(mediaUrl)
    if (!resolved) {
      return res.status(400).json({
        error: 'ลิงก์ไม่ถูกต้อง ใช้ลิงก์ TikTok (.../video/123) หรือ Instagram (.../p/... หรือ .../reel/...)',
      })
    }

    const pool = getPool()
    const shopId = req.shop.id
    const orderRes = await pool.query(
      `SELECT COALESCE(MAX(sort_order), 0) + 1 AS next_order FROM showcase_clips WHERE shop_id = $1`,
      [shopId]
    )
    const sort_order = Number(orderRes.rows[0]?.next_order) || 1

    const thumbnail_url = await fetchShowcaseThumbnail(resolved.source, resolved.tiktok_url)

    const result = await pool.query(
      `
        INSERT INTO showcase_clips (shop_id, source, tiktok_url, video_id, title, thumbnail_url, sort_order, is_active)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING id, source, tiktok_url, video_id, title, thumbnail_url, sort_order, is_active, created_at, updated_at
      `,
      [shopId, resolved.source, resolved.tiktok_url, resolved.video_id, title, thumbnail_url, sort_order, is_active]
    )

    emitShopLive(shopId, 'reviews')
    res.status(201).json({ success: true, clip: result.rows[0] })
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'คลิปนี้มีในระบบแล้ว' })
    }
    res.status(500).json({ error: err.message })
  }
})

router.patch('/showcase-clips/:id', async (req, res) => {
  const has = (key) => Object.prototype.hasOwnProperty.call(req.body, key)
  if (!has('tiktok_url') && !has('clip_url') && !has('title') && !has('is_active') && !has('sort_order')) {
    return res.status(400).json({ error: 'ไม่มีข้อมูลให้แก้ไข' })
  }

  try {
    const pool = getPool()
    const shopId = req.shop.id
    const existing = await pool.query(
      `SELECT * FROM showcase_clips WHERE id = $1 AND shop_id = $2`,
      [req.params.id, shopId]
    )
    if (!existing.rows.length) {
      return res.status(404).json({ error: 'ไม่พบคลิป' })
    }

    let source = existing.rows[0].source || 'tiktok'
    let tiktok_url = existing.rows[0].tiktok_url
    let video_id = existing.rows[0].video_id
    let thumbnail_url = existing.rows[0].thumbnail_url

    if (has('tiktok_url') || has('clip_url')) {
      const inputUrl = String(req.body.tiktok_url || req.body.clip_url || '').trim()
      if (!inputUrl) {
        return res.status(400).json({ error: 'กรุณาวางลิงก์คลิป TikTok หรือ Instagram' })
      }
      const resolved = await resolveShowcaseClip(inputUrl)
      if (!resolved) {
        return res.status(400).json({ error: 'ลิงก์ TikTok หรือ Instagram ไม่ถูกต้อง' })
      }
      source = resolved.source
      tiktok_url = resolved.tiktok_url
      video_id = resolved.video_id
      thumbnail_url = await fetchShowcaseThumbnail(resolved.source, resolved.tiktok_url)
    }

    const title = has('title')
      ? (String(req.body.title || '').trim() || null)
      : existing.rows[0].title
    const is_active = has('is_active') ? Boolean(req.body.is_active) : existing.rows[0].is_active
    const sort_order = has('sort_order')
      ? Number(req.body.sort_order)
      : existing.rows[0].sort_order

    if (has('sort_order') && !Number.isFinite(sort_order)) {
      return res.status(400).json({ error: 'sort_order ไม่ถูกต้อง' })
    }

    const result = await pool.query(
      `
        UPDATE showcase_clips
        SET
          source = $1,
          tiktok_url = $2,
          video_id = $3,
          title = $4,
          thumbnail_url = $5,
          is_active = $6,
          sort_order = $7,
          updated_at = NOW()
        WHERE id = $8 AND shop_id = $9
        RETURNING id, source, tiktok_url, video_id, title, thumbnail_url, sort_order, is_active, created_at, updated_at
      `,
      [source, tiktok_url, video_id, title, thumbnail_url, is_active, sort_order, req.params.id, shopId]
    )

    emitShopLive(shopId, 'reviews')
    res.json({ success: true, clip: result.rows[0] })
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'คลิปนี้มีในระบบแล้ว' })
    }
    res.status(500).json({ error: err.message })
  }
})

router.post('/showcase-clips/:id/refresh-thumbnail', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const existing = await pool.query(
      `SELECT id, source, tiktok_url FROM showcase_clips WHERE id = $1 AND shop_id = $2`,
      [req.params.id, shopId]
    )
    if (!existing.rows.length) {
      return res.status(404).json({ error: 'ไม่พบคลิป' })
    }

    const row = existing.rows[0]
    const thumbnail_url = await fetchShowcaseThumbnail(row.source || 'tiktok', row.tiktok_url)
    if (!thumbnail_url) {
      return res.status(502).json({ error: 'ดึงรูปปกไม่สำเร็จ ลองใหม่ภายหลัง' })
    }

    const result = await pool.query(
      `
        UPDATE showcase_clips
        SET thumbnail_url = $1, updated_at = NOW()
        WHERE id = $2 AND shop_id = $3
        RETURNING id, source, tiktok_url, video_id, title, thumbnail_url, sort_order, is_active, created_at, updated_at
      `,
      [thumbnail_url, req.params.id, shopId]
    )

    emitShopLive(shopId, 'reviews')
    res.json({ success: true, message: 'ดึงรูปปกแล้ว', clip: result.rows[0] })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.delete('/showcase-clips/:id', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const result = await pool.query(
      `DELETE FROM showcase_clips WHERE id = $1 AND shop_id = $2`,
      [req.params.id, shopId]
    )
    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'ไม่พบคลิป' })
    }
    emitShopLive(shopId, 'reviews')
    res.json({ success: true, message: 'ลบคลิปแล้ว' })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.patch('/showcase-clips/:id/move', async (req, res) => {
  const direction = req.body?.direction === 'down' ? 'down' : 'up'

  try {
    const shopId = req.shop.id
    await withTransaction(async (client) => {
      const allRes = await client.query(
        `
          SELECT id, sort_order
          FROM showcase_clips
          WHERE shop_id = $1
          ORDER BY sort_order ASC, created_at ASC
          FOR UPDATE
        `,
        [shopId]
      )
      const list = allRes.rows
      const index = list.findIndex((row) => row.id === req.params.id)
      if (index === -1) {
        const err = new Error('ไม่พบคลิป')
        err.status = 404
        throw err
      }

      const swapIndex = direction === 'up' ? index - 1 : index + 1
      if (swapIndex < 0 || swapIndex >= list.length) return

      const current = list[index]
      const neighbor = list[swapIndex]

      await client.query(
        `UPDATE showcase_clips SET sort_order = $1, updated_at = NOW() WHERE id = $2 AND shop_id = $3`,
        [neighbor.sort_order, current.id, shopId]
      )
      await client.query(
        `UPDATE showcase_clips SET sort_order = $1, updated_at = NOW() WHERE id = $2 AND shop_id = $3`,
        [current.sort_order, neighbor.id, shopId]
      )
    })

    emitShopLive(shopId, 'reviews')
    res.json({ success: true, message: 'จัดลำดับแล้ว' })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.get('/chat/conversations', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const systemUserId = await ensureSystemChatUser(pool, shopId)
    const branchScoped = req.shop.slug !== 'default'
    const scopeFilter = branchScoped
      ? `AND (
          EXISTS (SELECT 1 FROM bookings b WHERE b.shop_id = $1 AND b.user_id = cm.user_id)
          OR EXISTS (SELECT 1 FROM chat_messages cx WHERE cx.shop_id = $1 AND cx.user_id = cm.user_id)
        )`
      : ''

    const result = await pool.query(
      `
        SELECT
          u.id,
          u.name,
          u.email,
          u.avatar_url,
          false AS is_system,
          CASE
            WHEN last.image_url IS NOT NULL AND COALESCE(TRIM(last.body), '') = '' THEN '[รูปภาพ]'
            ELSE COALESCE(last.body, '')
          END AS last_message,
          last.image_url AS last_image_url,
          last.sender_role AS last_sender_role,
          last.created_at AS last_message_at,
          COALESCE(unread.count, 0)::int AS unread_count
        FROM (
          SELECT DISTINCT ON (user_id)
            user_id, body, image_url, sender_role, created_at
          FROM chat_messages cm
          WHERE shop_id = $1
            AND user_id != $2
            AND sender_role != 'system'
          ${scopeFilter}
          ORDER BY user_id, created_at DESC
        ) last
        JOIN users u ON u.id = last.user_id
        LEFT JOIN (
          SELECT user_id, COUNT(*)::int AS count
          FROM chat_messages
          WHERE shop_id = $1 AND sender_role = 'customer' AND read_at IS NULL
          GROUP BY user_id
        ) unread ON unread.user_id = u.id
        ORDER BY last.created_at DESC
      `,
      [shopId, systemUserId]
    )

    const systemLast = await pool.query(
      `
        SELECT body, image_url, sender_role, created_at
        FROM chat_messages
        WHERE shop_id = $1 AND user_id = $2 AND sender_role = 'system'
        ORDER BY created_at DESC
        LIMIT 1
      `,
      [shopId, systemUserId]
    )
    const systemUnread = await pool.query(
      `
        SELECT COUNT(*)::int AS count
        FROM chat_messages
        WHERE shop_id = $1 AND user_id = $2 AND sender_role = 'system' AND read_at IS NULL
      `,
      [shopId, systemUserId]
    )
    const last = systemLast.rows[0]
    const systemConv = {
      id: systemUserId,
      name: SYSTEM_USER_NAME,
      email: SYSTEM_USER_EMAIL,
      avatar_url: null,
      is_system: true,
      last_message: last?.body
        || (last?.image_url ? '[รูปภาพ]' : ''),
      last_image_url: last?.image_url || null,
      last_sender_role: last?.sender_role || 'system',
      last_message_at: last?.created_at || null,
      unread_count: systemUnread.rows[0]?.count || 0,
    }

    res.json([systemConv, ...result.rows])
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/chat/unread-count', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const branchScoped = req.shop.slug !== 'default'
    const params = [shopId]
    let joinBookings = ''
    if (branchScoped) {
      joinBookings = `
        AND EXISTS (
          SELECT 1 FROM bookings b
          WHERE b.shop_id = $1 AND b.user_id = cm.user_id
        )
      `
    }

    const result = await pool.query(
      `
        SELECT COUNT(*)::int AS count
        FROM chat_messages cm
        WHERE cm.shop_id = $1
          AND cm.sender_role = 'customer'
          AND cm.read_at IS NULL
          ${joinBookings}
      `,
      params
    )
    res.json({ count: result.rows[0]?.count || 0 })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/chat/notifications', async (req, res) => {
  const after = req.query.after
  const afterDate = after ? new Date(after) : null
  if (after && Number.isNaN(afterDate.getTime())) {
    return res.status(400).json({ error: 'after ไม่ถูกต้อง' })
  }

  try {
    const pool = getPool()
    const shopId = req.shop.id
    const systemUserId = await ensureSystemChatUser(pool, shopId)
    const branchScoped = req.shop.slug !== 'default'
    const params = [shopId, systemUserId]
    let timeFilter = ''
    if (afterDate) {
      params.push(afterDate.toISOString())
      timeFilter = `AND cm.created_at > $${params.length}`
    }

    const branchFilter = branchScoped
      ? `AND (
          EXISTS (SELECT 1 FROM bookings b WHERE b.shop_id = $1 AND b.user_id = cm.user_id)
          OR EXISTS (SELECT 1 FROM chat_messages cx WHERE cx.shop_id = $1 AND cx.user_id = cm.user_id)
        )`
      : ''

    const result = await pool.query(
      `
        SELECT
          cm.id,
          cm.user_id,
          cm.body,
          cm.image_url,
          cm.sender_role,
          cm.related_user_id,
          cm.created_at,
          u.name AS user_name,
          ru.name AS related_user_name,
          CASE
            WHEN cm.user_id = $2 AND cm.sender_role = 'system' THEN 'ระบบ'
            WHEN cm.sender_role = 'system' THEN 'แจ้งเตือนคิว'
            ELSE u.name
          END AS notification_title,
          (cm.user_id = $2 AND cm.sender_role = 'system') AS is_system_thread
        FROM chat_messages cm
        JOIN users u ON u.id = cm.user_id
        LEFT JOIN users ru ON ru.id = cm.related_user_id
        WHERE cm.shop_id = $1
          AND (
            (cm.sender_role = 'customer' ${branchFilter})
            OR (cm.user_id = $2 AND cm.sender_role = 'system')
          )
          ${timeFilter}
        ORDER BY cm.created_at ASC
        LIMIT 20
      `,
      params
    )
    res.json(result.rows)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/chat/conversations/:userId/messages', async (req, res) => {
  try {
    const { afterDate } = parseChatAfterCursor(req.query.after)
    const pool = getPool()
    const shopId = req.shop.id
    const userId = req.params.userId

    await requireChatUserAccess(pool, req.shop, userId)

    const systemThread = await isSystemChatUser(pool, shopId, userId)

    if (systemThread) {
      const messagesRes = afterDate
        ? await pool.query(
            buildMessagesAfterQuery({
              whereClause: `cm.shop_id = $1 AND cm.user_id = $2`,
              afterParamIndex: 3,
              extraSelect: 'ru.name AS related_user_name',
              extraJoin: 'LEFT JOIN users ru ON ru.id = cm.related_user_id',
            }),
            [shopId, userId, afterDate.toISOString()]
          )
        : await pool.query(
            buildLatestMessagesQuery({
              whereClause: `shop_id = $1 AND user_id = $2`,
              extraSelect: 'ru.name AS related_user_name',
              extraJoin: 'LEFT JOIN users ru ON ru.id = cm.related_user_id',
            }),
            [shopId, userId]
          )
      await pool.query(
        `
          UPDATE chat_messages
          SET read_at = NOW()
          WHERE shop_id = $1 AND user_id = $2 AND sender_role = 'system' AND read_at IS NULL
        `,
        [shopId, userId]
      )
      return res.json({
        user: {
          id: userId,
          name: SYSTEM_USER_NAME,
          email: SYSTEM_USER_EMAIL,
          avatar_url: null,
          is_system: true,
        },
        messages: messagesRes.rows,
      })
    }

    const userRes = await pool.query(
      `SELECT id, name, email, avatar_url FROM users WHERE id = $1`,
      [userId]
    )
    if (!userRes.rows[0]) {
      return res.status(404).json({ error: 'ไม่พบผู้ใช้' })
    }

    const messagesRes = afterDate
      ? await pool.query(
          buildMessagesAfterQuery({
            whereClause: `cm.shop_id = $1 AND cm.user_id = $2 AND cm.sender_role != 'system'`,
            afterParamIndex: 3,
          }),
          [shopId, userId, afterDate.toISOString()]
        )
      : await pool.query(
          buildLatestMessagesQuery({
            whereClause: `shop_id = $1 AND user_id = $2 AND sender_role != 'system'`,
          }),
          [shopId, userId]
        )

    await pool.query(
      `
        UPDATE chat_messages
        SET read_at = NOW()
        WHERE shop_id = $1 AND user_id = $2 AND sender_role = 'customer' AND read_at IS NULL
      `,
      [shopId, userId]
    )

    res.json({
      user: userRes.rows[0],
      messages: messagesRes.rows,
    })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.post('/chat/conversations/:userId/messages', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const userId = req.params.userId

    if (await isSystemChatUser(pool, shopId, userId)) {
      return res.status(403).json({ error: 'ไม่สามารถส่งข้อความในแชทระบบได้' })
    }

    await requireChatUserAccess(pool, req.shop, userId)

    const userRes = await pool.query(`SELECT id FROM users WHERE id = $1`, [userId])
    if (!userRes.rows[0]) {
      return res.status(404).json({ error: 'ไม่พบผู้ใช้' })
    }

    const row = await createChatMessage(pool, {
      shopId,
      userId,
      senderRole: 'admin',
      senderId: req.user.id,
      body: req.body?.body,
      imageData: req.body?.image_data,
      imageMime: req.body?.image_mime,
    })
    res.status(201).json(row)

    pushAfterAdminChatMessage(pool, shopId, userId, {
      body: row?.body,
      imageUrl: row?.image_url,
      messageId: row?.id,
    }).catch(() => null)
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.delete('/chat/conversations/:userId', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const userId = req.params.userId

    await requireChatUserAccess(pool, req.shop, userId)

    await deleteChatImagesForConversation(pool, shopId, userId)
    const result = await pool.query(
      `DELETE FROM chat_messages WHERE shop_id = $1 AND user_id = $2`,
      [shopId, userId]
    )

    const systemThread = await isSystemChatUser(pool, shopId, userId)
    res.json({
      success: true,
      deleted_count: result.rowCount,
      message: systemThread ? 'ล้างข้อความระบบแล้ว' : 'ลบประวัติแชทแล้ว',
    })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.delete('/chat/messages/:messageId', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const messageId = req.params.messageId

    const found = await pool.query(
      `SELECT id, user_id, image_url FROM chat_messages WHERE id = $1 AND shop_id = $2`,
      [messageId, shopId]
    )
    const message = found.rows[0]
    if (!message) {
      return res.status(404).json({ error: 'ไม่พบข้อความ' })
    }

    await requireChatUserAccess(pool, req.shop, message.user_id)

    if (message.image_url) {
      await deleteChatImageFile(shopId, message.image_url).catch(() => null)
    }
    await pool.query(`DELETE FROM chat_messages WHERE id = $1 AND shop_id = $2`, [messageId, shopId])

    res.json({ success: true, id: messageId, message: 'ลบข้อความแล้ว' })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.use('/membership', require('./adminMembership'))
router.use('/coupon-offers', require('./adminCouponOffers'))
router.use('/prizes', require('./adminPrizes'))
router.use('/usage-renewal', require('./adminUsageRenewal'))
router.use('/bookings/payment-slips', require('./adminBookingPaymentSlips'))
router.use('/shop-features', require('./adminShopFeatures'))

router.get('/settings/booking-slip-retention', async (req, res) => {
  if (!req.isSuperAdmin) {
    return res.status(403).json({ error: 'เฉพาะแอดมินหลักเท่านั้น' })
  }
  try {
    const pool = getPool()
    const {
      getBookingSlipRetentionDays,
      DEFAULT_RETENTION_DAYS,
    } = require('../utils/bookingPaymentSlipSettings')
    const retention_days = await getBookingSlipRetentionDays(pool, req.shop.id)
    res.json({ retention_days, default_retention_days: DEFAULT_RETENTION_DAYS })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.patch('/settings/booking-slip-retention', async (req, res) => {
  if (!req.isSuperAdmin) {
    return res.status(403).json({ error: 'เฉพาะแอดมินหลักเท่านั้น' })
  }
  try {
    const pool = getPool()
    const { setBookingSlipRetentionDays } = require('../utils/bookingPaymentSlipSettings')
    const retention_days = await setBookingSlipRetentionDays(pool, req.shop.id, req.body?.retention_days)
    res.json({ success: true, retention_days })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// ─── Staff (ช่าง) ────────────────────────────────────────────────────────────

async function setStaffDefaultFlag(pool, shopId, staffId, isDefault) {
  if (isDefault) {
    await pool.query(
      `UPDATE staff SET is_default = false, updated_at = NOW() WHERE shop_id = $1`,
      [shopId]
    )
    await pool.query(
      `UPDATE staff SET is_default = true, updated_at = NOW() WHERE id = $1 AND shop_id = $2`,
      [staffId, shopId]
    )
    return
  }
  await pool.query(
    `UPDATE staff SET is_default = false, updated_at = NOW() WHERE id = $1 AND shop_id = $2`,
    [staffId, shopId]
  )
}

async function getStaffList(pool, shopId) {
  const staffRes = await pool.query(
    `SELECT id, name, is_active, is_default, sort_order FROM staff WHERE shop_id = $1 ORDER BY sort_order ASC, created_at ASC`,
    [shopId]
  )
  const staffIds = staffRes.rows.map((s) => s.id)
  let optionsByStaff = {}
  if (staffIds.length) {
    const optRes = await pool.query(
      `SELECT sn.staff_id, n.id AS nailoption_id, n.option_name
       FROM staff_nailoptions sn
       JOIN nailoption n ON n.id = sn.nailoption_id
       WHERE sn.staff_id = ANY($1::uuid[])
       ORDER BY n.sort_order ASC, n.option_name ASC`,
      [staffIds]
    )
    for (const row of optRes.rows) {
      if (!optionsByStaff[row.staff_id]) optionsByStaff[row.staff_id] = []
      optionsByStaff[row.staff_id].push({ id: row.nailoption_id, option_name: row.option_name })
    }
  }
  return staffRes.rows.map((s) => ({ ...s, nailoptions: optionsByStaff[s.id] || [] }))
}

router.get('/staff', async (req, res) => {
  try {
    const pool = getPool()
    res.json(await getStaffList(pool, req.shop.id))
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.post('/staff', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const name = String(req.body?.name || '').trim()
    if (!name) return res.status(400).json({ error: 'กรุณาระบุชื่อช่าง' })
    const nailoptionIds = Array.isArray(req.body?.nailoption_ids)
      ? req.body.nailoption_ids.map(String).filter(Boolean)
      : []
    if (!nailoptionIds.length) {
      return res.status(400).json({ error: 'กรุณาเลือกบริการอย่างน้อย 1 รายการ' })
    }

    const maxOrder = await pool.query(
      `SELECT COALESCE(MAX(sort_order), 0) + 1 AS next FROM staff WHERE shop_id = $1`, [shopId]
    )
    const isDefault = req.body?.is_default === true
    const result = await pool.query(
      `INSERT INTO staff (shop_id, name, is_active, is_default, sort_order) VALUES ($1, $2, true, $3, $4) RETURNING id, name, is_active, is_default, sort_order`,
      [shopId, name, isDefault, maxOrder.rows[0].next]
    )
    const staffId = result.rows[0].id
    if (isDefault) await setStaffDefaultFlag(pool, shopId, staffId, true)
    if (nailoptionIds.length) {
      await pool.query(
        `INSERT INTO staff_nailoptions (staff_id, nailoption_id) SELECT $1, UNNEST($2::uuid[]) ON CONFLICT DO NOTHING`,
        [staffId, nailoptionIds]
      )
    }
    res.status(201).json({ success: true, staff: (await getStaffList(pool, shopId)).find((s) => s.id === staffId) })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.patch('/staff/:id', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const staffId = req.params.id
    const has = (k) => Object.prototype.hasOwnProperty.call(req.body || {}, k)

    const fields = []
    const params = []
    if (has('name')) {
      const name = String(req.body.name || '').trim()
      if (!name) return res.status(400).json({ error: 'กรุณาระบุชื่อช่าง' })
      params.push(name); fields.push(`name = $${params.length}`)
    }
    if (has('is_active')) {
      params.push(Boolean(req.body.is_active)); fields.push(`is_active = $${params.length}`)
    }
    if (fields.length) {
      params.push(new Date()); fields.push(`updated_at = $${params.length}`)
      params.push(staffId); params.push(shopId)
      await pool.query(
        `UPDATE staff SET ${fields.join(', ')} WHERE id = $${params.length - 1} AND shop_id = $${params.length}`,
        params
      )
    }
    if (has('is_default')) {
      await setStaffDefaultFlag(pool, shopId, staffId, req.body.is_default === true)
    }
    if (has('nailoption_ids')) {
      const ids = Array.isArray(req.body.nailoption_ids)
        ? req.body.nailoption_ids.map(String).filter(Boolean)
        : []
      if (!ids.length) {
        return res.status(400).json({ error: 'กรุณาเลือกบริการอย่างน้อย 1 รายการ' })
      }
      await pool.query(`DELETE FROM staff_nailoptions WHERE staff_id = $1`, [staffId])
      if (ids.length) {
        await pool.query(
          `INSERT INTO staff_nailoptions (staff_id, nailoption_id) SELECT $1, UNNEST($2::uuid[]) ON CONFLICT DO NOTHING`,
          [staffId, ids]
        )
      }
    }
    const updated = (await getStaffList(pool, shopId)).find((s) => s.id === staffId)
    res.json({ success: true, staff: updated })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.delete('/staff/:id', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    const staffId = req.params.id
    const activeUse = await pool.query(
      `SELECT 1 FROM bookings WHERE staff_id = $1 AND shop_id = $2 AND status IN ('awaiting_payment','pending') LIMIT 1`,
      [staffId, shopId]
    )
    if (activeUse.rows.length) {
      return res.status(409).json({ error: 'ช่างมีคิวที่ยังรอชำระหรือรอให้บริการ ให้ปิดการใช้งานแทนการลบ' })
    }
    await pool.query(`DELETE FROM staff WHERE id = $1 AND shop_id = $2`, [staffId, shopId])
    res.json({ success: true })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.use(require('./adminBookingSite'))

module.exports = router
