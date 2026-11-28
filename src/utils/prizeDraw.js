const KINDS = ['wheel', 'egg', 'lottery']

function httpError(message, status) {
  const err = new Error(message)
  err.status = status
  return err
}

function normalizePrizeGameInput(body = {}) {
  const kind = KINDS.includes(body.kind) ? body.kind : ''
  const playCost = Math.round(Number(body.play_cost))
  const endsAt = new Date(body.ends_at)
  const rawPrizes = Array.isArray(body.prizes) ? body.prizes : []
  if (!kind) throw httpError('เลือกรูปแบบวงล้อ ทุบไข่ หรือล็อตเตอรี่', 400)
  if (!Number.isInteger(playCost) || playCost < 1) throw httpError('กำหนดแต้มต่อการเล่นอย่างน้อย 1', 400)
  if (Number.isNaN(endsAt.getTime()) || endsAt.getTime() <= Date.now()) {
    throw httpError('กำหนดเวลาสิ้นสุดที่ยังไม่ถึง', 400)
  }
  const limited = kind === 'egg' || kind === 'lottery'
  const minPrizes = limited ? 1 : 2
  if (rawPrizes.length < minPrizes || rawPrizes.length > 8) {
    throw httpError(limited ? 'ใส่รางวัล 1 ถึง 8 รายการ' : 'ใส่รางวัล 2 ถึง 8 รายการ', 400)
  }
  const prizes = rawPrizes.map((item, index) => {
    const name = String(item?.name || '').trim()
    const weight = Math.round(Number(item?.weight))
    const pointsReward = Math.round(Number(item?.points_reward || 0))
    const quantity = limited ? Math.round(Number(item?.quantity)) : null
    if (!name || name.length > 40) throw httpError('ชื่อรางวัลต้องไม่เกิน 40 ตัวอักษร', 400)
    if (!Number.isInteger(weight) || weight < 1 || weight > 100) {
      throw httpError('โอกาสออกต้องเป็นจำนวนเต็ม 1 ถึง 100', 400)
    }
    if (!Number.isInteger(pointsReward) || pointsReward < 0) {
      throw httpError('แต้มรางวัลต้องไม่ติดลบ', 400)
    }
    if (limited && (!Number.isInteger(quantity) || quantity < 1)) {
      throw httpError('จำนวนรางวัลต้องเป็นจำนวนเต็มตั้งแต่ 1', 400)
    }
    return { name, weight, points_reward: pointsReward, quantity, sort_order: index }
  })
  const chanceTotal = prizes.reduce((sum, item) => sum + item.weight, 0)
  if (limited && chanceTotal > 100) throw httpError('โอกาสออกรวมกันต้องไม่เกิน 100%', 400)
  if (!limited && chanceTotal !== 100) throw httpError('โอกาสออกรวมกันต้องได้ 100%', 400)
  return { kind, playCost, endsAt, prizes }
}

function pickLimitedPrize(prizes, random = Math.random) {
  const list = prizes || []
  const inStock = (item) => item.quantity_remaining == null || Number(item.quantity_remaining) > 0
  const soldOut = list.length > 0 && list.every((item) => !inStock(item))
  if (soldOut) return { soldOut: true, prize: null }
  let cursor = 0
  const roll = random() * 100
  for (const prize of list) {
    const band = Number(prize.weight) || 0
    if (roll < cursor + band) {
      if (inStock(prize)) return { soldOut: false, prize }
      return { soldOut: false, prize: null }
    }
    cursor += band
  }
  return { soldOut: false, prize: null }
}

function pickWeightedPrize(prizes, random = Math.random) {
  const list = prizes || []
  const total = list.reduce((sum, item) => sum + Number(item.weight || 0), 0)
  if (!list.length || total <= 0) return null
  let roll = random() * total
  for (const prize of list) {
    roll -= Number(prize.weight || 0)
    if (roll < 0) return prize
  }
  return list[list.length - 1]
}

async function playPrizeDraw(client, { shopId, userId, game, prizes, random }) {
  const locked = await client.query(
    `
      SELECT id, kind, status, ends_at, play_cost
      FROM prize_games
      WHERE id = $1 AND shop_id = $2
      FOR UPDATE
    `,
    [game?.id, shopId]
  )
  const current = locked.rows[0]
  if (!current || current.status !== 'active' || new Date(current.ends_at).getTime() <= Date.now()) {
    throw httpError('เกมนี้จบแล้ว', 400)
  }
  const kind = current.kind || game?.kind || 'wheel'
  const limited = kind === 'egg' || kind === 'lottery'
  let awarded = null
  if (limited) {
    const stock = await client.query(
      `
        SELECT id, name, weight, points_reward, quantity, quantity_remaining, sort_order
        FROM prize_items
        WHERE game_id = $1
        ORDER BY sort_order ASC, name ASC
        FOR UPDATE
      `,
      [current.id]
    )
    const picked = pickLimitedPrize(stock.rows, random)
    if (picked.soldOut) throw httpError('รางวัลหมดแล้ว', 400)
    awarded = picked.prize
  } else {
    awarded = pickWeightedPrize(prizes, random)
    if (!awarded) throw httpError('เกมนี้ยังไม่มีรางวัล', 400)
  }
  const { lockShopPoints, deductShopPoints, addShopPoints } = require('./shopPoints')
  const balance = await lockShopPoints(client, shopId, userId)
  const cost = Number(current.play_cost)
  if (balance < cost) throw httpError('แต้มไม่พอสำหรับเล่น', 400)
  const spent = await deductShopPoints(client, shopId, userId, cost)
  if (spent == null) throw httpError('แต้มไม่พอสำหรับเล่น', 400)
  if (limited && awarded?.id && awarded.quantity_remaining != null) {
    const taken = await client.query(
      `
        UPDATE prize_items
        SET quantity_remaining = quantity_remaining - 1
        WHERE id = $1 AND quantity_remaining > 0
        RETURNING id
      `,
      [awarded.id]
    )
    if (!taken.rows[0]) awarded = null
  }
  const prize = awarded
  const won = Number(prize?.points_reward) || 0
  const prizeName = prize?.name || 'ไม่ได้รางวัล'
  let pointsLeft = spent
  if (won > 0) pointsLeft = await addShopPoints(client, shopId, userId, won)
  await client.query(
    `
      INSERT INTO prize_plays (
        shop_id, game_id, user_id, prize_item_id, prize_name, points_spent, points_won
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7)
    `,
    [shopId, game.id, userId, prize?.id || null, prizeName, cost, won]
  )
  await client.query(
    `
      INSERT INTO point_logs (user_id, shop_id, points)
      VALUES ($1, $2, $3)
    `,
    [userId, shopId, won - cost]
  )
  const fresh = await client.query(
    `
      SELECT id, name, weight, points_reward, quantity, quantity_remaining, sort_order
      FROM prize_items
      WHERE game_id = $1
      ORDER BY sort_order ASC, name ASC
    `,
    [game.id]
  )
  return {
    prize: { id: prize?.id || null, name: prizeName, points_reward: won },
    points_spent: cost,
    points_won: won,
    points_balance: pointsLeft,
    prizes: fresh.rows,
  }
}

module.exports = {
  normalizePrizeGameInput,
  pickWeightedPrize,
  pickLimitedPrize,
  playPrizeDraw,
}
