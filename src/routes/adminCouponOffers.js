const router = require('express').Router()
const { getPool } = require('../db/pool')
const { listCouponOffers, normalizeCouponOfferInput } = require('../utils/couponSettings')
const { emitShopLive } = require('../utils/bookingEvents')

router.get('/', async (req, res) => {
  try {
    const pool = getPool()
    const offers = await listCouponOffers(pool, req.shop.id)
    res.json({ offers })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.post('/', async (req, res) => {
  try {
    const pool = getPool()
    const input = normalizeCouponOfferInput(req.body)
    const count = await pool.query(`SELECT COUNT(*)::int AS n FROM coupon_offers WHERE shop_id = $1`, [req.shop.id])
    if (Number(count.rows[0]?.n) >= 20) return res.status(400).json({ error: 'สร้างคูปองได้ไม่เกิน 20 แบบ' })
    const result = await pool.query(
      `
        INSERT INTO coupon_offers (
          shop_id, name, discount_percent, required_points, valid_days, is_active, sort_order
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, name, discount_percent, required_points, valid_days, is_active, sort_order, created_at
      `,
      [
        req.shop.id,
        input.name,
        input.discountPercent,
        input.requiredPoints,
        input.validDays,
        input.isActive,
        Number(count.rows[0]?.n) || 0,
      ]
    )
    emitShopLive(req.shop.id, 'settings')
    res.status(201).json({ offer: result.rows[0] })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.patch('/:id', async (req, res) => {
  try {
    const pool = getPool()
    const current = await pool.query(
      `
        SELECT id, name, discount_percent, required_points, valid_days, is_active
        FROM coupon_offers
        WHERE id = $1 AND shop_id = $2
      `,
      [req.params.id, req.shop.id]
    )
    if (!current.rows[0]) return res.status(404).json({ error: 'ไม่พบคูปอง' })
    const input = normalizeCouponOfferInput({ ...current.rows[0], ...req.body })
    const result = await pool.query(
      `
        UPDATE coupon_offers
        SET name = $3, discount_percent = $4, required_points = $5, valid_days = $6, is_active = $7
        WHERE id = $1 AND shop_id = $2
        RETURNING id, name, discount_percent, required_points, valid_days, is_active, sort_order, created_at
      `,
      [req.params.id, req.shop.id, input.name, input.discountPercent, input.requiredPoints, input.validDays, input.isActive]
    )
    emitShopLive(req.shop.id, 'settings')
    res.json({ offer: result.rows[0] })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.delete('/:id', async (req, res) => {
  try {
    const pool = getPool()
    const used = await pool.query(
      `SELECT COUNT(*)::int AS n FROM coupons WHERE offer_id = $1 AND shop_id = $2`,
      [req.params.id, req.shop.id]
    )
    if (Number(used.rows[0]?.n) > 0) {
      const updated = await pool.query(
        `
          UPDATE coupon_offers
          SET is_active = false
          WHERE id = $1 AND shop_id = $2
          RETURNING id
        `,
        [req.params.id, req.shop.id]
      )
      if (!updated.rows[0]) return res.status(404).json({ error: 'ไม่พบคูปอง' })
      emitShopLive(req.shop.id, 'settings')
      return res.json({ success: true, deactivated: true, message: 'มีลูกค้าแลกไปแล้ว จึงปิดคูปองนี้แทนการลบ' })
    }
    const deleted = await pool.query(
      `DELETE FROM coupon_offers WHERE id = $1 AND shop_id = $2 RETURNING id`,
      [req.params.id, req.shop.id]
    )
    if (!deleted.rows[0]) return res.status(404).json({ error: 'ไม่พบคูปอง' })
    emitShopLive(req.shop.id, 'settings')
    res.json({ success: true, deactivated: false, message: 'ลบคูปองแล้ว' })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

module.exports = router
