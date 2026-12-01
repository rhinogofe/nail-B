const { deleteChatImageFile, deleteChatImagesForConversation } = require('./chatImages')

const CHAT_RETENTION_DAYS = 3

function daysAgoMs(days, now = Date.now()) {
  return now - days * 24 * 60 * 60 * 1000
}

function conversationIsIdle(lastCreatedAt, { days = CHAT_RETENTION_DAYS, now = Date.now() } = {}) {
  const last = new Date(lastCreatedAt).getTime()
  if (Number.isNaN(last)) return false
  return last < daysAgoMs(days, now)
}

function systemMessageIsExpired(createdAt, { days = CHAT_RETENTION_DAYS, now = Date.now() } = {}) {
  const created = new Date(createdAt).getTime()
  if (Number.isNaN(created)) return false
  return created < daysAgoMs(days, now)
}

async function loadSystemChatUserIds(pool) {
  const result = await pool.query(
    `
      SELECT id
      FROM users
      WHERE provider = 'system'
      UNION
      SELECT setting_value::uuid
      FROM shop_settings
      WHERE setting_key = 'system_chat_user_id'
        AND setting_value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    `
  )
  return result.rows.map((row) => row.id)
}

async function expireIdleConversations(pool, systemUserIds) {
  const result = await pool.query(
    `
      SELECT shop_id, user_id
      FROM chat_messages
      WHERE NOT (user_id = ANY($1::uuid[]))
      GROUP BY shop_id, user_id
      HAVING MAX(created_at) < NOW() - ($2::int * INTERVAL '1 day')
         AND COUNT(*) FILTER (WHERE sender_role = 'system') = 0
    `,
    [systemUserIds, CHAT_RETENTION_DAYS]
  )

  let conversations = 0
  let messages = 0
  for (const row of result.rows) {
    await deleteChatImagesForConversation(pool, row.shop_id, row.user_id)
    const deleted = await pool.query(
      `DELETE FROM chat_messages WHERE shop_id = $1 AND user_id = $2`,
      [row.shop_id, row.user_id]
    )
    conversations += 1
    messages += deleted.rowCount || 0
  }
  return { conversations, messages }
}

async function expireOldSystemMessages(pool, systemUserIds) {
  if (!systemUserIds.length) return 0
  const result = await pool.query(
    `
      SELECT id, shop_id, image_url
      FROM chat_messages
      WHERE user_id = ANY($1::uuid[])
        AND created_at < NOW() - ($2::int * INTERVAL '1 day')
    `,
    [systemUserIds, CHAT_RETENTION_DAYS]
  )
  if (!result.rows.length) return 0

  await Promise.all(
    result.rows
      .filter((row) => row.image_url)
      .map((row) => deleteChatImageFile(row.shop_id, row.image_url))
  )
  await pool.query(
    `DELETE FROM chat_messages WHERE id = ANY($1::uuid[])`,
    [result.rows.map((row) => row.id)]
  )
  return result.rows.length
}

async function expireStaleChats(pool) {
  const systemUserIds = await loadSystemChatUserIds(pool)
  const idle = await expireIdleConversations(pool, systemUserIds)
  const systemMessages = await expireOldSystemMessages(pool, systemUserIds)
  return {
    conversations: idle.conversations,
    messages: idle.messages + systemMessages,
    systemMessages,
  }
}

module.exports = {
  CHAT_RETENTION_DAYS,
  conversationIsIdle,
  systemMessageIsExpired,
  loadSystemChatUserIds,
  expireIdleConversations,
  expireOldSystemMessages,
  expireStaleChats,
}
