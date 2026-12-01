const { getShopSettings, setShopSettings } = require('./shopSettings')
const { addShopPoints } = require('./shopPoints')

const DEFAULT_DISCOUNT = 20
const DEFAULT_REQUIRED_POINTS = 100
const DEFAULT_COMPLETION_POINTS = 10

function parseManualCompletionPoints(value) {
  const normalized = String(value ?? '').trim().toLowerCase()
  return normalized === '1' || normalized === 'true' || normalized === 'yes'
}

async function getCouponSettings(poolOrClient, shopId) {
  const map = await getShopSettings(poolOrClient, shopId, [
    'coupon_discount_percent',
    'coupon_required_points',
    'coupon_completion_points',
    'coupon_manual_completion_points',
  ])
  let discountPercent = Number(map.coupon_discount_percent)
  let requiredPoints = Number(map.coupon_required_points)
  let completionPoints = Number(map.coupon_completion_points)
  if (!Number.isInteger(discountPercent) || discountPercent < 1 || discountPercent > 100) {
    discountPercent = DEFAULT_DISCOUNT
  }
  if (!Number.isInteger(requiredPoints) || requiredPoints < 1) {
    requiredPoints = DEFAULT_REQUIRED_POINTS
  }
  if (!Number.isInteger(completionPoints) || completionPoints < 0) {
    completionPoints = DEFAULT_COMPLETION_POINTS
  }
  const manualCompletionPoints = parseManualCompletionPoints(map.coupon_manual_completion_points)
  return { discountPercent, requiredPoints, completionPoints, manualCompletionPoints }
}

async function setCouponSettings(poolOrClient, shopId, {
  discountPercent,
  requiredPoints,
  completionPoints,
  manualCompletionPoints,
}) {
  const payload = {
    coupon_discount_percent: discountPercent,
    coupon_required_points: requiredPoints,
  }
  if (completionPoints != null) {
    payload.coupon_completion_points = completionPoints
  }
  if (manualCompletionPoints != null) {
    payload.coupon_manual_completion_points = manualCompletionPoints ? 'true' : 'false'
  }
  await setShopSettings(poolOrClient, shopId, payload)
  return getCouponSettings(poolOrClient, shopId)
}

async function awardCompletionPoints(client, shopId, userId, bookingId, completionPointsOverride = undefined) {
  const settings = await getCouponSettings(client, shopId)
  let points
  if (settings.manualCompletionPoints) {
    const override = Number(completionPointsOverride)
    if (!Number.isInteger(override) || override < 0) return 0
    points = override
  } else {
    points = settings.completionPoints
  }
  if (points <= 0) return 0
  await client.query(
    `INSERT INTO point_logs (user_id, booking_id, shop_id, points) VALUES ($1, $2, $3, $4)`,
    [userId, bookingId, shopId, points]
  )
  await addShopPoints(client, shopId, userId, points)
  return points
}

function normalizeCouponOfferInput(body = {}) {
  const name = String(body.name || '').trim()
  const discountPercent = Math.round(Number(body.discount_percent))
  const requiredPoints = Math.round(Number(body.required_points))
  const rawDays = body.valid_days
  let validDays = null
  if (rawDays != null && rawDays !== '') {
    validDays = Math.round(Number(rawDays))
    if (!Number.isInteger(validDays) || validDays < 1 || validDays > 3650) {
      const err = new Error('อายุคูปองต้องเป็นจำนวนวันตั้งแต่ 1')
      err.status = 400
      throw err
    }
  }
  if (!name || name.length > 40) {
    const err = new Error('ชื่อคูปองต้องไม่เกิน 40 ตัวอักษร')
    err.status = 400
    throw err
  }
  if (!Number.isInteger(discountPercent) || discountPercent < 1 || discountPercent > 100) {
    const err = new Error('ส่วนลดต้องอยู่ระหว่าง 1 ถึง 100')
    err.status = 400
    throw err
  }
  if (!Number.isInteger(requiredPoints) || requiredPoints < 1) {
    const err = new Error('แต้มที่ใช้แลกต้องมากกว่า 0')
    err.status = 400
    throw err
  }
  return {
    name,
    discountPercent,
    requiredPoints,
    validDays,
    isActive: body.is_active !== false,
  }
}

const OFFER_COLUMNS = `
  id, name, discount_percent, required_points, valid_days, is_active, sort_order, created_at
`

async function listCouponOffers(pool, shopId) {
  const existing = await pool.query(
    `SELECT ${OFFER_COLUMNS} FROM coupon_offers WHERE shop_id = $1 ORDER BY sort_order ASC, created_at ASC`,
    [shopId]
  )
  if (existing.rows.length) return existing.rows
  const settings = await getCouponSettings(pool, shopId)
  const seeded = await pool.query(
    `
      INSERT INTO coupon_offers (shop_id, name, discount_percent, required_points, valid_days, is_active, sort_order)
      VALUES ($1, $2, $3, $4, NULL, true, 0)
      RETURNING ${OFFER_COLUMNS}
    `,
    [shopId, `ลด ${settings.discountPercent}%`, settings.discountPercent, settings.requiredPoints]
  )
  return seeded.rows
}

module.exports = {
  DEFAULT_DISCOUNT,
  DEFAULT_REQUIRED_POINTS,
  DEFAULT_COMPLETION_POINTS,
  getCouponSettings,
  setCouponSettings,
  awardCompletionPoints,
  normalizeCouponOfferInput,
  listCouponOffers,
}
