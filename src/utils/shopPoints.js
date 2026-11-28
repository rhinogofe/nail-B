const { getPool, withTransaction } = require('../db/pool')
const { normalizeShopSlugParam, isShopSlugFormat } = require('./shopSlug')

async function findShopFromRequest(db, req) {
  const slug = normalizeShopSlugParam(req.headers?.['x-shop-slug'] || '')
  if (!isShopSlugFormat(slug)) return null
  const result = await db.query(
    `SELECT id, slug, is_active FROM shops WHERE slug = $1 LIMIT 1`,
    [slug]
  )
  const shop = result.rows[0]
  if (!shop || shop.is_active === false) return null
  return shop
}

async function getShopPoints(db, shopId, userId) {
  const result = await db.query(
    `SELECT total_points FROM shop_user_points WHERE shop_id = $1 AND user_id = $2`,
    [shopId, userId]
  )
  return Number(result.rows[0]?.total_points) || 0
}

async function overlayShopPoints(db, shopId, user) {
  if (!user) return user
  return {
    ...user,
    total_points: await getShopPoints(db, shopId, user.id),
  }
}

async function addShopPoints(db, shopId, userId, delta) {
  const points = Number(delta) || 0
  if (!points) return getShopPoints(db, shopId, userId)
  const result = await db.query(
    `
      INSERT INTO shop_user_points (shop_id, user_id, total_points)
      VALUES ($1, $2, $3)
      ON CONFLICT (shop_id, user_id)
      DO UPDATE SET
        total_points = shop_user_points.total_points + EXCLUDED.total_points,
        updated_at = NOW()
      RETURNING total_points
    `,
    [shopId, userId, points]
  )
  return Number(result.rows[0]?.total_points) || 0
}

async function setShopPoints(db, shopId, userId, points) {
  const result = await db.query(
    `
      INSERT INTO shop_user_points (shop_id, user_id, total_points)
      VALUES ($1, $2, $3)
      ON CONFLICT (shop_id, user_id)
      DO UPDATE SET total_points = EXCLUDED.total_points, updated_at = NOW()
      RETURNING total_points
    `,
    [shopId, userId, points]
  )
  return Number(result.rows[0]?.total_points) || 0
}

async function lockShopPoints(db, shopId, userId) {
  const result = await db.query(
    `SELECT total_points FROM shop_user_points WHERE shop_id = $1 AND user_id = $2 FOR UPDATE`,
    [shopId, userId]
  )
  return Number(result.rows[0]?.total_points) || 0
}

async function deductShopPoints(db, shopId, userId, amount) {
  const result = await db.query(
    `
      UPDATE shop_user_points
      SET total_points = total_points - $3, updated_at = NOW()
      WHERE shop_id = $1 AND user_id = $2 AND total_points >= $3
      RETURNING total_points
    `,
    [shopId, userId, amount]
  )
  if (!result.rows[0]) return null
  return Number(result.rows[0].total_points)
}

/** แต้มและคูปองเดิมที่ยังไม่ผูกสาขา ย้ายไปสาขาที่ลูกค้าเปิดเองครั้งแรก */
async function claimLegacyRewards(client, userId, shopId) {
  const locked = await client.query(
    `SELECT id, total_points FROM users WHERE id = $1 FOR UPDATE`,
    [userId]
  )
  const user = locked.rows[0]
  if (!user) return { claimedPoints: 0, claimedCoupons: 0 }

  const points = Number(user.total_points) || 0
  const couponRes = await client.query(
    `SELECT id FROM coupons WHERE user_id = $1 AND shop_id IS NULL FOR UPDATE`,
    [userId]
  )
  if (points <= 0 && couponRes.rows.length === 0) {
    return { claimedPoints: 0, claimedCoupons: 0 }
  }

  if (points > 0) {
    await addShopPoints(client, shopId, userId, points)
    await client.query(`UPDATE users SET total_points = 0 WHERE id = $1`, [userId])
  }
  if (couponRes.rows.length) {
    await client.query(
      `UPDATE coupons SET shop_id = $1 WHERE user_id = $2 AND shop_id IS NULL`,
      [shopId, userId]
    )
  }
  return { claimedPoints: points, claimedCoupons: couponRes.rows.length }
}

async function claimLegacyRewardsForRequest(req, userId) {
  const pool = getPool()
  const shop = await findShopFromRequest(pool, req)
  if (!shop) return { shop: null, totalPoints: 0 }
  await withTransaction((client) => claimLegacyRewards(client, userId, shop.id))
  const totalPoints = await getShopPoints(pool, shop.id, userId)
  return { shop, totalPoints }
}

module.exports = {
  findShopFromRequest,
  getShopPoints,
  overlayShopPoints,
  addShopPoints,
  setShopPoints,
  lockShopPoints,
  deductShopPoints,
  claimLegacyRewards,
  claimLegacyRewardsForRequest,
}
