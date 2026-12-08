const test = require('node:test')
const assert = require('node:assert/strict')
const {
  CHAT_MESSAGE_LOAD_LIMIT,
  buildLatestMessagesQuery,
  buildMessagesAfterQuery,
  parseChatAfterCursor,
} = require('../src/utils/chatMessages')

test('chat loads latest messages capped at 500', () => {
  assert.equal(CHAT_MESSAGE_LOAD_LIMIT, 500)
  const sql = buildLatestMessagesQuery({
    whereClause: 'shop_id = $1 AND user_id = $2',
  })
  assert.match(sql, /ORDER BY created_at DESC/)
  assert.match(sql, /LIMIT 500/)
  assert.match(sql, /ORDER BY cm\.created_at ASC\s*$/)
})

test('chat incremental poll query filters by after cursor', () => {
  const sql = buildMessagesAfterQuery({
    whereClause: 'cm.shop_id = $1 AND cm.user_id = $2',
    afterParamIndex: 3,
  })
  assert.match(sql, /cm\.created_at > \$3/)
  assert.match(sql, /ORDER BY cm\.created_at ASC/)
  assert.match(sql, /LIMIT 500/)
})

test('parseChatAfterCursor accepts ISO timestamps', () => {
  assert.equal(parseChatAfterCursor(undefined).afterDate, null)
  const { afterDate } = parseChatAfterCursor('2026-03-08T10:00:00.000Z')
  assert.equal(afterDate.toISOString(), '2026-03-08T10:00:00.000Z')
  assert.throws(() => parseChatAfterCursor('not-a-date'), /after ไม่ถูกต้อง/)
})
