const router = require('express').Router()
const { getPool } = require('../db/pool')
const { isShopFeatureOn } = require('../utils/shopFeatureFlags')
const { normalizePackageInput } = require('../utils/membership')
const { readBookingPaymentSlip, MIME_EXT } = require('../utils/bookingPaymentSlips')

async function assertMembershipOn(pool, shopId) {
  const on = await isShopFeatureOn(pool, shopId, 'feat_membership')
  if (!on) {
    const err = new Error('สาขานี้ยังไม่เปิดเมมเบอร์')
    err.status = 403
    throw err
  }
}

router.get('/packages', async (req, res) => {
  try {
    const pool = getPool()
    await assertMembershipOn(pool, req.shop.id)
    const result = await pool.query(
      `
        SELECT id, name, kind, price, quantity, is_active, created_at
        FROM membership_packages
        WHERE shop_id = $1
        ORDER BY is_active DESC, created_at ASC
      `,
      [req.shop.id]
    )
    res.json({ packages: result.rows })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.post('/packages', async (req, res) => {
  try {
    const pool = getPool()
    await assertMembershipOn(pool, req.shop.id)
    const input = normalizePackageInput(req.body)
    const result = await pool.query(
      `
        INSERT INTO membership_packages (shop_id, name, kind, price, quantity, is_active)
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id, name, kind, price, quantity, is_active, created_at
      `,
      [req.shop.id, input.name, input.kind, input.price, input.quantity, input.is_active]
    )
    res.status(201).json({ package: result.rows[0] })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.patch('/packages/:id', async (req, res) => {
  try {
    const pool = getPool()
    await assertMembershipOn(pool, req.shop.id)
    const current = await pool.query(
      `SELECT id, name, kind, price, quantity, is_active FROM membership_packages WHERE id = $1 AND shop_id = $2`,
      [req.params.id, req.shop.id]
    )
    if (!current.rows[0]) return res.status(404).json({ error: 'ไม่พบแพ็กเกจ' })
    const input = normalizePackageInput({
      ...current.rows[0],
      ...req.body,
      kind: current.rows[0].kind,
    })
    const result = await pool.query(
      `
        UPDATE membership_packages
        SET name = $3, price = $4, quantity = $5, is_active = $6
        WHERE id = $1 AND shop_id = $2
        RETURNING id, name, kind, price, quantity, is_active, created_at
      `,
      [req.params.id, req.shop.id, input.name, input.price, input.quantity, input.is_active]
    )
    res.json({ package: result.rows[0] })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.delete('/packages/:id', async (req, res) => {
  try {
    const pool = getPool()
    await assertMembershipOn(pool, req.shop.id)
    const used = await pool.query(
      `SELECT COUNT(*)::int AS n FROM user_memberships WHERE package_id = $1 AND shop_id = $2`,
      [req.params.id, req.shop.id]
    )
    if (Number(used.rows[0]?.n) > 0) {
      const updated = await pool.query(
        `
          UPDATE membership_packages
          SET is_active = false
          WHERE id = $1 AND shop_id = $2
          RETURNING id
        `,
        [req.params.id, req.shop.id]
      )
      if (!updated.rows[0]) return res.status(404).json({ error: 'ไม่พบแพ็กเกจ' })
      return res.json({ success: true, deactivated: true, message: 'มีลูกค้าซื้อแล้ว จึงปิดแพ็กแทนการลบ' })
    }
    const deleted = await pool.query(
      `DELETE FROM membership_packages WHERE id = $1 AND shop_id = $2 RETURNING id`,
      [req.params.id, req.shop.id]
    )
    if (!deleted.rows[0]) return res.status(404).json({ error: 'ไม่พบแพ็กเกจ' })
    res.json({ success: true, deactivated: false, message: 'ลบแพ็กเกจแล้ว' })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.get('/orders', async (req, res) => {
  try {
    const pool = getPool()
    await assertMembershipOn(pool, req.shop.id)
    const result = await pool.query(
      `
        SELECT
          m.id, m.package_name, m.kind, m.price, m.quantity,
          m.visits_remaining, m.credits_remaining, m.status, m.created_at,
          m.slip_filename, m.slip_status,
          u.id AS user_id, u.name AS user_name, u.email AS user_email
        FROM user_memberships m
        JOIN users u ON u.id = m.user_id
        WHERE m.shop_id = $1
        ORDER BY CASE WHEN m.status = 'pending' THEN 0 ELSE 1 END, m.created_at DESC
        LIMIT 100
      `,
      [req.shop.id]
    )
    res.json({ orders: result.rows })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.post('/orders/:id/confirm', async (req, res) => {
  try {
    const pool = getPool()
    await assertMembershipOn(pool, req.shop.id)
    const result = await pool.query(
      `
        UPDATE user_memberships
        SET status = 'active',
            visits_remaining = CASE WHEN kind = 'visits' THEN quantity ELSE 0 END,
            credits_remaining = CASE WHEN kind = 'credits' THEN quantity ELSE 0 END,
            slip_status = CASE WHEN slip_filename IS NOT NULL THEN 'confirmed' ELSE slip_status END
        WHERE id = $1 AND shop_id = $2 AND status = 'pending'
        RETURNING id, package_name, kind, quantity, visits_remaining, credits_remaining, status
      `,
      [req.params.id, req.shop.id]
    )
    if (!result.rows[0]) return res.status(404).json({ error: 'ไม่พบคำขอที่รอยืนยัน' })
    res.json({ success: true, message: 'เปิดใช้เมมเบอร์แล้ว', membership: result.rows[0] })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.post('/orders/:id/reject', async (req, res) => {
  try {
    const pool = getPool()
    await assertMembershipOn(pool, req.shop.id)
    const result = await pool.query(
      `
        UPDATE user_memberships
        SET status = 'rejected'
        WHERE id = $1 AND shop_id = $2 AND status = 'pending'
        RETURNING id
      `,
      [req.params.id, req.shop.id]
    )
    if (!result.rows[0]) return res.status(404).json({ error: 'ไม่พบคำขอที่รอยืนยัน' })
    res.json({ success: true, message: 'ปฏิเสธคำขอแล้ว' })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.get('/orders/:id/slip', async (req, res) => {
  try {
    const pool = getPool()
    await assertMembershipOn(pool, req.shop.id)
    const result = await pool.query(
      `SELECT slip_filename FROM user_memberships WHERE id = $1 AND shop_id = $2`,
      [req.params.id, req.shop.id]
    )
    const filename = result.rows[0]?.slip_filename
    if (!filename) return res.status(404).json({ error: 'ไม่พบสลิป' })
    const buffer = await readBookingPaymentSlip(filename)
    if (!buffer) return res.status(404).json({ error: 'ไม่พบไฟล์สลิป' })
    const ext = String(filename).split('.').pop()?.toLowerCase()
    const mime = Object.entries(MIME_EXT).find(([, value]) => value === ext)?.[0] || 'image/jpeg'
    res.set('Cache-Control', 'private, no-store')
    res.type(mime)
    res.send(buffer)
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

module.exports = router
