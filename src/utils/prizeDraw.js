const crypto = require('crypto')
const { normalizeTicketSource } = require('./prizeLotteryBookingTickets')

const KINDS = ['wheel', 'egg', 'lottery', 'slot']
const SLOT_BETS = [10, 50, 100]
const REWARD_TYPES = ['points', 'coupon']

const SLOT_SYMBOLS = [
  { id: 'seven', emoji: '7', name: 'เซเว่น', multiplier: 50 },
  { id: 'gem', emoji: '💎', name: 'เพชร', multiplier: 25 },
  { id: 'star', emoji: '⭐', name: 'ดาว', multiplier: 15 },
  { id: 'bell', emoji: '🔔', name: 'กระดิ่ง', multiplier: 10 },
  { id: 'lemon', emoji: '🍋', name: 'เลมอน', multiplier: 6 },
  { id: 'cherry', emoji: '🍒', name: 'เชอร์รี', multiplier: 5 },
]

function httpError(message, status) {
  const err = new Error(message)
  err.status = status
  return err
}

function generateCouponCode(length = 10) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const bytes = crypto.randomBytes(length)
  let code = ''
  for (let i = 0; i < length; i += 1) {
    code += chars[bytes[i] % chars.length]
  }
  return code
}

async function generateUniqueCouponCode(client) {
  for (let i = 0; i < 10; i += 1) {
    const code = generateCouponCode(10)
    const found = await client.query(
      `SELECT id FROM coupons WHERE coupon_code = $1 LIMIT 1`,
      [code]
    )
    if (!found.rows[0]) return code
  }
  throw httpError('ไม่สามารถสร้างคูปองรางวัลได้ กรุณาลองใหม่', 500)
}

/** คูปองจากรางวัลหมดอายุตามวันสิ้นสุดเกม */
async function issuePrizeCoupon(client, {
  shopId,
  userId,
  prizeName,
  discountPercent,
  expiresAt,
}) {
  const discount = Math.round(Number(discountPercent))
  if (!Number.isInteger(discount) || discount < 1 || discount > 100) {
    throw httpError('ส่วนลดคูปองรางวัลไม่ถูกต้อง', 400)
  }
  const ends = expiresAt ? new Date(expiresAt) : null
  if (!ends || Number.isNaN(ends.getTime())) {
    throw httpError('วันหมดอายุคูปองรางวัลไม่ถูกต้อง', 400)
  }
  const code = await generateUniqueCouponCode(client)
  const created = await client.query(
    `
      INSERT INTO coupons (
        user_id, shop_id, coupon_code, discount_percent, required_points,
        offer_id, offer_name, expires_at
      )
      VALUES ($1, $2, $3, $4, 0, NULL, $5, $6)
      RETURNING id, coupon_code, discount_percent, offer_name, expires_at
    `,
    [userId, shopId, code, discount, prizeName || 'คูปองจากสุ่มรางวัล', ends.toISOString()]
  )
  return created.rows[0]
}

