const router = require('express').Router()
const { getPool, withTransaction } = require('../db/pool')
const { isShopFeatureOn } = require('../utils/shopFeatureFlags')
const { normalizePrizeGameInput, drawLottery } = require('../utils/prizeDraw')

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

router.get('/current', async (req, res) => {
  try {
    const pool = getPool()
    await assertPrizeDrawOn(pool, req.shop.id)
    await expireGame(pool, req.shop.id)
    const gameRes = await pool.query(
      `
        SELECT id, kind, play_cost, ends_at, status, created_at, drawn_at, winning_number, winning_prize_id
        FROM prize_games
        WHERE shop_id = $1
        ORDER BY created_at DESC
        LIMIT 1
      `,
      [req.shop.id]
    )
    const game = gameRes.rows[0] || null
    let prizes = []
    let plays = []
    if (game) {
      const prizeRes = await pool.query(
        `
          SELECT id, name, weight, points_reward, quantity, quantity_remaining, sort_order, winning_number
          FROM prize_items
          WHERE game_id = $1
          ORDER BY sort_order ASC
        `,
        [game.id]
      )
      prizes = prizeRes.rows
      const playRes = await pool.query(
        `
          SELECT p.prize_name, p.points_spent, p.points_won, p.created_at, p.ticket_number, p.lottery_result, u.name AS user_name
          FROM prize_plays p
          JOIN users u ON u.id = p.user_id
          WHERE p.game_id = $1
          ORDER BY p.created_at DESC
          LIMIT $2
        `,
        [game.id, game.kind === 'lottery' ? 300 : 20]
      )
      plays = playRes.rows
    }
    res.json({ game, prizes, plays })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.post('/games', async (req, res) => {
  const pool = getPool()
  const client = await pool.connect()
  try {
    await assertPrizeDrawOn(pool, req.shop.id)
    const input = normalizePrizeGameInput(req.body)
    await client.query('BEGIN')
    await client.query(
      `
        UPDATE prize_games
        SET status = 'ended'
        WHERE shop_id = $1 AND status = 'active' AND ends_at <= NOW()
      `,
      [req.shop.id]
    )
    const active = await client.query(
      `SELECT id FROM prize_games WHERE shop_id = $1 AND status = 'active' FOR UPDATE`,
      [req.shop.id]
    )
    if (active.rows[0]) {
      const err = new Error('มีเกมที่เปิดอยู่ ยกเลิกก่อนถึงจะเลือกรูปแบบใหม่')
      err.status = 400
      throw err
    }
    const game = await client.query(
      `
        INSERT INTO prize_games (shop_id, kind, play_cost, ends_at, status)
        VALUES ($1, $2, $3, $4, 'active')
        RETURNING id, kind, play_cost, ends_at, status
      `,
      [req.shop.id, input.kind, input.playCost, input.endsAt.toISOString()]
    )
    for (const prize of input.prizes) {
      await client.query(
        `
          INSERT INTO prize_items (
            game_id, name, weight, points_reward, quantity, quantity_remaining, sort_order
          )
          VALUES ($1, $2, $3, $4, $5, $5, $6)
        `,
        [game.rows[0].id, prize.name, prize.weight, prize.points_reward, prize.quantity, prize.sort_order]
      )
    }
    await client.query('COMMIT')
    res.status(201).json({ game: game.rows[0] })
  } catch (err) {
    await client.query('ROLLBACK').catch(() => null)
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  } finally {
    client.release()
  }
})

router.post('/games/:id/draw', async (req, res) => {
  try {
    const pool = getPool()
    await assertPrizeDrawOn(pool, req.shop.id)
    const result = await withTransaction((client) => drawLottery(client, {
      shopId: req.shop.id,
      gameId: req.params.id,
      prizeId: req.body?.prize_id,
      number: req.body?.number,
    }))
    res.json({ success: true, ...result })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.post('/games/:id/cancel', async (req, res) => {
  try {
    const pool = getPool()
    await assertPrizeDrawOn(pool, req.shop.id)
    const result = await pool.query(
      `
        UPDATE prize_games
        SET status = 'cancelled'
        WHERE id = $1 AND shop_id = $2 AND status = 'active'
        RETURNING id, status
      `,
      [req.params.id, req.shop.id]
    )
    if (!result.rows[0]) return res.status(404).json({ error: 'ไม่พบเกมที่เปิดอยู่' })
    res.json({ success: true, message: 'ยกเลิกเกมแล้ว เลือกรูปแบบใหม่ได้' })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

module.exports = router
