const router = require('express').Router()
const { getPool, withTransaction } = require('../db/pool')
const { isShopFeatureOn } = require('../utils/shopFeatureFlags')
const { normalizePrizeGameInput, drawLottery } = require('../utils/prizeDraw')
const { TICKET_SOURCES } = require('../utils/prizeLotteryBookingTickets')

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

async function loadGameBundle(pool, shopId, gameId) {
  const gameRes = await pool.query(
    `
      SELECT id, kind, play_cost, ends_at, status, created_at, drawn_at, winning_number, winning_prize_id, ticket_source
      FROM prize_games
      WHERE id = $1 AND shop_id = $2
      LIMIT 1
    `,
    [gameId, shopId]
  )
  const game = gameRes.rows[0] || null
  if (!game) return null
  const prizeRes = await pool.query(
    `
      SELECT id, name, weight, points_reward, quantity, quantity_remaining, sort_order, winning_number,
             reward_type, coupon_discount_percent
      FROM prize_items
      WHERE game_id = $1
      ORDER BY sort_order ASC
    `,
    [game.id]
  )
  const playRes = await pool.query(
    `
      SELECT p.prize_name, p.points_spent, p.points_won, p.created_at, p.ticket_number, p.lottery_result,
             p.reward_type, p.coupon_code, p.coupon_discount_percent, p.coupon_expires_at, u.name AS user_name,
             (p.booking_id IS NOT NULL) AS from_booking
      FROM prize_plays p
      JOIN users u ON u.id = p.user_id
      WHERE p.game_id = $1
      ORDER BY p.created_at DESC
    `,
    [game.id]
  )
  return { game, prizes: prizeRes.rows, plays: playRes.rows }
}

