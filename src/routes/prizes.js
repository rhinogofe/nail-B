const router = require('express').Router()
const auth = require('../middleware/authMiddleware')
const resolveShop = require('../middleware/resolveShop')
const { getPool, withTransaction } = require('../db/pool')
const { isShopFeatureOn } = require('../utils/shopFeatureFlags')
const { getShopPoints } = require('../utils/shopPoints')
const { playPrizeDraw, toCustomerPrizes } = require('../utils/prizeDraw')

router.use(resolveShop)
router.use(auth)

async function assertPrizeDrawOn(pool, shopId) {
  const on = await isShopFeatureOn(pool, shopId, 'feat_prize_draw')
  if (!on) {
    const err = new Error('สาขานี้ยังไม่เปิดสุ่มรางวัล')
    err.status = 403
    throw err
  }
}

async function expireGame(pool, shopId) {
  await pool.query(
    `
      UPDATE prize_games
      SET status = 'ended'
      WHERE shop_id = $1 AND status = 'active' AND ends_at <= NOW()
    `,
    [shopId]
  )
}

async function loadActiveGame(pool, shopId) {
  await expireGame(pool, shopId)
  const gameRes = await pool.query(
    `
      SELECT id, kind, play_cost, ends_at, status, drawn_at, winning_number, ticket_source
      FROM prize_games
      WHERE shop_id = $1 AND status = 'active'
      LIMIT 1
    `,
    [shopId]
  )
  const game = gameRes.rows[0] || null
  if (!game) return { game: null, prizes: [] }
  const prizes = await pool.query(
    `
      SELECT id, name, weight, points_reward, quantity, quantity_remaining, sort_order, winning_number,
             reward_type, coupon_discount_percent
      FROM prize_items
      WHERE game_id = $1
      ORDER BY sort_order ASC, name ASC
    `,
    [game.id]
  )
  return { game, prizes: prizes.rows }
}

router.get('/current', async (req, res) => {
  try {
    const pool = getPool()
    await assertPrizeDrawOn(pool, req.shop.id)
    const current = await loadActiveGame(pool, req.shop.id)
    const points = await getShopPoints(pool, req.shop.id, req.user.id)
    // ประวัติเฉพาะเกมที่เปิดอยู่ — เปิดรอบใหม่แล้วไม่โชว์รอบเก่า
    const history = current.game
      ? await pool.query(
        `
          SELECT prize_name, points_spent, points_won, created_at, ticket_number, lottery_result, game_id,
                 reward_type, coupon_code, coupon_discount_percent, coupon_expires_at,
                 (booking_id IS NOT NULL) AS from_booking
          FROM prize_plays
          WHERE shop_id = $1 AND user_id = $2 AND game_id = $3
          ORDER BY created_at DESC
          LIMIT $4
        `,
        [req.shop.id, req.user.id, current.game.id, current.game.kind === 'lottery' ? 300 : 8]
      )
      : { rows: [] }
    const game = current.game
      ? {
        ...current.game,
        winning_number: current.game.drawn_at ? current.game.winning_number : null,
      }
      : null
    const revealed = Boolean(current.game?.drawn_at)
    res.json({
      game,
      prizes: toCustomerPrizes(current.prizes, { revealWinningNumber: revealed }),
      points,
      history: history.rows,
    })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.post('/play', async (req, res) => {
  try {
    const pool = getPool()
    const shopId = req.shop.id
    await assertPrizeDrawOn(pool, shopId)
    const current = await loadActiveGame(pool, shopId)
    if (!current.game) return res.status(400).json({ error: 'สาขานี้ยังไม่เปิดเกม' })
    const result = await withTransaction((client) => playPrizeDraw(client, {
      shopId,
      userId: req.user.id,
      game: current.game,
      prizes: current.prizes,
      bet: req.body?.bet,
    }))
    res.json({ success: true, ...result })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

module.exports = router
