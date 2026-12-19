const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')

let featureOn = true
const flagsPath = require.resolve(path.join(__dirname, '..', 'src', 'utils', 'shopFeatureFlags.js'))
require.cache[flagsPath] = {
  id: flagsPath,
  filename: flagsPath,
  loaded: true,
  exports: { isShopFeatureOn: async () => featureOn },
}

const { syncBookingLotteryTicket } = require('../src/utils/prizeLotteryBookingTickets')
const { normalizePrizeGameInput, playPrizeDraw } = require('../src/utils/prizeDraw')

const SHOP = 'shop-1'
let bookings
let games
let plays
let winningNumbers

function fakeDb() {
  return {
    async query(sql, params = []) {
      if (/FROM bookings WHERE id/.test(sql)) {
        const row = bookings.get(params[0])
        return { rows: row ? [row] : [] }
      }
      if (/FROM prize_games/.test(sql)) {
        const game = games.find((g) => g.shop_id === params[0]
          && g.status === 'active' && g.kind === 'lottery' && g.ticket_source === 'booking' && !g.drawn_at)
        return { rows: game ? [{ id: game.id }] : [] }
      }
      if (/^\s*SELECT ticket_number FROM prize_plays WHERE game_id = \$1 AND booking_id = \$2/.test(sql)) {
        const found = plays.find((p) => p.game_id === params[0] && p.booking_id === params[1])
        return { rows: found ? [found] : [] }
      }
      if (/INSERT INTO prize_plays/.test(sql)) {
        const [shopId, gameId, userId, number, bookingId] = params
        if (winningNumbers.has(number)) return { rows: [] }
        const clash = plays.some((p) => p.game_id === gameId
          && (p.ticket_number === number || p.booking_id === bookingId))
        if (clash) return { rows: [] }
        const row = { shop_id: shopId, game_id: gameId, user_id: userId, ticket_number: number, booking_id: bookingId, lottery_result: null }
        plays.push(row)
        return { rows: [row] }
      }
      if (/DELETE FROM prize_plays/.test(sql)) {
        const before = plays.length
        plays = plays.filter((p) => !(p.booking_id === params[0] && p.lottery_result == null))
        return { rowCount: before - plays.length, rows: [] }
      }
      throw new Error(`unexpected query: ${sql}`)
    },
  }
}

beforeEach(() => {
  featureOn = true
  bookings = new Map([
    ['b1', { id: 'b1', user_id: 'u1', status: 'pending' }],
    ['b2', { id: 'b2', user_id: 'u2', status: 'awaiting_payment' }],
  ])
  games = [{ id: 'g1', shop_id: SHOP, status: 'active', kind: 'lottery', ticket_source: 'booking', drawn_at: null }]
  plays = []
  winningNumbers = new Set()
})

test('paid booking gets exactly one ticket', async () => {
  const db = fakeDb()
  const first = await syncBookingLotteryTicket(db, SHOP, 'b1')
  assert.equal(first.action, 'issued')
  assert.match(first.ticket_number, /^\d{6}$/)
  const again = await syncBookingLotteryTicket(db, SHOP, 'b1')
  assert.equal(again.action, 'none')
  assert.equal(plays.length, 1)
  assert.equal(plays[0].user_id, 'u1')
})

test('unpaid booking gets no ticket', async () => {
  const result = await syncBookingLotteryTicket(fakeDb(), SHOP, 'b2')
  assert.equal(result.action, 'none')
  assert.equal(plays.length, 0)
})

test('points mode game does not issue booking tickets', async () => {
  games[0].ticket_source = 'points'
  const result = await syncBookingLotteryTicket(fakeDb(), SHOP, 'b1')
  assert.equal(result.action, 'none')
  assert.equal(plays.length, 0)
})

test('prize draw feature off issues nothing', async () => {
  featureOn = false
  await syncBookingLotteryTicket(fakeDb(), SHOP, 'b1')
  assert.equal(plays.length, 0)
})

test('reverting payment revokes an undrawn ticket but keeps a winner', async () => {
  const db = fakeDb()
  await syncBookingLotteryTicket(db, SHOP, 'b1')
  bookings.get('b1').status = 'awaiting_payment'
  const revoked = await syncBookingLotteryTicket(db, SHOP, 'b1')
  assert.equal(revoked.action, 'revoked')
  assert.equal(plays.length, 0)

  bookings.get('b1').status = 'pending'
  await syncBookingLotteryTicket(db, SHOP, 'b1')
  plays[0].lottery_result = 'won'
  bookings.get('b1').status = 'cancelled'
  await syncBookingLotteryTicket(db, SHOP, 'b1')
  assert.equal(plays.length, 1)
})

test('done booking keeps its ticket', async () => {
  const db = fakeDb()
  await syncBookingLotteryTicket(db, SHOP, 'b1')
  bookings.get('b1').status = 'done'
  const result = await syncBookingLotteryTicket(db, SHOP, 'b1')
  assert.equal(result.action, 'none')
  assert.equal(plays.length, 1)
})

test('ticket number avoids already used numbers', async () => {
  plays.push({ game_id: 'g1', ticket_number: '500000', booking_id: 'other', lottery_result: null })
  const rolls = [0.5, 0.5, 0.123456]
  const result = await syncBookingLotteryTicket(fakeDb(), SHOP, 'b1', { random: () => rolls.shift() })
  assert.equal(result.ticket_number, '123456')
})

test('lottery input accepts booking mode without play cost', () => {
  const input = normalizePrizeGameInput({
    kind: 'lottery',
    ticket_source: 'booking',
    play_cost: '',
    ends_at: new Date(Date.now() + 3600e3).toISOString(),
    prizes: [{ name: 'รางวัลที่ 1', points_reward: 100 }],
  })
  assert.equal(input.ticketSource, 'booking')
  assert.equal(input.playCost, 1)
})

test('lottery input defaults to points mode', () => {
  const input = normalizePrizeGameInput({
    kind: 'lottery',
    play_cost: 20,
    ends_at: new Date(Date.now() + 3600e3).toISOString(),
    prizes: [{ name: 'รางวัลที่ 1', points_reward: 100 }],
  })
  assert.equal(input.ticketSource, 'points')
})

test('buying a ticket with points is blocked in booking mode', async () => {
  const client = {
    async query(sql) {
      if (/FROM prize_games/.test(sql)) {
        return {
          rows: [{
            id: 'g1', kind: 'lottery', status: 'active', play_cost: 10, drawn_at: null,
            ends_at: new Date(Date.now() + 3600e3), ticket_source: 'booking',
          }],
        }
      }
      throw new Error('should not reach points deduction')
    },
  }
  await assert.rejects(
    playPrizeDraw(client, { shopId: SHOP, userId: 'u1', game: { id: 'g1' }, prizes: [] }),
    /ได้ลอตเตอรี่จากการจองที่ชำระเงินแล้วเท่านั้น/
  )
})
