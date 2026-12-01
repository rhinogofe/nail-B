const crypto = require('crypto')
const router = require('express').Router()
const auth = require('../middleware/authMiddleware')
const resolveShop = require('../middleware/resolveShop')
const { getPool, withTransaction } = require('../db/pool')
const { getCouponSettings, listCouponOffers } = require('../utils/couponSettings')
const {
  claimLegacyRewards,
  lockShopPoints,
  deductShopPoints,
} = require('../utils/shopPoints')

router.use(resolveShop)

function generateCouponCode(length = 10) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const bytes = crypto.randomBytes(length)
  let code = ''
  for (let i = 0; i < length; i += 1) {
    code += chars[bytes[i] % chars.length]
  }
  return code
}

async function generateUniqueCode(client) {
  for (let i = 0; i < 10; i += 1) {
    const code = generateCouponCode(10)
    const found = await client.query(
      `SELECT id FROM coupons WHERE coupon_code = $1 LIMIT 1`,
      [code]
    )
    if (!found.rows[0]) return code
  }
  throw new Error('ไม่สามารถสร้างคูปองได้ กรุณาลองใหม่')
}

router.get('/settings', async (req, res) => {
  try {
    const pool = getPool()
    const settings = await getCouponSettings(pool, req.shop.id)
    const offers = await listCouponOffers(pool, req.shop.id)
    const active = offers.filter((item) => item.is_active !== false)
    const first = active[0] || offers[0]
    res.json({
      discount_percent: first?.discount_percent || settings.discountPercent,
      required_points: first?.required_points || settings.requiredPoints,
      completion_points: settings.completionPoints,
      manual_completion_points: settings.manualCompletionPoints,
      offers: active,
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/my', auth, async (req, res) => {
  try {
    const pool = getPool()
    await withTransaction((client) => claimLegacyRewards(client, req.user.id, req.shop.id))
    const result = await pool.query(
      `
        SELECT id, coupon_code, discount_percent, required_points, is_used, used_at, created_at, offer_name, expires_at
        FROM coupons
        WHERE user_id = $1 AND shop_id = $2
        ORDER BY created_at DESC
      `,
      [req.user.id, req.shop.id]
    )
    res.json(result.rows)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.post('/redeem', auth, async (req, res) => {
  try {
    const pool = getPool()
    const offers = (await listCouponOffers(pool, req.shop.id)).filter((item) => item.is_active !== false)
    const requestedId = String(req.body?.offer_id || '')
    const offer = requestedId
      ? offers.find((item) => String(item.id) === requestedId)
      : (offers.length === 1 ? offers[0] : null)
    if (!offer) {
      return res.status(400).json({ error: offers.length ? 'เลือกคูปองที่จะแลก' : 'สาขานี้ยังไม่มีคูปอง' })
    }
    const requiredPoints = Number(offer.required_points)
    const validDays = Number(offer.valid_days)
    const days = Number.isInteger(validDays) && validDays > 0 ? validDays : null

    const coupon = await withTransaction(async (client) => {
      await claimLegacyRewards(client, req.user.id, req.shop.id)
      const balance = await lockShopPoints(client, req.shop.id, req.user.id)
      if (balance < requiredPoints) {
        const err = new Error(`แต้มไม่พอสำหรับแลกคูปอง (ต้องใช้ ${requiredPoints} แต้ม)`)
        err.status = 400
        throw err
      }

      const code = await generateUniqueCode(client)
      const deducted = await deductShopPoints(client, req.shop.id, req.user.id, requiredPoints)
      if (deducted == null) {
        const err = new Error(`แต้มไม่พอสำหรับแลกคูปอง (ต้องใช้ ${requiredPoints} แต้ม)`)
        err.status = 400
        throw err
      }

      const created = await client.query(
        `
          INSERT INTO coupons (
            user_id, shop_id, coupon_code, discount_percent, required_points, offer_id, offer_name, expires_at
          )
          VALUES (
            $1, $2, $3, $4, $5, $6, $7,
            CASE WHEN $8::int IS NULL THEN NULL ELSE NOW() + make_interval(days => $8::int) END
          )
          RETURNING id, coupon_code, discount_percent, required_points, offer_name, expires_at, created_at
        `,
        [req.user.id, req.shop.id, code, offer.discount_percent, requiredPoints, offer.id, offer.name, days]
      )

      return created.rows[0]
    })

    res.status(201).json({ success: true, coupon })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

module.exports = router
