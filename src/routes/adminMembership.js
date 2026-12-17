const router = require('express').Router()
const { getPool, withTransaction } = require('../db/pool')
const { isShopFeatureOn } = require('../utils/shopFeatureFlags')
const { foldActiveMembershipIntoExisting, normalizePackageInput } = require('../utils/membership')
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
        SELECT id, name, kind, price, quantity, valid_days, is_active, created_at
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
        INSERT INTO membership_packages (shop_id, name, kind, price, quantity, valid_days, is_active)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, name, kind, price, quantity, valid_days, is_active, created_at
      `,
      [req.shop.id, input.name, input.kind, input.price, input.quantity, input.valid_days, input.is_active]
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
      `SELECT id, name, kind, price, quantity, valid_days, is_active FROM membership_packages WHERE id = $1 AND shop_id = $2`,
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
        SET name = $3, price = $4, quantity = $5, valid_days = $6, is_active = $7
        WHERE id = $1 AND shop_id = $2
        RETURNING id, name, kind, price, quantity, valid_days, is_active, created_at
      `,
      [req.params.id, req.shop.id, input.name, input.price, input.quantity, input.valid_days, input.is_active]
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
          m.visits_remaining, m.credits_remaining, m.status, m.created_at, m.expires_at,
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

async function activateMembership(pool, shopId, membershipId) {
  return withTransaction(async (client) => {
    const found = await client.query(
      `
        SELECT id, package_id
        FROM user_memberships
        WHERE id = $1 AND shop_id = $2 AND status = 'pending'
        FOR UPDATE
      `,
      [membershipId, shopId]
    )
    const row = found.rows[0]
    if (!row) return null
    let validDays = null
    if (row.package_id) {
      const pkg = await client.query(
        `SELECT valid_days FROM membership_packages WHERE id = $1 AND shop_id = $2`,
        [row.package_id, shopId]
      )
      const days = Number(pkg.rows[0]?.valid_days)
      validDays = Number.isInteger(days) && days > 0 ? days : null
    }
    const result = await client.query(
      `
        UPDATE user_memberships
        SET status = 'active',
            visits_remaining = CASE WHEN kind = 'visits' THEN quantity ELSE 0 END,
            credits_remaining = CASE WHEN kind = 'credits' THEN quantity ELSE 0 END,
            slip_status = CASE WHEN slip_filename IS NOT NULL THEN 'confirmed' ELSE slip_status END,
            expires_at = CASE
              WHEN $3::int IS NULL THEN NULL
              ELSE NOW() + make_interval(days => $3::int)
            END
        WHERE id = $1 AND shop_id = $2 AND status = 'pending'
        RETURNING id, package_name, kind, quantity, visits_remaining, credits_remaining, status, expires_at
      `,
      [membershipId, shopId, validDays]
    )
    const activated = result.rows[0]
    if (!activated) return null
    const folded = await foldActiveMembershipIntoExisting(client, activated.id)
    return folded || activated
  })
}

