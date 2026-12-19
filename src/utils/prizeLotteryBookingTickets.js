const { isShopFeatureOn } = require('./shopFeatureFlags')

const PAID_STATUSES = ['pending', 'done']
const TICKET_SOURCES = ['points', 'booking']

function normalizeTicketSource(raw) {
  return TICKET_SOURCES.includes(raw) ? raw : 'points'
}

function randomTicketNumber(random = Math.random) {
  return String(Math.floor(random() * 1000000)).padStart(6, '0')
}

async function findBookingLotteryGame(db, shopId) {
  const result = await db.query(
    `
      SELECT id
      FROM prize_games
      WHERE shop_id = $1
        AND status = 'active'
        AND kind = 'lottery'
        AND ticket_source = 'booking'
        AND drawn_at IS NULL
        AND ends_at > NOW()
      LIMIT 1
    `,
    [shopId]
  )
  return result.rows[0] || null
}

async function issueBookingTicket(db, { shopId, gameId, userId, bookingId, random = Math.random }) {
  const existing = await db.query(
    `SELECT ticket_number FROM prize_plays WHERE game_id = $1 AND booking_id = $2 LIMIT 1`,
    [gameId, bookingId]
  )
  if (existing.rows[0]) return { ticket_number: existing.rows[0].ticket_number, created: false }

  for (let attempt = 0; attempt < 30; attempt += 1) {
    const next = randomTicketNumber(random)
    const inserted = await db.query(
      `
        INSERT INTO prize_plays (
          shop_id, game_id, user_id, prize_item_id, prize_name,
          points_spent, points_won, ticket_number, booking_id
        )
        SELECT $1, $2, $3, NULL, $4, 0, 0, $4, $5
        WHERE NOT EXISTS (
          SELECT 1 FROM prize_items WHERE game_id = $2 AND winning_number = $4
        )
        ON CONFLICT DO NOTHING
        RETURNING ticket_number
      `,
      [shopId, gameId, userId, next, bookingId]
    )
    if (inserted.rows[0]) return { ticket_number: inserted.rows[0].ticket_number, created: true }
    const raced = await db.query(
      `SELECT ticket_number FROM prize_plays WHERE game_id = $1 AND booking_id = $2 LIMIT 1`,
      [gameId, bookingId]
    )
    if (raced.rows[0]) return { ticket_number: raced.rows[0].ticket_number, created: false }
  }
  throw new Error('ออกเลขลอตเตอรี่ไม่สำเร็จ')
}

async function revokeBookingTickets(db, bookingId) {
  const result = await db.query(
    `
      DELETE FROM prize_plays
      WHERE booking_id = $1 AND lottery_result IS NULL
      RETURNING id
    `,
    [bookingId]
  )
  return result.rowCount
}

/**
 * ทำให้ลอตเตอรี่ของคิวตรงกับสถานะปัจจุบัน:
 * คิวชำระแล้ว (pending/done) + มีเกมลอตเตอรี่โหมด "ได้จากการจอง" เปิดอยู่ → ออก 1 ใบ
 * คิวไม่ได้ชำระแล้ว → ถอนใบที่ยังไม่ออกรางวัล
 */
async function syncBookingLotteryTicket(db, shopId, bookingId, { random } = {}) {
  if (!bookingId) return null
  const bookingRes = await db.query(
    `SELECT id, user_id, status FROM bookings WHERE id = $1 AND shop_id = $2 LIMIT 1`,
    [bookingId, shopId]
  )
  const booking = bookingRes.rows[0]
  const paid = Boolean(booking?.user_id) && PAID_STATUSES.includes(booking.status)
  if (!paid) {
    const revoked = await revokeBookingTickets(db, bookingId)
    return { action: revoked ? 'revoked' : 'none' }
  }
  if (!(await isShopFeatureOn(db, shopId, 'feat_prize_draw'))) return { action: 'none' }
  const game = await findBookingLotteryGame(db, shopId)
  if (!game) return { action: 'none' }
  const ticket = await issueBookingTicket(db, {
    shopId,
    gameId: game.id,
    userId: booking.user_id,
    bookingId,
    random,
  })
  return { action: ticket.created ? 'issued' : 'none', ticket_number: ticket.ticket_number }
}

function syncBookingLotteryTicketSafe(db, shopId, bookingId) {
  return syncBookingLotteryTicket(db, shopId, bookingId).catch((err) => {
    console.error(`prize lottery booking ticket sync failed booking=${bookingId}:`, err.message)
    return null
  })
}

module.exports = {
  TICKET_SOURCES,
  normalizeTicketSource,
  syncBookingLotteryTicket,
  syncBookingLotteryTicketSafe,
}
