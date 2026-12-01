const test = require('node:test')
const assert = require('node:assert/strict')
const { normalizePrizeGameInput, toCustomerPrizes, pickWeightedPrize, pickLimitedPrize, pickCustomerTicket, normalizeDrawNumber, playPrizeDraw } = require('../src/utils/prizeDraw')

const future = new Date(Date.now() + 60 * 60 * 1000).toISOString()

test('game input accepts one kind, a future end, and weighted prizes', () => {
  const input = normalizePrizeGameInput({
    kind: 'wheel',
    play_cost: 10,
    ends_at: future,
    prizes: [
      { name: 'แต้มคืน', weight: 25, points_reward: 20 },
      { name: 'ไม่ได้รับ', weight: 75, points_reward: 0 },
    ],
  })
  assert.equal(input.kind, 'wheel')
  assert.equal(input.playCost, 10)
  assert.equal(input.prizes.length, 2)
})

test('game input rejects a missing end or a single wheel prize', () => {
  assert.throws(() => normalizePrizeGameInput({
    kind: 'egg',
    play_cost: 5,
    ends_at: '',
    prizes: [{ name: 'A', weight: 1, quantity: 1 }, { name: 'B', weight: 1, quantity: 1 }],
  }))
  assert.throws(() => normalizePrizeGameInput({
    kind: 'wheel',
    play_cost: 5,
    ends_at: future,
    prizes: [{ name: 'A', weight: 100 }],
  }))
})

test('egg chances are absolute percents with a limited quantity', () => {
  const input = normalizePrizeGameInput({
    kind: 'egg',
    play_cost: 10,
    ends_at: future,
    prizes: [{ name: 'รางวัลที่ 1', weight: 1, quantity: 3, points_reward: 100 }],
  })
  assert.equal(input.prizes[0].weight, 1)
  assert.equal(input.prizes[0].quantity, 3)
  assert.equal(input.prizes[0].points_reward, 100)
  assert.throws(() => normalizePrizeGameInput({
    kind: 'egg',
    play_cost: 10,
    ends_at: future,
    prizes: [
      { name: 'A', weight: 60, quantity: 1, points_reward: 0 },
      { name: 'B', weight: 50, quantity: 1, points_reward: 0 },
    ],
  }), /100%/)
})

test('slot games keep the six symbols and accept custom multipliers', () => {
  const input = normalizePrizeGameInput({
    kind: 'slot',
    play_cost: 10,
    ends_at: future,
    prizes: [
      { weight: 20, points_reward: 80 },
      { weight: 20, points_reward: 20 },
      { weight: 20, points_reward: 12 },
      { weight: 15, points_reward: 8 },
      { weight: 15, points_reward: 4 },
      { weight: 10, points_reward: 2 },
    ],
  })
  assert.equal(input.kind, 'slot')
  assert.equal(input.prizes.length, 6)
  assert.equal(input.prizes[0].name.includes('7'), true)
  assert.deepEqual(input.prizes.map((item) => item.points_reward), [80, 20, 12, 8, 4, 2])
  assert.throws(() => normalizePrizeGameInput({
    kind: 'slot',
    play_cost: 10,
    ends_at: future,
    prizes: [{ weight: 100, points_reward: 0 }],
  }), /ตัวคูณ/)
  assert.throws(() => normalizePrizeGameInput({
    kind: 'slot',
    play_cost: 10,
    ends_at: future,
    prizes: Array.from({ length: 6 }, () => ({ weight: 10, points_reward: 2 })),
  }), /100%/)
})

test('lottery accepts several prizes with their own points', () => {
  const input = normalizePrizeGameInput({
    kind: 'lottery',
    play_cost: 10,
    ends_at: future,
    prizes: [
      { name: 'รางวัลที่ 1', points_reward: 100 },
      { name: 'รางวัลที่ 2', points_reward: 50 },
      { name: 'รางวัลที่ 3', points_reward: 10 },
    ],
  })
  assert.deepEqual(input.prizes.map((item) => item.points_reward), [100, 50, 10])
  assert.equal(input.prizes[0].weight, 1)
  assert.throws(() => normalizePrizeGameInput({
    kind: 'lottery',
    play_cost: 10,
    ends_at: future,
    prizes: [{ name: 'รางวัลที่ 1', points_reward: 0 }],
  }), /แต้มรางวัล/)
  assert.equal(normalizeDrawNumber('012345'), '012345')
  assert.throws(() => normalizeDrawNumber('12345'), /6/)
  assert.equal(pickCustomerTicket(['111111', '222222'], () => 0), '111111')
  assert.equal(pickCustomerTicket(['111111', '222222'], () => 0.9), '222222')
  assert.equal(pickCustomerTicket([]), null)
})