function normalizePrizeGameInput(body = {}) {
  const kind = KINDS.includes(body.kind) ? body.kind : ''
  const playCost = Math.round(Number(body.play_cost))
  const endsAt = new Date(body.ends_at)
  const rawPrizes = Array.isArray(body.prizes) ? body.prizes : []
  if (!kind) throw httpError('เลือกรูปแบบวงล้อ ทุบไข่ ล็อตเตอรี่ หรือสล็อต', 400)
  if (Number.isNaN(endsAt.getTime()) || endsAt.getTime() <= Date.now()) {
    throw httpError('กำหนดเวลาสิ้นสุดที่ยังไม่ถึง', 400)
  }
  if (kind === 'slot') {
    const playCost = Math.round(Number(body.play_cost))
    if (!Number.isInteger(playCost) || playCost < 1) {
      throw httpError('กำหนดแต้มขั้นต่ำที่ต้องมีเพื่อเล่นอย่างน้อย 1', 400)
    }
    const prizes = SLOT_SYMBOLS.map((item, index) => {
      const fromAdmin = rawPrizes[index] || rawPrizes.find((row) => row?.id === item.id)
      const multiplier = Math.round(Number(fromAdmin?.points_reward ?? fromAdmin?.multiplier ?? item.multiplier))
      const weight = Math.round(Number(fromAdmin?.weight ?? 0))
      if (!Number.isInteger(multiplier) || multiplier < 1 || multiplier > 9999) {
        throw httpError(`ตัวคูณของ ${item.name} ต้องเป็นจำนวนเต็มตั้งแต่ 1`, 400)
      }
      if (!Number.isInteger(weight) || weight < 1 || weight > 100) {
        throw httpError(`โอกาสออกของ ${item.name} ต้องเป็นจำนวนเต็ม 1 ถึง 100`, 400)
      }
      return {
        name: `${item.emoji} ${item.name}`,
        weight,
        points_reward: multiplier,
        quantity: null,
        reward_type: 'points',
        coupon_discount_percent: null,
        sort_order: index,
      }
    })
    const chanceTotal = prizes.reduce((sum, row) => sum + row.weight, 0)
    if (chanceTotal !== 100) throw httpError('โอกาสออกรวมกันต้องได้ 100%', 400)
    return { kind, playCost, endsAt, prizes, ticketSource: 'points' }
  }
  const isLottery = kind === 'lottery'
  const ticketSource = isLottery ? normalizeTicketSource(body.ticket_source) : 'points'
  const fromBookings = ticketSource === 'booking'
  if (!fromBookings && (!Number.isInteger(playCost) || playCost < 1)) {
    throw httpError('กำหนดแต้มต่อการเล่นอย่างน้อย 1', 400)
  }
  const limited = kind === 'egg'
  const minPrizes = kind === 'wheel' ? 2 : 1
  if (rawPrizes.length < minPrizes || rawPrizes.length > 8) {
    throw httpError(kind === 'wheel' ? 'ใส่รางวัล 2 ถึง 8 รายการ' : 'ใส่รางวัล 1 ถึง 8 รายการ', 400)
  }
  const prizes = rawPrizes.map((item, index) => {
    const name = String(item?.name || '').trim() || (isLottery ? `รางวัลที่ ${index + 1}` : '')
    const weight = Math.round(Number(item?.weight))
    const rewardType = REWARD_TYPES.includes(String(item?.reward_type || '').toLowerCase())
      ? String(item.reward_type).toLowerCase()
      : 'points'
    const quantity = limited ? Math.round(Number(item?.quantity)) : null
    if (!name || name.length > 40) throw httpError('ชื่อรางวัลต้องไม่เกิน 40 ตัวอักษร', 400)
    if (!isLottery && (!Number.isInteger(weight) || weight < 1 || weight > 100)) {
      throw httpError('โอกาสออกต้องเป็นจำนวนเต็ม 1 ถึง 100', 400)
    }
    if (limited && (!Number.isInteger(quantity) || quantity < 1)) {
      throw httpError('จำนวนรางวัลต้องเป็นจำนวนเต็มตั้งแต่ 1', 400)
    }
    if (rewardType === 'coupon') {
      const discount = Math.round(Number(item?.coupon_discount_percent ?? item?.points_reward))
      if (!Number.isInteger(discount) || discount < 1 || discount > 100) {
        throw httpError('คูปองรางวัลต้องระบุส่วนลด 1 ถึง 100%', 400)
      }
      return {
        name,
        weight: isLottery ? 1 : weight,
        points_reward: 0,
        quantity: isLottery ? 1 : quantity,
        reward_type: 'coupon',
        coupon_discount_percent: discount,
        sort_order: index,
      }
    }
    const pointsReward = Math.round(Number(item?.points_reward || 0))
    if (isLottery && (!Number.isInteger(pointsReward) || pointsReward < 1)) {
      throw httpError('ใส่แต้มรางวัลอย่างน้อย 1 หรือเลือกเป็นคูปอง', 400)
    }
    if (!Number.isInteger(pointsReward) || pointsReward < 0) {
      throw httpError('แต้มรางวัลต้องไม่ติดลบ', 400)
    }
    return {
      name,
      weight: isLottery ? 1 : weight,
      points_reward: pointsReward,
      quantity: isLottery ? 1 : quantity,
      reward_type: 'points',
      coupon_discount_percent: null,
      sort_order: index,
    }
  })
  const chanceTotal = prizes.reduce((sum, item) => sum + item.weight, 0)
  if (limited && chanceTotal > 100) throw httpError('โอกาสออกรวมกันต้องไม่เกิน 100%', 400)
  if (!limited && !isLottery && chanceTotal !== 100) throw httpError('โอกาสออกรวมกันต้องได้ 100%', 400)
  const storedPlayCost = Number.isInteger(playCost) && playCost >= 1 ? playCost : 1
  return { kind, playCost: storedPlayCost, endsAt, prizes, ticketSource }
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

function normalizeDrawNumber(raw) {
  const text = String(raw ?? '').trim()
  if (!/^\d{6}$/.test(text)) throw httpError('เลขรางวัลต้องเป็นตัวเลข 6 หลัก', 400)
  return text
}

function pickCustomerTicket(numbers, random = Math.random) {
  const list = [...new Set((numbers || []).map((item) => String(item || '').trim()).filter((item) => /^\d{6}$/.test(item)))]
  if (!list.length) return null
  const index = Math.min(list.length - 1, Math.floor(random() * list.length))
  return list[index]
}

function randomTicketNumber(random = Math.random) {
  return String(Math.floor(random() * 1000000)).padStart(6, '0')
}

function toCustomerPrizes(rows, { revealWinningNumber = false } = {}) {
  return (rows || []).map((item) => ({
    id: item.id,
    name: item.name,
    weight: Number(item.weight) || 0,
    points_reward: Number(item.points_reward) || 0,
    quantity: item.quantity ?? null,
    quantity_remaining: item.quantity_remaining ?? null,
    reward_type: item.reward_type === 'coupon' ? 'coupon' : 'points',
    coupon_discount_percent: item.coupon_discount_percent != null
      ? Number(item.coupon_discount_percent)
      : null,
    sort_order: item.sort_order,
    winning_number: revealWinningNumber ? item.winning_number : null,
  }))
}

function slotEmojiFromPrizeName(name) {
  return String(name || '').trim().split(/\s+/)[0] || '7'
}

function pickSlotSymbol(prizes, random = Math.random) {
  const list = prizes || []
  const total = list.reduce((sum, item) => sum + Number(item.weight || 0), 0)
  if (!list.length || total <= 0) return slotEmojiFromPrizeName(list[0]?.name)
  let roll = random() * total
  for (const prize of list) {
    roll -= Number(prize.weight || 0)
    if (roll < 0) return slotEmojiFromPrizeName(prize.name)
  }
  return slotEmojiFromPrizeName(list[list.length - 1].name)
}

function pickSlotReels(prizes, random = Math.random) {
  return [
    pickSlotSymbol(prizes, random),
    pickSlotSymbol(prizes, random),
    pickSlotSymbol(prizes, random),
  ]
}

function slotMultiplierForEmoji(emoji, prizes) {
  const row = (prizes || []).find((item) => slotEmojiFromPrizeName(item.name) === emoji)
  return Math.max(0, Number(row?.points_reward) || 0)
}

function evaluateSlotSpin(reels, bet, prizes) {
  const stake = Math.max(0, Math.round(Number(bet) || 0))
  const [a, b, c] = reels || []
  if (!a || !b || !c) {
    return { payout: 0, kind: 'lose', prizeName: 'ไม่ได้รางวัล' }
  }
  if (a === b && b === c) {
    const multiplier = slotMultiplierForEmoji(a, prizes)
    return {
      payout: stake * multiplier,
      kind: 'triple',
      prizeName: `${a} สามช่อง x${multiplier}`,
    }
  }
  if (a === b || b === c || a === c) {
    return { payout: stake, kind: 'pair', prizeName: 'ออกซ้ำสองช่อง' }
  }
  return { payout: 0, kind: 'lose', prizeName: 'ไม่ตรง' }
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

async function issueLotteryTicket(client, { shopId, userId, game, random = Math.random }) {
  const { lockShopPoints, deductShopPoints } = require('./shopPoints')
  const balance = await lockShopPoints(client, shopId, userId)
  const cost = Number(game.play_cost)
  if (balance < cost) throw httpError('แต้มไม่พอสำหรับเล่น', 400)
  const spent = await deductShopPoints(client, shopId, userId, cost)
  if (spent == null) throw httpError('แต้มไม่พอสำหรับเล่น', 400)
  let ticket = ''
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const next = randomTicketNumber(random)
    const exists = await client.query(
      `
        SELECT 1 FROM prize_plays WHERE game_id = $1 AND ticket_number = $2
        UNION ALL
        SELECT 1 FROM prize_items WHERE game_id = $1 AND winning_number = $2
        LIMIT 1
      `,
      [game.id, next]
    )
    if (exists.rows[0]) continue
    await client.query('SAVEPOINT ticket_try')
    try {
      await client.query(
        `
          INSERT INTO prize_plays (
            shop_id, game_id, user_id, prize_item_id, prize_name, points_spent, points_won, ticket_number
          )
          VALUES ($1, $2, $3, NULL, $4, $5, 0, $4)
        `,
        [shopId, game.id, userId, next, cost]
      )
      ticket = next
      break
    } catch (err) {
      await client.query('ROLLBACK TO SAVEPOINT ticket_try')
      if (err.code !== '23505') throw err
    }
  }
  if (!ticket) throw httpError('ออกเลขไม่สำเร็จ ลองอีกครั้ง', 400)
  await client.query(
    `INSERT INTO point_logs (user_id, shop_id, points) VALUES ($1, $2, $3)`,
    [userId, shopId, -cost]
  )
  return {
    ticket_number: ticket,
    prize: null,
    points_spent: cost,
    points_won: 0,
    points_balance: spent,
    prizes: [],
  }
}

async function drawLottery(client, { shopId, gameId, prizeId, number, random = Math.random }) {
  const locked = await client.query(
    `
      SELECT id, kind, status, drawn_at, ends_at
      FROM prize_games
      WHERE id = $1 AND shop_id = $2
      FOR UPDATE
    `,
    [gameId, shopId]
  )
  const game = locked.rows[0]
  if (!game || game.kind !== 'lottery') throw httpError('เกมนี้ไม่ใช่ลอตเตอรี่', 400)
  if (game.status !== 'active') throw httpError('เกมนี้จบแล้ว', 400)
  if (game.drawn_at) throw httpError('ออกรางวัลไปแล้ว', 400)
  const prizes = await client.query(
    `
      SELECT id, name, points_reward, winning_number, reward_type, coupon_discount_percent
      FROM prize_items
      WHERE game_id = $1
      ORDER BY sort_order ASC, name ASC
    `,
    [game.id]
  )
  const prize = prizes.rows.find((item) => String(item.id) === String(prizeId || ''))
  if (!prize) throw httpError('เลือกรางวัลที่จะออก', 400)
  if (prize.winning_number) throw httpError('รางวัลนี้ออกเลขแล้ว', 400)
  const rewardType = prize.reward_type === 'coupon' ? 'coupon' : 'points'
  const pointsWon = rewardType === 'coupon' ? 0 : (Number(prize.points_reward) || 0)
  const couponDiscount = rewardType === 'coupon'
    ? Math.round(Number(prize.coupon_discount_percent) || 0)
    : null
  const used = new Set(prizes.rows.map((item) => item.winning_number).filter(Boolean))
  let winning = number == null || number === '' ? '' : normalizeDrawNumber(number)
  if (winning && used.has(winning)) throw httpError('เลขนี้ใช้กับรางวัลอื่นแล้ว', 400)
  if (!winning) {
    const tickets = await client.query(
      `
        SELECT ticket_number
        FROM prize_plays
        WHERE game_id = $1 AND ticket_number IS NOT NULL AND lottery_result IS DISTINCT FROM 'won'
      `,
      [game.id]
    )
    const available = tickets.rows.map((row) => row.ticket_number).filter((item) => !used.has(item))
    winning = pickCustomerTicket(available, random)
    if (!winning) throw httpError('ยังไม่มีเลขจากลูกค้า', 400)
  }
  const alreadyWon = await client.query(
    `
      SELECT 1
      FROM prize_plays
      WHERE game_id = $1 AND ticket_number = $2 AND lottery_result = 'won'
      LIMIT 1
    `,
    [game.id, winning]
  )
  if (alreadyWon.rows[0]) throw httpError('เลขนี้ถูกรางวัลไปแล้ว', 400)
  await client.query(
    `UPDATE prize_items SET winning_number = $1 WHERE id = $2`,
    [winning, prize.id]
  )
  const winners = await client.query(
    `
      UPDATE prize_plays
      SET lottery_result = 'won', prize_item_id = $1, prize_name = $2, points_won = $3, reward_type = $4
      WHERE game_id = $5 AND ticket_number = $6 AND lottery_result IS DISTINCT FROM 'won'
      RETURNING id, user_id, points_won
    `,
    [prize.id, prize.name, pointsWon, rewardType, game.id, winning]
  )
  const stillOpen = prizes.rows.some((item) => item.id !== prize.id && !item.winning_number)
  if (!stillOpen) {
    await client.query(
      `
        UPDATE prize_games
        SET winning_number = $1, drawn_at = NOW(), winning_prize_id = $2
        WHERE id = $3
      `,
      [winning, prize.id, game.id]
    )
    await client.query(
      `
        UPDATE prize_plays
        SET lottery_result = 'lost'
        WHERE game_id = $1 AND ticket_number IS NOT NULL AND lottery_result IS NULL
      `,
      [game.id]
    )
  }
  const { addShopPoints } = require('./shopPoints')
  for (const row of winners.rows) {
    if (rewardType === 'coupon') {
      const coupon = await issuePrizeCoupon(client, {
        shopId,
        userId: row.user_id,
        prizeName: prize.name,
        discountPercent: couponDiscount,
        expiresAt: game.ends_at,
      })
      await client.query(
        `
          UPDATE prize_plays
          SET coupon_code = $2, coupon_discount_percent = $3, coupon_expires_at = $4
          WHERE id = $1
        `,
        [row.id, coupon.coupon_code, Number(coupon.discount_percent), coupon.expires_at]
      )
      continue
    }
    const won = Number(row.points_won) || 0
    if (won > 0) {
      await addShopPoints(client, shopId, row.user_id, won)
      await client.query(
        `INSERT INTO point_logs (user_id, shop_id, points) VALUES ($1, $2, $3)`,
        [row.user_id, shopId, won]
      )
    }
  }
  return {
    winning_number: winning,
    prize: {
      id: prize.id,
      name: prize.name,
      points_reward: pointsWon,
      reward_type: rewardType,
      coupon_discount_percent: couponDiscount,
    },
    winner_count: winners.rows.length,
    drawn: !stillOpen,
  }
}

async function playSlotSpin(client, { shopId, userId, game, prizes, bet, random = Math.random }) {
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
  if (current.kind !== 'slot') throw httpError('เกมนี้ไม่ใช่สล็อต', 400)
  const stake = Math.round(Number(bet))
  if (!SLOT_BETS.includes(stake)) throw httpError('เงินแทงต้องเป็น 10 50 หรือ 100 แต้ม', 400)
  const minPlay = Number(current.play_cost) || 1
  const { lockShopPoints, deductShopPoints, addShopPoints } = require('./shopPoints')
  const balance = await lockShopPoints(client, shopId, userId)
  if (balance < minPlay) throw httpError(`ต้องมีอย่างน้อย ${minPlay} แต้มจากการจองจึงจะเล่นได้`, 400)
  if (balance < stake) throw httpError('แต้มไม่พอสำหรับเล่น', 400)
  const spent = await deductShopPoints(client, shopId, userId, stake)
  if (spent == null) throw httpError('แต้มไม่พอสำหรับเล่น', 400)

  const reels = pickSlotReels(prizes, random)
  const outcome = evaluateSlotSpin(reels, stake, prizes)
  let pointsLeft = spent
  if (outcome.payout > 0) pointsLeft = await addShopPoints(client, shopId, userId, outcome.payout)

  await client.query(
    `
      INSERT INTO prize_plays (
        shop_id, game_id, user_id, prize_item_id, prize_name, points_spent, points_won
      )
      VALUES ($1, $2, $3, NULL, $4, $5, $6)
    `,
    [shopId, current.id, userId, outcome.prizeName, stake, outcome.payout]
  )
  await client.query(
    `INSERT INTO point_logs (user_id, shop_id, points) VALUES ($1, $2, $3)`,
    [userId, shopId, outcome.payout - stake]
  )

  return {
    reels,
    points_spent: stake,
    points_won: outcome.payout,
    points_balance: pointsLeft,
    prize: { name: outcome.prizeName, points_reward: outcome.payout },
    kind: outcome.kind,
  }
}

async function playPrizeDraw(client, { shopId, userId, game, prizes, random, bet }) {
  const locked = await client.query(
    `
      SELECT id, kind, status, ends_at, play_cost, drawn_at, ticket_source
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
  if (kind === 'slot') return playSlotSpin(client, { shopId, userId, game: current, prizes, bet, random })
  if (kind === 'lottery') {
    if (current.drawn_at) throw httpError('ออกรางวัลแล้ว', 400)
    if (current.ticket_source === 'booking') {
      throw httpError('รอบนี้ได้ลอตเตอรี่จากการจองที่ชำระเงินแล้วเท่านั้น ใช้แต้มซื้อไม่ได้', 400)
    }
    return issueLotteryTicket(client, { shopId, userId, game: current, random })
  }
  const limited = kind === 'egg'
  let awarded = null
  if (limited) {
    const stock = await client.query(
      `
        SELECT id, name, weight, points_reward, quantity, quantity_remaining, sort_order,
               reward_type, coupon_discount_percent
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
  const rewardType = prize?.reward_type === 'coupon' ? 'coupon' : 'points'
  const prizeName = prize?.name || 'ไม่ได้รางวัล'
  let won = 0
  let couponInfo = null
  let pointsLeft = spent
  if (prize && rewardType === 'coupon') {
    couponInfo = await issuePrizeCoupon(client, {
      shopId,
      userId,
      prizeName,
      discountPercent: prize.coupon_discount_percent,
      expiresAt: current.ends_at,
    })
  } else {
    won = Number(prize?.points_reward) || 0
    if (won > 0) pointsLeft = await addShopPoints(client, shopId, userId, won)
  }
  await client.query(
    `
      INSERT INTO prize_plays (
        shop_id, game_id, user_id, prize_item_id, prize_name, points_spent, points_won,
        reward_type, coupon_code, coupon_discount_percent, coupon_expires_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
    `,
    [
      shopId,
      game.id,
      userId,
      prize?.id || null,
      prizeName,
      cost,
      won,
      prize ? rewardType : 'points',
      couponInfo?.coupon_code || null,
      couponInfo ? Number(couponInfo.discount_percent) : null,
      couponInfo?.expires_at || null,
    ]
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
      SELECT id, name, weight, points_reward, quantity, quantity_remaining, sort_order,
             reward_type, coupon_discount_percent
      FROM prize_items
      WHERE game_id = $1
      ORDER BY sort_order ASC, name ASC
    `,
    [game.id]
  )
  return {
    prize: {
      id: prize?.id || null,
      name: prizeName,
      points_reward: won,
      reward_type: prize ? rewardType : 'points',
      coupon_discount_percent: couponInfo ? Number(couponInfo.discount_percent) : null,
      coupon_code: couponInfo?.coupon_code || null,
      coupon_expires_at: couponInfo?.expires_at || null,
    },
    points_spent: cost,
    points_won: won,
    reward_type: prize ? rewardType : 'points',
    coupon_code: couponInfo?.coupon_code || null,
    coupon_discount_percent: couponInfo ? Number(couponInfo.discount_percent) : null,
    coupon_expires_at: couponInfo?.expires_at || null,
    points_balance: pointsLeft,
    prizes: toCustomerPrizes(fresh.rows),
  }
}

module.exports = {
  normalizePrizeGameInput,
  toCustomerPrizes,
  pickWeightedPrize,
  pickLimitedPrize,
  normalizeDrawNumber,
  pickCustomerTicket,
  playPrizeDraw,
  playSlotSpin,
  pickSlotReels,
  evaluateSlotSpin,
  SLOT_BETS,
  drawLottery,
}
