const test = require('node:test')
const assert = require('node:assert/strict')
const {
  normalizePackageInput,
  remainingServiceDue,
  planCreditDeduction,
  payBookingWithMembership,
  deductMembershipCreditsOnComplete,
  completeBookingTotal,
  refundMembershipHold,
  groupCustomerMemberships,
  planMembershipFold,
} = require('../src/utils/membership')

test('package input accepts visits and credits', () => {
  assert.deepEqual(normalizePackageInput({
    name: ' ฟรี 10 ครั้ง ',
    kind: 'visits',
    price: 1500,
    quantity: 10,
  }), {
    name: 'ฟรี 10 ครั้ง',
    kind: 'visits',
    price: 1500,
    quantity: 10,
    valid_days: null,
    is_active: true,
  })
  assert.equal(normalizePackageInput({ name: 'เครดิต', kind: 'credits', price: 0, quantity: 1000 }).kind, 'credits')
  assert.equal(normalizePackageInput({
    name: '10 ครั้ง',
    kind: 'visits',
    price: 1500,
    quantity: 10,
    valid_days: 30,
  }).valid_days, 30)
  assert.throws(() => normalizePackageInput({
    name: '10 ครั้ง',
    kind: 'visits',
    price: 1500,
    quantity: 10,
    valid_days: 0,
  }))
})

test('package input rejects a bad kind or quantity', () => {
  assert.throws(() => normalizePackageInput({ name: 'A', kind: 'cash', price: 1, quantity: 1 }))
  assert.throws(() => normalizePackageInput({ name: 'A', kind: 'visits', price: 1, quantity: 0 }))
})

test('remaining service due subtracts the credit deposit', () => {
  assert.equal(remainingServiceDue(800, 300), 500)
  assert.equal(remainingServiceDue(200, 300), 0)
  assert.equal(remainingServiceDue(450, 0), 450)
})

test('credit deduction uses the linked wallet first then the next one', () => {
  const plan = planCreditDeduction([
    { id: 'linked', credits_remaining: 100 },
    { id: 'other', credits_remaining: 80 },
  ], 150)
  assert.deepEqual(plan.steps, [
    { id: 'linked', take: 100 },
    { id: 'other', take: 50 },
  ])
  assert.equal(plan.deducted, 150)
  assert.equal(plan.shortfall, 0)
})

test('credit deduction reports a shortfall', () => {
  const plan = planCreditDeduction([{ id: 'only', credits_remaining: 40 }], 90)
  assert.equal(plan.deducted, 40)
  assert.equal(plan.shortfall, 50)
})

test('customer memberships of the same package stack into one card', () => {
  const grouped = groupCustomerMemberships([
    {
      id: 'a',
      package_id: 'p1',
      package_name: 'โปร999',
      kind: 'credits',
      status: 'active',
      credits_remaining: 200,
      visits_remaining: 0,
      expires_at: '2027-11-26T00:00:00.000Z',
    },
    {
      id: 'b',
      package_id: 'p1',
      package_name: 'โปร999',
      kind: 'credits',
      status: 'active',
      credits_remaining: 700,
      visits_remaining: 0,
      expires_at: null,
    },
    {
      id: 'c',
      package_id: 'p1',
      package_name: 'โปร999',
      kind: 'credits',
      status: 'pending',
      credits_remaining: 0,
      visits_remaining: 0,
    },
  ])
  assert.equal(grouped.length, 2)
  assert.equal(grouped[0].id, 'c')
  assert.equal(grouped[0].status, 'pending')
  assert.equal(grouped[1].credits_remaining, 900)
  assert.equal(grouped[1].id, 'a')
  assert.equal(grouped[1].expires_at, '2027-11-26T00:00:00.000Z')
})

test('expired wallets are not stacked into the visible card', () => {
  const grouped = groupCustomerMemberships([
    {
      id: 'live',
      package_id: 'p1',
      package_name: 'โปร999',
      kind: 'credits',
      status: 'active',
      credits_remaining: 700,
      visits_remaining: 0,
      expires_at: null,
    },
    {
      id: 'old',
      package_id: 'p1',
      package_name: 'โปร999',
      kind: 'credits',
      status: 'active',
      credits_remaining: 200,
      visits_remaining: 0,
      expires_at: '2020-01-01T00:00:00.000Z',
    },
  ])
  assert.deepEqual(grouped.map((row) => [row.id, row.credits_remaining]), [['live', 700]])
})

test('empty leftover wallets are hidden after a stack', () => {
  const grouped = groupCustomerMemberships([
    {
      id: 'kept',
      package_id: 'p1',
      package_name: 'โปร999',
      kind: 'credits',
      status: 'active',
      credits_remaining: 900,
      visits_remaining: 0,
    },
    {
      id: 'folded',
      package_id: 'p1',
      package_name: 'โปร999',
      kind: 'credits',
      status: 'active',
      credits_remaining: 0,
      visits_remaining: 0,
    },
  ])
  assert.deepEqual(grouped.map((row) => row.id), ['kept'])
})