test('game input rejects chances that do not total 100 percent', () => {
  assert.throws(() => normalizePrizeGameInput({
    kind: 'wheel',
    play_cost: 10,
    ends_at: future,
    prizes: [
      { name: 'A', weight: 40, points_reward: 0 },
      { name: 'B', weight: 40, points_reward: 0 },
    ],
  }), /100%/)
})

test('customer prizes keep weights for the wheel but hide winning numbers', () => {
  const [row] = toCustomerPrizes([{
    id: 'p1',
    name: 'รางวัลที่ 1',
    weight: 40,
    points_reward: 10,
    quantity: 3,
    quantity_remaining: 2,
    sort_order: 0,
    winning_number: '123456',
  }])
  assert.equal(row.name, 'รางวัลที่ 1')
  assert.equal(row.weight, 40)
  assert.equal(row.winning_number, null)
})

test('limited draw keeps the percent until that prize stock is gone', () => {
  const prizes = [
    { id: 'a', name: 'รางวัลที่ 1', weight: 1, quantity_remaining: 3, points_reward: 100 },
    { id: 'b', name: 'รางวัลที่ 2', weight: 5, quantity_remaining: 2, points_reward: 10 },
  ]
  assert.equal(pickLimitedPrize(prizes, () => 0.005).prize.id, 'a')
  assert.equal(pickLimitedPrize(prizes, () => 0.02).prize.id, 'b')
  assert.equal(pickLimitedPrize(prizes, () => 0.9).prize, null)
  const gone = [{ ...prizes[0], quantity_remaining: 0 }, prizes[1]]
  assert.equal(pickLimitedPrize(gone, () => 0.005).prize, null)
  assert.equal(pickLimitedPrize(gone, () => 0.02).prize.id, 'b')
  assert.equal(pickLimitedPrize([
    { ...prizes[0], quantity_remaining: 0 },
    { ...prizes[1], quantity_remaining: 0 },
  ], () => 0).soldOut, true)
})

test('weighted pick follows the roll', () => {
  const prizes = [
    { id: 'a', name: 'A', weight: 1 },
    { id: 'b', name: 'B', weight: 1 },
  ]
  assert.equal(pickWeightedPrize(prizes, () => 0).id, 'a')
  assert.equal(pickWeightedPrize(prizes, () => 0.6).id, 'b')
})

test('playing spends shop points and can award points back', async () => {
  let balance = 30
  const inserts = []
  const client = {
    async query(sql, params) {
      inserts.push({ sql, params })
      if (sql.includes('FROM prize_games')) {
        return { rows: [{ id: 'g1', status: 'active', ends_at: future, play_cost: 10 }] }
      }
      if (sql.includes('FOR UPDATE')) return { rows: [{ total_points: balance }] }
      if (sql.includes('total_points -')) {
        balance -= params[2]
        return { rows: [{ total_points: balance }] }
      }
      if (sql.includes('INSERT INTO shop_user_points')) {
        balance += params[2]
        return { rows: [{ total_points: balance }] }
      }
      return { rows: [] }
    },
  }
  const result = await playPrizeDraw(client, {
    shopId: 'shop',
    userId: 'user',
    game: { id: 'g1', status: 'active', ends_at: future, play_cost: 10 },
    prizes: [{ id: 'p1', name: 'ได้แต้ม', weight: 1, points_reward: 4 }],
    random: () => 0,
  })
  assert.equal(result.points_spent, 10)
  assert.equal(result.points_won, 4)
  assert.equal(result.points_balance, 24)
  assert.ok(inserts.some((call) => call.sql.includes('INSERT INTO prize_plays')))
})

test('slot games spend shop points and return reels', async () => {
  const { pickSlotReels, evaluateSlotSpin } = require('../src/utils/prizeDraw')
  const prizes = [
    { name: '7 เซเว่น', weight: 100, points_reward: 50 },
  ]
  const reels = pickSlotReels(prizes, () => 0)
  assert.equal(reels.length, 3)
  const outcome = evaluateSlotSpin(['7', '7', '7'], 10, prizes)
  assert.equal(outcome.payout, 500)
})

test('playing stops when the shop balance is too low', async () => {
  const client = {
    async query(sql) {
      if (sql.includes('FROM prize_games')) {
        return { rows: [{ id: 'g1', status: 'active', ends_at: future, play_cost: 10 }] }
      }
      if (sql.includes('FOR UPDATE')) return { rows: [{ total_points: 3 }] }
      return { rows: [] }
    },
  }
  await assert.rejects(() => playPrizeDraw(client, {
    shopId: 'shop',
    userId: 'user',
    game: { id: 'g1', status: 'active', ends_at: future, play_cost: 10 },
    prizes: [{ id: 'p1', name: 'A', weight: 1, points_reward: 0 }],
  }), /แต้มไม่พอ/)
})
