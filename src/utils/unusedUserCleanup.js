const { withTransaction } = require('../db/pool')
const { deleteChatImageFile } = require('./chatImages')

const UNUSED_USER_DAYS = 7

function unusedAccountIsExpired(createdAt, { days = UNUSED_USER_DAYS, now = Date.now() } = {}) {
  const created = new Date(createdAt).getTime()
  if (Number.isNaN(created)) return false
  return created < now - days * 24 * 60 * 60 * 1000
}

function shouldDeleteUnusedUser(user, { hasBooking = false, isShopAdmin = false, now = Date.now() } = {}) {
  if (!user) return false
  if (user.is_admin) return false
  if (user.provider === 'system') return false
  if (isShopAdmin) return false
  if (hasBooking) return false
  return unusedAccountIsExpired(user.created_at, { now })
}

async function deleteUnusedUserRow(client, userId) {
  const found = await client.query(
    `
      SELECT id
      FROM users
      WHERE id = $1
        AND is_admin = false
        AND COALESCE(provider, '') <> 'system'
        AND NOT EXISTS (SELECT 1 FROM shop_admins sa WHERE sa.user_id = users.id)
        AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.user_id = users.id)
      FOR UPDATE
    `,
    [userId]
  )
  if (!found.rows[0]) return false

  const images = await client.query(
    `
      SELECT shop_id, image_url
      FROM chat_messages
      WHERE (user_id = $1 OR sender_id = $1)
        AND image_url IS NOT NULL
    `,
    [userId]
  )
  await Promise.all(
    images.rows.map((row) => deleteChatImageFile(row.shop_id, row.image_url))
  )
  await client.query(`DELETE FROM coupons WHERE user_id = $1`, [userId])
  await client.query(`DELETE FROM point_logs WHERE user_id = $1`, [userId])
  const deleted = await client.query(`DELETE FROM users WHERE id = $1 RETURNING id`, [userId])
  return Boolean(deleted.rows[0])
}

async function deleteUnusedAccounts(pool) {
  const found = await pool.query(
    `
      SELECT u.id
      FROM users u
      WHERE u.created_at < NOW() - ($1::int * INTERVAL '1 day')
        AND u.is_admin = false
        AND COALESCE(u.provider, '') <> 'system'
        AND NOT EXISTS (SELECT 1 FROM shop_admins sa WHERE sa.user_id = u.id)
        AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.user_id = u.id)
    `,
    [UNUSED_USER_DAYS]
  )

  let deleted = 0
  for (const row of found.rows) {
    const ok = await withTransaction(async (client) => deleteUnusedUserRow(client, row.id))
    if (ok) deleted += 1
  }
  return deleted
}

module.exports = {
  UNUSED_USER_DAYS,
  unusedAccountIsExpired,
  shouldDeleteUnusedUser,
  deleteUnusedUserRow,
  deleteUnusedAccounts,
}