test('folding a repurchase adds remaining onto the older wallet', () => {
  const plan = planMembershipFold(
    {
      id: 'new',
      package_id: 'p1',
      status: 'active',
      kind: 'credits',
      credits_remaining: 1200,
      visits_remaining: 0,
      expires_at: '2028-01-01T00:00:00.000Z',
    },
    [{
      id: 'old',
      package_id: 'p1',
      status: 'active',
      kind: 'credits',
      credits_remaining: 200,
      visits_remaining: 0,
      expires_at: '2027-11-26T00:00:00.000Z',
    }],
  )
  assert.equal(plan.keeperId, 'old')
  assert.equal(plan.donorId, 'new')
  assert.equal(plan.credits_remaining, 1400)
  assert.equal(plan.expires_at, '2028-01-01T00:00:00.000Z')
})

test('folding keeps no expiry when either wallet has none', () => {
  const plan = planMembershipFold(
    {
      id: 'new',
      package_id: 'p1',
      status: 'active',
      kind: 'credits',
      credits_remaining: 700,
      visits_remaining: 0,
      expires_at: null,
    },
    [{
      id: 'old',
      package_id: 'p1',
      status: 'active',
      kind: 'credits',
      credits_remaining: 200,
      visits_remaining: 0,
      expires_at: '2027-11-26T00:00:00.000Z',
    }],
  )
  assert.equal(plan.expires_at, null)
  assert.equal(plan.credits_remaining, 900)
})

test('visit membership marks the booking paid and spends one visit', async () => {
  const calls = []
  const client = {
    async query(sql, params) {
      calls.push({ sql, params })
      if (sql.includes('FROM bookings')) {
        return { rows: [{ id: 'b1', status: 'awaiting_payment', user_id: 'u1' }] }
      }
      if (sql.includes('FROM user_memberships')) {
        return {
          rows: [{
            id: 'm1',
            kind: 'visits',
            status: 'active',
            package_name: '10 ครั้ง',
            visits_remaining: 4,
            credits_remaining: 0,
          }],
        }
      }
      return { rows: [] }
    },
  }
  const result = await payBookingWithMembership(client, {
    shopId: 'shop',
    userId: 'u1',
    bookingId: 'b1',
    membershipId: 'm1',
    paymentAmount: 300,
  })
  assert.equal(result.paid_via, 'membership_visits')
  assert.ok(calls.some((call) => call.sql.includes('visits_remaining = visits_remaining - 1')))
  assert.ok(calls.some((call) => call.sql.includes("paid_via = 'membership_visits'")))
})

test('credit membership rejects a deposit the balance cannot cover', async () => {
  const client = {
    async query(sql) {
      if (sql.includes('FROM bookings')) {
        return { rows: [{ id: 'b1', status: 'awaiting_payment', user_id: 'u1' }] }
      }
      if (sql.includes('FROM user_memberships')) {
        return {
          rows: [{
            id: 'm1',
            kind: 'credits',
            status: 'active',
            package_name: 'เครดิต',
            visits_remaining: 0,
            credits_remaining: 100,
          }],
        }
      }
      return { rows: [] }
    },
  }
  await assert.rejects(
    () => payBookingWithMembership(client, {
      shopId: 'shop',
      userId: 'u1',
      bookingId: 'b1',
      membershipId: 'm1',
      paymentAmount: 300,
    }),
    /เครดิตไม่พอ/
  )
})

test('completing a credit booking deducts only the unpaid remainder', async () => {
  const updates = []
  const client = {
    async query(sql, params) {
      if (sql.includes('FROM user_memberships')) {
        return { rows: [{ id: 'm1', credits_remaining: 700 }] }
      }
      updates.push(params)
      return { rows: [] }
    },
  }
  const result = await deductMembershipCreditsOnComplete(client, {
    shopId: 'shop',
    userId: 'u1',
    membershipId: 'm1',
    depositCredits: 300,
    total: 800,
  })
  assert.deepEqual(result, { due: 500, deducted: 500, shortfall: 0 })
  assert.deepEqual(updates[0], ['m1', 500])
})

function bookingClient({ booking, membership }) {
  const updates = []
  return {
    updates,
    async query(sql, params) {
      if (sql.includes('FROM bookings')) return { rows: booking ? [booking] : [] }
      if (sql.includes('FROM user_memberships')) return { rows: membership ? [membership] : [] }
      updates.push({ sql, params })
      return { rows: [] }
    },
  }
}

test('a membership from another customer cannot pay this booking', async () => {
  const client = bookingClient({
    booking: { id: 'b1', status: 'awaiting_payment', user_id: 'owner' },
    membership: null,
  })
  await assert.rejects(
    () => payBookingWithMembership(client, {
      shopId: 'shop',
      userId: 'other',
      bookingId: 'b1',
      membershipId: 'm1',
      paymentAmount: 300,
    }),
    /ไม่พบคิว/
  )
  assert.equal(client.updates.length, 0)
})

