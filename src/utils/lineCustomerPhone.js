const { getBookingSlotHours, bookingEndHour } = require('./bookingSlotHours')
const { formatHmLabel } = require('./clockLabel')

function normalizePhoneDigits(text) {
  let digits = String(text || '').replace(/\D/g, '')
  if (digits.startsWith('66') && digits.length >= 11) {
    digits = `0${digits.slice(2)}`
  }
  return digits
}

function parseCustomerPhoneFromText(text) {
  const raw = String(text || '').trim()
  if (!raw || /[a-z]/i.test(raw)) return null
  const digits = normalizePhoneDigits(raw)
  if (digits.length < 9 || digits.length > 10) return null
  if (!/^0\d{8,9}$/.test(digits)) return null
  return digits.replace(/^0/, '')
}

function formatThaiBookingDate(isoDate) {
  if (!isoDate) return '-'
  const [y, m, d] = String(isoDate).split('-').map(Number)
  if (!y || !m || !d) return String(isoDate)
  return `${d}/${m}/${y + 543}`
}

const STATUS_LABELS = {
  awaiting_payment: 'รอชำระเงิน',
  pending: 'รอให้บริการ',
}

function phoneLookupVariantsFromDigits(phoneDigits) {
  const digits = String(phoneDigits || '').replace(/\D/g, '')
  const variants = new Set()
  if (digits) variants.add(digits)
  if (digits.length === 9) variants.add(`0${digits}`)
  if (digits.length === 10 && digits.startsWith('0')) variants.add(digits.slice(1))
  return [...variants]
}

async function findPhoneUserId(pool, phoneDigits) {
  const variants = phoneLookupVariantsFromDigits(phoneDigits)
  if (!variants.length) return null
  const result = await pool.query(
    `
      SELECT id
      FROM users
      WHERE provider = 'phone'
        AND provider_id = ANY($1::text[])
      ORDER BY created_at ASC
      LIMIT 1
    `,
    [variants]
  )
  return result.rows[0]?.id || null
}

async function upsertShopUserLineLink(pool, { shopId, userId, lineUserId }) {
  await pool.query(
    `
      INSERT INTO shop_user_line_links (shop_id, user_id, line_user_id)
      VALUES ($1, $2, $3)
      ON CONFLICT (shop_id, user_id) DO UPDATE
      SET line_user_id = EXCLUDED.line_user_id,
          updated_at = NOW()
    `,
    [shopId, userId, lineUserId]
  )
}

async function loadActiveBookingsForCustomer(pool, shopId, userId) {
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
        COALESCE(
          (
            SELECT string_agg(n.option_name, ', ' ORDER BY n.sort_order ASC, n.option_name ASC)
            FROM booking_nailoptions bn
            JOIN nailoption n ON n.id = bn.nailoption_id
            WHERE bn.booking_id = b.id
          ),
          ''
        ) AS services
      FROM bookings b
      WHERE b.shop_id = $1
        AND b.user_id = $2
        AND b.status IN ('awaiting_payment', 'pending')
        AND b.booking_date >= (NOW() AT TIME ZONE 'Asia/Bangkok')::date
      ORDER BY b.booking_date ASC, b.start_hour ASC, b.start_minute ASC
      LIMIT 8
    `,
    [shopId, userId]
  )
  return result.rows
}

async function buildCustomerBookingsReply(pool, { shopId, shopName, phoneDigits, lineUserId }) {
  const userId = await findPhoneUserId(pool, phoneDigits)
  if (!userId) {
    return {
      ok: false,
      text: 'ไม่พบสมาชิกที่ลงทะเบียนด้วยเบอร์นี้ในระบบ\n\nลองใช้เบอร์เดียวกับที่ล็อกอินจองคิว หรือจองผ่านเว็บก่อน',
    }
  }

  if (lineUserId) {
    await upsertShopUserLineLink(pool, { shopId, userId, lineUserId })
  }

  const rows = await loadActiveBookingsForCustomer(pool, shopId, userId)
  if (!rows.length) {
    return {
      ok: true,
      userId,
      text: `ไม่มีคิวที่รออยู่สำหรับเบอร์นี้ที่ ${shopName}\n\nหากเพิ่งจอง รอสักครู่แล้วส่งเบอร์อีกครั้ง`,
    }
  }

  const slotHours = await getBookingSlotHours(pool, shopId)
  const lines = [`คิวของคุณที่ ${shopName}`, '']
  for (const row of rows) {
    const endHour = row.end_hour ?? bookingEndHour(row.start_hour, slotHours)
    const endMinute = row.end_minute ?? 0
    const status = STATUS_LABELS[row.status] || row.status
    const services = String(row.services || '').trim() || '-'
    const shortId = String(row.id).split('-')[0]
    lines.push(
      `📅 ${formatThaiBookingDate(row.booking_date)} ${formatHmLabel(row.start_hour, row.start_minute)}–${formatHmLabel(endHour, endMinute)}`,
      `💅 ${services}`,
      `📋 ${status} · รหัส ${shortId}`,
      ''
    )
  }
  lines.push('ผูก LINE นี้กับบัญชีแล้ว — ถ้าเปิดแจ้งเตือนใกล้ถึงคิวในแอดมิน ระบบจะส่งเตือนที่แชทนี้ด้วย')
  return { ok: true, userId, text: lines.join('\n').slice(0, 4800) }
}

async function getShopLineUserIdForCustomer(pool, shopId, userId) {
  const result = await pool.query(
    `
      SELECT line_user_id
      FROM shop_user_line_links
      WHERE shop_id = $1 AND user_id = $2
      LIMIT 1
    `,
    [shopId, userId]
  )
  return result.rows[0]?.line_user_id || null
}

module.exports = {
  parseCustomerPhoneFromText,
  buildCustomerBookingsReply,
  getShopLineUserIdForCustomer,
}