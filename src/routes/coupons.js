const crypto = require('crypto')
const router = require('express').Router()
const auth = require('../middleware/authMiddleware')
const resolveShop = require('../middleware/resolveShop')
const { getPool, withTransaction } = require('../db/pool')
const { getCouponSettings } = require('../utils/couponSettings')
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

router.get('/my', auth, async (req, res) => {
  try {
    const pool = getPool()
    await withTransaction((client) => claimLegacyRewards(client, req.user.id, req.shop.id))
    const result = await pool.query(
      `
        SELECT id, coupon_code, discount_percent, required_points, is_used, used_at, created_at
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
    const { discountPercent, requiredPoints } = await getCouponSettings(pool, req.shop.id)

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
          INSERT INTO coupons (user_id, shop_id, coupon_code, discount_percent, required_points)
          VALUES ($1, $2, $3, $4, $5)
          RETURNING id, coupon_code, discount_percent, required_points, created_at
        `,
        [req.user.id, req.shop.id, code, discountPercent, requiredPoints]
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
