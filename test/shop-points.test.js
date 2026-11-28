const test = require('node:test')
const assert = require('node:assert/strict')
const { claimLegacyRewards } = require('../src/utils/shopPoints')

function createClient({ userPoints = 0, couponIds = [] } = {}) {
  const state = {
    userPoints,
    coupons: couponIds.map((id) => ({ id, shopId: null })),
    shopPoints: 0,
    lockedUser: false,
  }

  return {
    state,
    async query(sql, params) {
      if (sql.includes('FROM users') && sql.includes('FOR UPDATE')) {
        state.lockedUser = true
        return { rows: [{ id: params[0], total_points: state.userPoints }] }
      }
      if (sql.includes('FROM coupons') && sql.includes('shop_id IS NULL')) {
        return { rows: state.coupons.filter((row) => row.shopId == null).map((row) => ({ id: row.id })) }
      }
      if (sql.includes('INSERT INTO shop_user_points')) {
        state.shopPoints += Number(params[2]) || 0
        return { rows: [{ total_points: state.shopPoints }] }
      }
      if (sql.includes('UPDATE users SET total_points = 0')) {
        state.userPoints = 0
        return { rows: [] }
      }
      if (sql.includes('UPDATE coupons SET shop_id')) {
        for (const row of state.coupons) {
          if (row.shopId == null) row.shopId = params[0]
        }
        return { rows: [] }
      }
      throw new Error(`unexpected query: ${sql}`)
    },
  }
}

test('first shop visit moves leftover points and coupons', async () => {
  const client = createClient({ userPoints: 80, couponIds: ['c1', 'c2'] })
  const result = await claimLegacyRewards(client, 'user-1', 'shop-a')
  assert.deepEqual(result, { claimedPoints: 80, claimedCoupons: 2 })
  assert.equal(client.state.userPoints, 0)
  assert.equal(client.state.shopPoints, 80)
  assert.deepEqual(client.state.coupons.map((row) => row.shopId), ['shop-a', 'shop-a'])
})

test('a later visit does not move points again', async () => {
  const client = createClient({ userPoints: 0, couponIds: [] })
  const result = await claimLegacyRewards(client, 'user-1', 'shop-b')
  assert.deepEqual(result, { claimedPoints: 0, claimedCoupons: 0 })
  assert.equal(client.state.shopPoints, 0)
})