router.get('/current', async (req, res) => {
  try {
    const pool = getPool()
    await assertPrizeDrawOn(pool, req.shop.id)
    await expireGame(pool, req.shop.id)
    const gameRes = await pool.query(
      `
        SELECT id, kind, play_cost, ends_at, status, created_at, drawn_at, winning_number, winning_prize_id, ticket_source
        FROM prize_games
        WHERE shop_id = $1 AND status = 'active'
        ORDER BY created_at DESC
        LIMIT 1
      `,
      [req.shop.id]
    )
    const game = gameRes.rows[0] || null
    if (!game) return res.json({ game: null, prizes: [], plays: [] })
    const bundle = await loadGameBundle(pool, req.shop.id, game.id)
    res.json(bundle || { game: null, prizes: [], plays: [] })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.get('/games/history', async (req, res) => {
  try {
    const pool = getPool()
    await assertPrizeDrawOn(pool, req.shop.id)
    await expireGame(pool, req.shop.id)
    const result = await pool.query(
      `
        SELECT
          g.id, g.kind, g.play_cost, g.ends_at, g.status, g.created_at, g.drawn_at,
          COUNT(p.id)::int AS play_count
        FROM prize_games g
        LEFT JOIN prize_plays p ON p.game_id = g.id
        WHERE g.shop_id = $1
          AND g.status IN ('ended', 'cancelled')
        GROUP BY g.id
        ORDER BY g.created_at DESC
        LIMIT 100
      `,
      [req.shop.id]
    )
    res.json({ games: result.rows })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.get('/games/:id', async (req, res) => {
  try {
    const pool = getPool()
    await assertPrizeDrawOn(pool, req.shop.id)
    const bundle = await loadGameBundle(pool, req.shop.id, req.params.id)
    if (!bundle) return res.status(404).json({ error: 'ไม่พบเกม' })
    res.json(bundle)
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.delete('/games/:id', async (req, res) => {
  try {
    const pool = getPool()
    await assertPrizeDrawOn(pool, req.shop.id)
    const existing = await pool.query(
      `
        SELECT id, status
        FROM prize_games
        WHERE id = $1 AND shop_id = $2
      `,
      [req.params.id, req.shop.id]
    )
    const game = existing.rows[0]
    if (!game) return res.status(404).json({ error: 'ไม่พบเกม' })
    if (game.status === 'active') {
      return res.status(400).json({ error: 'เกมที่ยังเปิดอยู่ ยกเลิกก่อนแล้วค่อยลบประวัติ' })
    }
    await pool.query(
      `DELETE FROM prize_games WHERE id = $1 AND shop_id = $2`,
      [req.params.id, req.shop.id]
    )
    res.json({ success: true, message: 'ลบประวัติเกมแล้ว' })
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
        INSERT INTO prize_games (shop_id, kind, play_cost, ends_at, status, ticket_source)
        VALUES ($1, $2, $3, $4, 'active', $5)
        RETURNING id, kind, play_cost, ends_at, status, ticket_source
      `,
      [req.shop.id, input.kind, input.playCost, input.endsAt.toISOString(), input.ticketSource]
    )
    for (const prize of input.prizes) {
      await client.query(
        `
          INSERT INTO prize_items (
            game_id, name, weight, points_reward, quantity, quantity_remaining, sort_order,
            reward_type, coupon_discount_percent
          )
          VALUES ($1, $2, $3, $4, $5, $5, $6, $7, $8)
        `,
        [
          game.rows[0].id,
          prize.name,
          prize.weight,
          prize.points_reward,
          prize.quantity,
          prize.sort_order,
          prize.reward_type || 'points',
          prize.coupon_discount_percent,
        ]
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

router.patch('/games/:id/ticket-source', async (req, res) => {
  try {
    const pool = getPool()
    await assertPrizeDrawOn(pool, req.shop.id)
    const source = req.body?.ticket_source
    if (!TICKET_SOURCES.includes(source)) {
      return res.status(400).json({ error: 'เลือกโหมดแต้มซื้อ หรือได้จากคิวที่ชำระแล้ว' })
    }
    const result = await pool.query(
      `
        UPDATE prize_games
        SET ticket_source = $3
        WHERE id = $1 AND shop_id = $2 AND status = 'active' AND kind = 'lottery' AND drawn_at IS NULL
        RETURNING id, ticket_source
      `,
      [req.params.id, req.shop.id, source]
    )
    if (!result.rows[0]) {
      return res.status(404).json({ error: 'ไม่พบลอตเตอรี่ที่เปิดอยู่และยังไม่ออกรางวัล' })
    }
    res.json({
      success: true,
      ticket_source: result.rows[0].ticket_source,
      message: source === 'booking'
        ? 'เปิดแล้ว ลูกค้าได้ลอตเตอรี่เมื่อคิวยืนยันชำระ'
        : 'ปิดแล้ว ลูกค้ากลับไปใช้แต้มซื้อลอตเตอรี่',
    })
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  }
})

router.patch('/games/:id', async (req, res) => {
  const pool = getPool()
  const client = await pool.connect()
  try {
    await assertPrizeDrawOn(pool, req.shop.id)
    await client.query('BEGIN')
    const gameRes = await client.query(
      `
        SELECT id, kind, play_cost, ends_at, status, drawn_at, ticket_source
        FROM prize_games
        WHERE id = $1 AND shop_id = $2
        FOR UPDATE
      `,
      [req.params.id, req.shop.id]
    )
    const game = gameRes.rows[0]
    if (!game || game.status !== 'active') {
      const err = new Error('ไม่พบเกมที่เปิดอยู่')
      err.status = 404
      throw err
    }
    if (game.kind === 'lottery' && game.drawn_at) {
      const err = new Error('ออกรางวัลแล้ว แก้รายการรางวัลไม่ได้')
      err.status = 400
      throw err
    }
    const input = normalizePrizeGameInput({
      ...req.body,
      kind: game.kind,
      ticket_source: req.body?.ticket_source ?? game.ticket_source,
    })
    await client.query(
      `
        UPDATE prize_games
        SET play_cost = $3, ends_at = $4, ticket_source = $5
        WHERE id = $1 AND shop_id = $2 AND status = 'active'
      `,
      [game.id, req.shop.id, input.playCost, input.endsAt.toISOString(), input.ticketSource]
    )

    const existingRes = await client.query(
      `
        SELECT id, name, weight, points_reward, quantity, quantity_remaining, sort_order, winning_number,
               reward_type, coupon_discount_percent
        FROM prize_items
        WHERE game_id = $1
        ORDER BY sort_order ASC
        FOR UPDATE
      `,
      [game.id]
    )
    const existing = existingRes.rows
    const incoming = input.prizes
    const keepIds = new Set()

    for (let index = 0; index < incoming.length; index += 1) {
      const prize = incoming[index]
      const prev = existing[index] || null
      if (prev) {
        keepIds.add(prev.id)
        if (game.kind === 'egg') {
          const awarded = Math.max(0, Number(prev.quantity || 0) - Number(prev.quantity_remaining || 0))
          if (prize.quantity < awarded) {
            const err = new Error(`จำนวนของ «${prize.name}» ต้องไม่น้อยกว่าที่แจกไปแล้ว (${awarded})`)
            err.status = 400
            throw err
          }
          await client.query(
            `
              UPDATE prize_items
              SET name = $2, weight = $3, points_reward = $4, quantity = $5,
                  quantity_remaining = $6, sort_order = $7,
                  reward_type = $8, coupon_discount_percent = $9
              WHERE id = $1
            `,
            [
              prev.id,
              prize.name,
              prize.weight,
              prize.points_reward,
              prize.quantity,
              prize.quantity - awarded,
              prize.sort_order,
              prize.reward_type || 'points',
              prize.coupon_discount_percent,
            ]
          )
        } else {
          await client.query(
            `
              UPDATE prize_items
              SET name = $2, weight = $3, points_reward = $4, quantity = $5,
                  quantity_remaining = $6, sort_order = $7,
                  reward_type = $8, coupon_discount_percent = $9
              WHERE id = $1
            `,
            [
              prev.id,
              prize.name,
              prize.weight,
              prize.points_reward,
              prize.quantity,
              prize.quantity,
              prize.sort_order,
              prize.reward_type || 'points',
              prize.coupon_discount_percent,
            ]
          )
        }
      } else {
        const inserted = await client.query(
          `
            INSERT INTO prize_items (
              game_id, name, weight, points_reward, quantity, quantity_remaining, sort_order,
              reward_type, coupon_discount_percent
            )
            VALUES ($1, $2, $3, $4, $5, $5, $6, $7, $8)
            RETURNING id
          `,
          [
            game.id,
            prize.name,
            prize.weight,
            prize.points_reward,
            prize.quantity,
            prize.sort_order,
            prize.reward_type || 'points',
            prize.coupon_discount_percent,
          ]
        )
        keepIds.add(inserted.rows[0].id)
      }
    }

    for (const row of existing) {
      if (keepIds.has(row.id)) continue
      if (game.kind === 'egg') {
        const awarded = Math.max(0, Number(row.quantity || 0) - Number(row.quantity_remaining || 0))
        if (awarded > 0) {
          const err = new Error(`ลบ «${row.name}» ไม่ได้ เพราะแจกไปแล้ว`)
          err.status = 400
          throw err
        }
      }
      if (row.winning_number) {
        const err = new Error(`ลบ «${row.name}» ไม่ได้ เพราะออกรางวัลแล้ว`)
        err.status = 400
        throw err
      }
      const used = await client.query(
        `SELECT 1 FROM prize_plays WHERE prize_item_id = $1 LIMIT 1`,
        [row.id]
      )
      if (used.rows[0]) {
        const err = new Error(`ลบ «${row.name}» ไม่ได้ เพราะมีประวัติการเล่น`)
        err.status = 400
        throw err
      }
      await client.query(`DELETE FROM prize_items WHERE id = $1`, [row.id])
    }

    await client.query('COMMIT')
    res.json({ success: true, message: 'บันทึกการแก้ไขแล้ว' })
  } catch (err) {
    await client.query('ROLLBACK').catch(() => null)
    if (err.status) return res.status(err.status).json({ error: err.message })
    res.status(500).json({ error: err.message })
  } finally {
    client.release()
  }
})

module.exports = router
