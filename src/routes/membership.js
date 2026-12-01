const router = require('express').Router()
const auth = require('../middleware/authMiddleware')
const resolveShop = require('../middleware/resolveShop')
const { getPool } = require('../db/pool')
const { isShopFeatureOn } = require('../utils/shopFeatureFlags')
const { emitShopLive } = require('../utils/bookingEvents')
const {
  parseBase64Image,
  saveBookingPaymentSlip,
  deleteBookingPaymentSlip,
  readBookingPaymentSlip,
  isPaymentSlipUploadEnabled,
  MIME_EXT,
} = require('../utils/bookingPaymentSlips')
const { groupCustomerMemberships } = require('../utils/membership')

router.use(resolveShop)
router.use(auth)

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
        SELECT id, name, kind, price, quantity, valid_days
        FROM membership_packages
        WHERE shop_id = $1 AND is_active = true
        ORDER BY created_at ASC, name ASC
      `,
      [req.shop.id]
    )
    res.json({ packages: result.rows })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.get('/mine', async (req, res) => {
  try {
    const pool = getPool()
    await assertMembershipOn(pool, req.shop.id)
    const result = await pool.query(
      `
        SELECT
          id, package_id, package_name, kind, price, quantity,
          visits_remaining, credits_remaining, status, created_at, expires_at,
          slip_filename, slip_status
        FROM user_memberships
        WHERE shop_id = $1 AND user_id = $2 AND status IN ('pending', 'active')
        ORDER BY created_at DESC
      `,
      [req.shop.id, req.user.id]
    )
    res.json({ memberships: groupCustomerMemberships(result.rows) })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.post('/purchase', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    await assertMembershipOn(pool, shopId)
    const packageId = req.body?.package_id
    if (!packageId) return res.status(400).json({ error: 'กรุณาเลือกแพ็กเกจ' })

    const pkg = await pool.query(
      `
        SELECT id, name, kind, price, quantity
        FROM membership_packages
        WHERE id = $1 AND shop_id = $2 AND is_active = true
      `,
      [packageId, shopId]
    )
    const row = pkg.rows[0]
    if (!row) return res.status(404).json({ error: 'ไม่พบแพ็กเกจของสาขานี้' })

    const inserted = await pool.query(
      `
        INSERT INTO user_memberships (
          shop_id, user_id, package_id, package_name, kind, price, quantity,
          visits_remaining, credits_remaining, status
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, 0, 0, 'pending')
        RETURNING id, package_name, kind, price, quantity, status, slip_filename, slip_status
      `,
      [shopId, req.user.id, row.id, row.name, row.kind, row.price, row.quantity]
    )
    res.status(201).json({
      success: true,
      message: 'สร้างรายการแล้ว ชำระตามช่องทางของสาขานี้ แล้วรอสาขายืนยัน',
      membership: inserted.rows[0],
    })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

function slipMime(filename) {
  const ext = String(filename || '').split('.').pop()?.toLowerCase()
  return Object.entries(MIME_EXT).find(([, value]) => value === ext)?.[0] || 'image/jpeg'
}

async function ownPendingMembership(pool, id, shopId, userId) {
  const result = await pool.query(
    `
      SELECT id, status, price, slip_filename, slip_status
      FROM user_memberships
      WHERE id = $1 AND shop_id = $2 AND user_id = $3
    `,
    [id, shopId, userId]
  )
  return result.rows[0] || null
}

router.post('/orders/:id/slip', async (req, res) => {
  const parsed = parseBase64Image(req.body?.image_data, req.body?.image_mime)
  if (!parsed) return res.status(400).json({ error: 'ต้องอัปโหลดสลิปการชำระ' })
  if (parsed.error) return res.status(400).json({ error: parsed.error })

  try {
    const pool = getPool()
    const shopId = req.shop.id
    await assertMembershipOn(pool, shopId)
    const enabled = await isPaymentSlipUploadEnabled(pool, shopId)
    if (!enabled) {
      return res.status(403).json({ error: 'สาขานี้ปิดการอัปโหลดสลิป กรุณาส่งสลิปทาง LINE' })
    }
    const order = await ownPendingMembership(pool, req.params.id, shopId, req.user.id)
    if (!order) return res.status(404).json({ error: 'ไม่พบรายการเมมเบอร์' })
    if (order.status !== 'pending') return res.status(400).json({ error: 'รายการนี้ยืนยันแล้ว' })
    if (order.slip_status === 'pending') {
      return res.status(400).json({ error: 'มีสลิปรอตรวจอยู่แล้ว — ลบก่อนอัปโหลดใหม่' })
    }

    const filename = await saveBookingPaymentSlip(parsed.buffer, parsed.ext)
    if (order.slip_filename && order.slip_filename !== filename) {
      await deleteBookingPaymentSlip(order.slip_filename)
    }
    const updated = await pool.query(
      `
        UPDATE user_memberships
        SET slip_filename = $2, slip_status = 'pending'
        WHERE id = $1
        RETURNING id, slip_filename, slip_status
      `,
      [order.id, filename]
    )
    res.json({ success: true, message: 'อัปโหลดสลิปแล้ว — รอสาขายืนยัน', slip: updated.rows[0] })
    emitShopLive(shopId, 'membership_slip', { booking_id: order.id })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.delete('/orders/:id/slip', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    await assertMembershipOn(pool, shopId)
    const order = await ownPendingMembership(pool, req.params.id, shopId, req.user.id)
    if (!order?.slip_filename) return res.status(404).json({ error: 'ไม่พบสลิป' })
    if (order.status !== 'pending') return res.status(400).json({ error: 'รายการนี้ยืนยันแล้ว' })
    if (order.slip_status === 'confirmed') {
      return res.status(400).json({ error: 'สลิปยืนยันแล้ว ลบไม่ได้' })
    }
    await deleteBookingPaymentSlip(order.slip_filename)
    await pool.query(
      `UPDATE user_memberships SET slip_filename = NULL, slip_status = NULL WHERE id = $1`,
      [order.id]
    )
    res.json({ success: true, message: 'ลบสลิปแล้ว — อัปโหลดใหม่ได้' })
    emitShopLive(shopId, 'membership_slip', { booking_id: order.id })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.get('/orders/:id/slip', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    await assertMembershipOn(pool, shopId)
    const order = await ownPendingMembership(pool, req.params.id, shopId, req.user.id)
    if (!order?.slip_filename) return res.status(404).json({ error: 'ไม่พบสลิป' })
    const buffer = await readBookingPaymentSlip(order.slip_filename)
    if (!buffer) return res.status(404).json({ error: 'ไม่พบไฟล์สลิป' })
    res.set('Cache-Control', 'private, no-store')
    res.type(slipMime(order.slip_filename))
    res.send(buffer)
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

module.exports = router