router.get('/members', async (req, res) => {
  try {
    const pool = getPool()
    await assertMembershipOn(pool, req.shop.id)
    const q = String(req.query.q || '').trim()
    const params = [req.shop.id]
    let search = ''
    if (q) {
      params.push(`%${q}%`)
      search = `AND (u.name ILIKE $2 OR COALESCE(u.email, '') ILIKE $2 OR COALESCE(u.provider_id, '') ILIKE $2)`
    }
    const result = await pool.query(
      `
        SELECT u.id, u.name, u.email,
          CASE WHEN u.provider = 'phone' THEN u.provider_id ELSE NULL END AS phone
        FROM users u
        WHERE (
          EXISTS (SELECT 1 FROM bookings b WHERE b.user_id = u.id AND b.shop_id = $1)
          OR EXISTS (SELECT 1 FROM shop_user_points p WHERE p.user_id = u.id AND p.shop_id = $1)
          OR EXISTS (SELECT 1 FROM shop_admins sa WHERE sa.user_id = u.id AND sa.shop_id = $1)
        )
        ${search}
        ORDER BY u.name ASC
        LIMIT 30
      `,
      params
    )
    res.json({ members: result.rows })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.post('/gift', async (req, res) => {
  try {
    const pool = getPool()
    await assertMembershipOn(pool, req.shop.id)
    const packageId = req.body?.package_id
    const userId = req.body?.user_id
    if (!packageId || !userId) return res.status(400).json({ error: 'เลือกแพ็กเกจและสมาชิก' })
    const pkg = await pool.query(
      `
        SELECT id, name, kind, price, quantity, valid_days, is_active
        FROM membership_packages
        WHERE id = $1 AND shop_id = $2
      `,
      [packageId, req.shop.id]
    )
    const item = pkg.rows[0]
    if (!item || item.is_active === false) return res.status(404).json({ error: 'ไม่พบแพ็กเกจที่เปิดอยู่' })
    const member = await pool.query(
      `
        SELECT u.id, u.name
        FROM users u
        WHERE u.id = $1
          AND (
            EXISTS (SELECT 1 FROM bookings b WHERE b.user_id = u.id AND b.shop_id = $2)
            OR EXISTS (SELECT 1 FROM shop_user_points p WHERE p.user_id = u.id AND p.shop_id = $2)
            OR EXISTS (SELECT 1 FROM shop_admins sa WHERE sa.user_id = u.id AND sa.shop_id = $2)
          )
      `,
      [userId, req.shop.id]
    )
    if (!member.rows[0]) return res.status(404).json({ error: 'ไม่พบสมาชิกในร้านนี้' })
    const days = Number(item.valid_days)
    const validDays = Number.isInteger(days) && days > 0 ? days : null
    const created = await withTransaction(async (client) => {
      const inserted = await client.query(
        `
          INSERT INTO user_memberships (
            shop_id, user_id, package_id, package_name, kind, price, quantity,
            visits_remaining, credits_remaining, status, expires_at
          )
          VALUES (
            $1, $2, $3, $4, $5, 0, $6,
            CASE WHEN $5 = 'visits' THEN $6 ELSE 0 END,
            CASE WHEN $5 = 'credits' THEN $6 ELSE 0 END,
            'active',
            CASE WHEN $7::int IS NULL THEN NULL ELSE NOW() + make_interval(days => $7::int) END
          )
          RETURNING id, package_name, kind, quantity, visits_remaining, credits_remaining, status, expires_at
        `,
        [req.shop.id, userId, item.id, item.name, item.kind, item.quantity, validDays]
      )
      const row = inserted.rows[0]
      const folded = await foldActiveMembershipIntoExisting(client, row.id)
      return folded || row
    })
    res.status(201).json({
      success: true,
      message: `มอบเมมเบอร์ให้ ${member.rows[0].name} แล้ว`,
      membership: created,
    })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.post('/orders/:id/confirm', async (req, res) => {
  try {
    const pool = getPool()
    await assertMembershipOn(pool, req.shop.id)
    const membership = await activateMembership(pool, req.shop.id, req.params.id)
    if (!membership) return res.status(404).json({ error: 'ไม่พบคำขอที่รอยืนยัน' })
    res.json({ success: true, message: 'เปิดใช้เมมเบอร์แล้ว', membership })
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

router.get('/usage-summary', async (req, res) => {
  const { month } = req.query
  if (!month || !/^\d{4}-\d{2}$/.test(String(month))) {
    return res.status(400).json({ error: 'month ต้องเป็น YYYY-MM' })
  }

  try {
    const pool = getPool()
    await assertMembershipOn(pool, req.shop.id)
    const shopId = req.shop.id
    const [y, m] = String(month).split('-').map(Number)
    const from = `${month}-01`
    const lastDay = new Date(y, m, 0).getDate()
    const to = `${month}-${String(lastDay).padStart(2, '0')}`

    const result = await pool.query(
      `
        SELECT
          to_char(booking_date, 'YYYY-MM-DD') AS date,
          COUNT(*) FILTER (WHERE paid_via = 'membership_visits')::int AS visit_count,
          COUNT(*) FILTER (WHERE paid_via = 'membership_credits')::int AS credit_queue_count,
          COALESCE(SUM(
            CASE
              WHEN paid_via = 'membership_credits' THEN
                GREATEST(
                  COALESCE(membership_deposit_credits, 0),
                  COALESCE(total, 0)
                )
              ELSE 0
            END
          ), 0)::numeric AS credits_used
        FROM bookings
        WHERE shop_id = $1
          AND booking_date BETWEEN $2 AND $3
          AND status = 'done'
          AND paid_via IN ('membership_visits', 'membership_credits')
        GROUP BY booking_date
        ORDER BY date ASC
      `,
      [shopId, from, to]
    )

    const days = result.rows.map((row) => ({
      date: row.date,
      visit_count: Number(row.visit_count) || 0,
      credit_queue_count: Number(row.credit_queue_count) || 0,
      credits_used: Number(row.credits_used) || 0,
    }))

    const month_visit_count = days.reduce((sum, row) => sum + row.visit_count, 0)
    const month_credit_queue_count = days.reduce((sum, row) => sum + row.credit_queue_count, 0)
    const month_credits_used = days.reduce((sum, row) => sum + row.credits_used, 0)

    res.json({
      month: String(month),
      days,
      month_visit_count,
      month_credit_queue_count,
      month_credits_used,
    })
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
