const { normalizeChatBody } = require('./chatAccess')
const { parseBase64Image, saveChatImage, deleteChatImageFile } = require('./chatImages')

async function createChatMessage(pool, {
  shopId,
  userId,
  senderRole,
  senderId,
  body,
  imageData,
  imageMime,
  relatedUserId,
}) {
  const text = normalizeChatBody(body)
  let imageUrl = null
  let savedFilename = null

  if (imageData) {
    const parsed = parseBase64Image(imageData, imageMime)
    if (parsed?.error) {
      const err = new Error(parsed.error)
      err.status = 400
      throw err
    }
    savedFilename = await saveChatImage(shopId, parsed.buffer, parsed.ext)
    imageUrl = savedFilename
  }

  if (!text && !imageUrl) {
    const err = new Error('กรุณาพิมพ์ข้อความหรือแนบรูป')
    err.status = 400
    throw err
  }

  try {
    const result = await pool.query(
      `
        INSERT INTO chat_messages (shop_id, user_id, sender_role, sender_id, body, image_url, related_user_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, body, image_url, sender_role, sender_id, related_user_id, read_at, created_at
      `,
      [shopId, userId, senderRole, senderId, text, imageUrl, relatedUserId || null]
    )
    return result.rows[0]
  } catch (err) {
    if (savedFilename) {
      await deleteChatImageFile(shopId, savedFilename)
    }
    throw err
  }
}

const CHAT_MESSAGE_LOAD_LIMIT = 500

const MESSAGE_FIELDS = 'id, body, image_url, sender_role, sender_id, related_user_id, read_at, created_at'

const MESSAGE_FIELDS_CM = `cm.id, cm.body, cm.image_url, cm.sender_role, cm.sender_id, cm.related_user_id, cm.read_at, cm.created_at`

/** Latest N messages for a thread, returned oldest-first for display. */
function buildLatestMessagesQuery({ whereClause, extraSelect = '', extraJoin = '' }) {
  const selectExtra = extraSelect ? `, ${extraSelect}` : ''
  return `
    SELECT ${MESSAGE_FIELDS_CM}${selectExtra}
    FROM (
      SELECT id
      FROM chat_messages
      WHERE ${whereClause}
      ORDER BY created_at DESC
      LIMIT ${CHAT_MESSAGE_LOAD_LIMIT}
    ) recent
    INNER JOIN chat_messages cm ON cm.id = recent.id
    ${extraJoin}
    ORDER BY cm.created_at ASC
  `
}

/** Messages newer than a cursor, oldest-first (incremental poll). */
function buildMessagesAfterQuery({ whereClause, afterParamIndex, extraSelect = '', extraJoin = '' }) {
  const selectExtra = extraSelect ? `, ${extraSelect}` : ''
  return `
    SELECT ${MESSAGE_FIELDS_CM}${selectExtra}
    FROM chat_messages cm
    ${extraJoin}
    WHERE ${whereClause}
      AND cm.created_at > $${afterParamIndex}
    ORDER BY cm.created_at ASC
    LIMIT ${CHAT_MESSAGE_LOAD_LIMIT}
  `
}

function parseChatAfterCursor(raw) {
  if (raw == null || raw === '') return { afterDate: null }
  const afterDate = new Date(raw)
  if (Number.isNaN(afterDate.getTime())) {
    const err = new Error('after ไม่ถูกต้อง')
    err.status = 400
    throw err
  }
  return { afterDate }
}

module.exports = {
  createChatMessage,
  CHAT_MESSAGE_LOAD_LIMIT,
  MESSAGE_FIELDS,
  MESSAGE_FIELDS_CM,
  buildLatestMessagesQuery,
  buildMessagesAfterQuery,
  parseChatAfterCursor,
}