test('a paid booking cannot spend a membership again', async () => {
  const client = bookingClient({
    booking: { id: 'b1', status: 'pending', user_id: 'u1' },
    membership: null,
  })
  await assert.rejects(
    () => payBookingWithMembership(client, {
      shopId: 'shop',
      userId: 'u1',
      bookingId: 'b1',
      membershipId: 'm1',
      paymentAmount: 300,
    }),
    /รอชำระเงิน/
  )
})

test('an empty visit package is rejected before it is spent', async () => {
  const client = bookingClient({
    booking: { id: 'b1', status: 'awaiting_payment', user_id: 'u1' },
    membership: {
      id: 'm1',
      kind: 'visits',
      status: 'active',
      package_name: '10 ครั้ง',
      visits_remaining: 0,
      credits_remaining: 0,
    },
  })
  await assert.rejects(
    () => payBookingWithMembership(client, {
      shopId: 'shop',
      userId: 'u1',
      bookingId: 'b1',
      membershipId: 'm1',
      paymentAmount: 300,
    }),
    /หมดแล้ว/
  )
  assert.equal(client.updates.length, 0)
})

test('credit payment spends across stacked wallets', async () => {
  const updates = []
  const client = {
    async query(sql, params) {
      if (sql.includes('FROM bookings')) {
        return { rows: [{ id: 'b1', status: 'awaiting_payment', user_id: 'u1' }] }
      }
      if (sql.includes('credits_remaining > 0')) {
        return {
          rows: [
            { id: 'm-new', credits_remaining: 200 },
            { id: 'm-old', credits_remaining: 700 },
          ],
        }
      }
      if (sql.includes('FROM user_memberships')) {
        return {
          rows: [{
            id: 'm-new',
            kind: 'credits',
            status: 'active',
            package_name: 'โปร999',
            visits_remaining: 0,
            credits_remaining: 200,
          }],
        }
      }
      updates.push({ sql, params })
      return { rows: [] }
    },
  }
  const result = await payBookingWithMembership(client, {
    shopId: 'shop',
    userId: 'u1',
    bookingId: 'b1',
    membershipId: 'm-new',
    paymentAmount: 300,
  })
  assert.equal(result.amount, 300)
  const creditUpdates = updates.filter((call) => call.sql.includes('credits_remaining = credits_remaining -'))
  assert.deepEqual(creditUpdates.map((call) => call.params), [
    ['m-new', 200],
    ['m-old', 100],
  ])
})

test('credit payment spends the deposit and marks the booking paid', async () => {
  const client = bookingClient({
    booking: { id: 'b1', status: 'awaiting_payment', user_id: 'u1' },
    membership: {
      id: 'm1',
      kind: 'credits',
      status: 'active',
      package_name: 'เครดิต',
      visits_remaining: 0,
      credits_remaining: 1000,
    },
  })
  const result = await payBookingWithMembership(client, {
    shopId: 'shop-a',
    userId: 'u1',
    bookingId: 'b1',
    membershipId: 'm1',
    paymentAmount: 300,
  })
  assert.equal(result.amount, 300)
  assert.ok(client.updates.some((call) => call.params[1] === 300 && call.sql.includes('credits_remaining')))
  assert.ok(client.updates.some((call) => call.sql.includes("paid_via = 'membership_credits'")))
  assert.deepEqual(client.updates[0].params, ['m1', 300])
})

test('completing a bill already covered by the credit deposit deducts nothing', async () => {
  let queried = false
  const client = {
    async query() {
      queried = true
      return { rows: [] }
    },
  }
  const result = await deductMembershipCreditsOnComplete(client, {
    shopId: 'shop',
    userId: 'u1',
    membershipId: null,
    depositCredits: 800,
    total: 800,
  })
  assert.deepEqual(result, { due: 0, deducted: 0, shortfall: 0 })
  assert.equal(queried, false)
})

test('cancelling a visit booking gives the visit back', async () => {
  const updates = []
  const client = {
    async query(sql, params) {
      updates.push({ sql, params })
      return { rows: [] }
    },
  }
  await refundMembershipHold(client, {
    id: 'b1',
    shop_id: 'shop-a',
    paid_via: 'membership_visits',
    membership_id: 'm1',
    membership_deposit_credits: 0,
  })
  assert.ok(updates.some((call) => call.sql.includes('visits_remaining = visits_remaining + 1')))
  assert.ok(updates.some((call) => call.sql.includes('paid_via = NULL') && call.params[1] === 'shop-a'))
})

test('visit membership complete stores 0 and ignores a typed total', () => {
  assert.equal(completeBookingTotal({ paid_via: 'membership_visits' }, 900), 0)
  assert.equal(completeBookingTotal({ paid_via: 'membership_visits' }), 0)
})

test('other bookings still require a valid complete total', () => {
  assert.equal(completeBookingTotal({ paid_via: 'membership_credits' }, 200), 200)
  assert.throws(
    () => completeBookingTotal({ paid_via: 'membership_credits' }),
    (err) => err.status === 400 && /ยอดเงิน/.test(err.message)
  )
})
