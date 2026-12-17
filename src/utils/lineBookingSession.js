const SESSION_TTL_MS = 45 * 60 * 1000
const SLIP_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000

let sessionSchemaReady = null

async function ensureLineBookingSessionReady(pool) {
  if (!sessionSchemaReady) {
    sessionSchemaReady = pool
      .query(`
        CREATE TABLE IF NOT EXISTS line_booking_sessions (
          shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
          line_user_id TEXT NOT NULL,
          step TEXT NOT NULL DEFAULT 'idle',
          customer_name TEXT,
          phone_digits TEXT,
          user_id UUID REFERENCES users(id) ON DELETE SET NULL,
          offered_slots JSONB,
          last_booking_id UUID REFERENCES bookings(id) ON DELETE SET NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (shop_id, line_user_id)
        );
        CREATE INDEX IF NOT EXISTS ix_line_booking_sessions_updated
          ON line_booking_sessions (updated_at);
        ALTER TABLE line_booking_sessions ADD COLUMN IF NOT EXISTS selected_slot JSONB;
        ALTER TABLE line_booking_sessions ADD COLUMN IF NOT EXISTS offered_services JSONB;
      `)
      .catch((err) => {
        sessionSchemaReady = null
        throw err
      })
  }
  return sessionSchemaReady
}

async function getLineBookingSession(pool, shopId, lineUserId) {
  await ensureLineBookingSessionReady(pool)
  const result = await pool.query(
    `
      SELECT shop_id, line_user_id, step, customer_name, phone_digits, user_id,
             offered_slots, selected_slot, offered_services, last_booking_id, updated_at
      FROM line_booking_sessions
      WHERE shop_id = $1 AND line_user_id = $2
      LIMIT 1
    `,
    [shopId, lineUserId]
  )
  const row = result.rows[0]
  if (!row) return null
  const updatedAt = row.updated_at ? new Date(row.updated_at).getTime() : 0
  const ttl =
    row.step === 'await_slip' && row.last_booking_id ? SLIP_SESSION_TTL_MS : SESSION_TTL_MS
  if (Date.now() - updatedAt > ttl) {
    await clearLineBookingSession(pool, shopId, lineUserId)
    return null
  }
  return row
}

async function upsertLineBookingSession(pool, shopId, lineUserId, partial) {
  await ensureLineBookingSessionReady(pool)
  const existing = await pool.query(
    `SELECT * FROM line_booking_sessions WHERE shop_id = $1 AND line_user_id = $2 LIMIT 1`,
    [shopId, lineUserId]
  )
  const cur = existing.rows[0] || {}
  const jsonField = (key) => {
    if (partial[key] !== undefined) {
      return partial[key] == null ? null : JSON.stringify(partial[key])
    }
    if (cur[key] == null) return null
    return typeof cur[key] === 'string' ? cur[key] : JSON.stringify(cur[key])
  }

  await pool.query(
    `
      INSERT INTO line_booking_sessions (
        shop_id, line_user_id, step, customer_name, phone_digits, user_id,
        offered_slots, selected_slot, offered_services, last_booking_id, updated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10, NOW())
      ON CONFLICT (shop_id, line_user_id) DO UPDATE SET
        step = EXCLUDED.step,
        customer_name = EXCLUDED.customer_name,
        phone_digits = EXCLUDED.phone_digits,
        user_id = EXCLUDED.user_id,
        offered_slots = EXCLUDED.offered_slots,
        selected_slot = EXCLUDED.selected_slot,
        offered_services = EXCLUDED.offered_services,
        last_booking_id = EXCLUDED.last_booking_id,
        updated_at = NOW()
    `,
    [
      shopId,
      lineUserId,
      partial.step ?? cur.step ?? 'idle',
      partial.customer_name !== undefined ? partial.customer_name : cur.customer_name ?? null,
      partial.phone_digits !== undefined ? partial.phone_digits : cur.phone_digits ?? null,
      partial.user_id !== undefined ? partial.user_id : cur.user_id ?? null,
      jsonField('offered_slots'),
      jsonField('selected_slot'),
      jsonField('offered_services'),
      partial.last_booking_id !== undefined ? partial.last_booking_id : cur.last_booking_id ?? null,
    ]
  )
  return getLineBookingSession(pool, shopId, lineUserId)
}

async function clearLineBookingSession(pool, shopId, lineUserId) {
  await pool.query(
    `DELETE FROM line_booking_sessions WHERE shop_id = $1 AND line_user_id = $2`,
    [shopId, lineUserId]
  )
}

function isActiveBookingSession(session) {
  if (!session?.step) return false
  return session.step !== 'idle'
}

module.exports = {
  getLineBookingSession,
  upsertLineBookingSession,
  clearLineBookingSession,
  isActiveBookingSession,
}