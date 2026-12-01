function httpError(message, status) {
  const err = new Error(message)
  err.status = status
  return err
}

function normalizePackageInput(body = {}) {
  const name = String(body.name || '').trim()
  const kind = body.kind === 'visits' || body.kind === 'credits' ? body.kind : ''
  const price = Math.round(Number(body.price))
  const quantity = Math.round(Number(body.quantity))
  if (!name || name.length > 80) throw httpError('กรุณาระบุชื่อแพ็กเกจ', 400)
  if (!kind) throw httpError('ประเภทแพ็กเกจต้องเป็นจำนวนครั้งหรือเครดิต', 400)
  if (!Number.isInteger(price) || price < 0) throw httpError('ราคาต้องเป็นจำนวนเต็มที่ไม่ติดลบ', 400)
  if (!Number.isInteger(quantity) || quantity < 1) throw httpError('จำนวนต้องเป็นจำนวนเต็มตั้งแต่ 1', 400)
  const rawDays = body.valid_days
  let validDays = null
  if (rawDays != null && rawDays !== '') {
    validDays = Math.round(Number(rawDays))
    if (!Number.isInteger(validDays) || validDays < 1 || validDays > 3650) {
      throw httpError('อายุเมมเบอร์ต้องเป็นจำนวนวันตั้งแต่ 1', 400)
    }
  }
  return {
    name,
    kind,
    price,
    quantity,
    valid_days: validDays,
    is_active: body.is_active !== false,
  }
}

function remainingServiceDue(total, depositCredits) {
  const bill = Math.round(Number(total))
  const paid = Math.max(0, Math.round(Number(depositCredits) || 0))
  if (!Number.isFinite(bill) || bill < 0) return 0
  return Math.max(0, bill - paid)
}

function laterExpiresAt(a, b) {
  if (!a || !b) return null
  const ta = new Date(a).getTime()
  const tb = new Date(b).getTime()
  if (Number.isNaN(ta)) return b
  if (Number.isNaN(tb)) return a
  return ta >= tb ? a : b
}

function soonestExpiresAt(dates) {
  let soonest = null
  let soonestTime = Infinity
  for (const value of dates || []) {
    if (!value) continue
    const time = new Date(value).getTime()
    if (Number.isNaN(time) || time >= soonestTime) continue
    soonest = value
    soonestTime = time
  }
  return soonest
}

function membershipRemaining(row) {
  if (!row) return 0
  return row.kind === 'credits'
    ? Math.max(0, Math.round(Number(row.credits_remaining) || 0))
    : Math.max(0, Math.round(Number(row.visits_remaining) || 0))
}

function membershipExpired(row) {
  if (!row?.expires_at) return false
  const time = new Date(row.expires_at).getTime()
  return !Number.isNaN(time) && time <= Date.now()
}

function membershipStackKey(row) {
  if (row?.package_id) return `pkg:${row.package_id}`
  return `name:${row?.package_name || ''}|${row?.kind || ''}`
}

function groupCustomerMemberships(rows) {
  const pending = []
  const groups = new Map()
  for (const row of rows || []) {
    if (row.status === 'pending') {
      pending.push(row)
      continue
    }
    if (row.status !== 'active' || membershipExpired(row) || membershipRemaining(row) <= 0) continue
    const key = membershipStackKey(row)
    const cur = groups.get(key)
    if (!cur) {
      groups.set(key, { ...row })
      continue
    }
    cur.visits_remaining = Math.round(Number(cur.visits_remaining) || 0)
      + Math.round(Number(row.visits_remaining) || 0)
    cur.credits_remaining = Math.round(Number(cur.credits_remaining) || 0)
      + Math.round(Number(row.credits_remaining) || 0)
    cur.expires_at = soonestExpiresAt([cur.expires_at, row.expires_at])
  }
  return [...pending, ...groups.values()]
}

function planMembershipFold(current, others) {
  if (!current?.id || current.status !== 'active' || !current.package_id) return null
  const keeper = (others || []).find((row) => (
    row.id !== current.id
    && row.status === 'active'
    && row.package_id === current.package_id
    && !membershipExpired(row)
    && membershipRemaining(row) > 0
  ))
  if (!keeper) return null
  return {
    keeperId: keeper.id,
    donorId: current.id,
    visits_remaining: Math.round(Number(keeper.visits_remaining) || 0)
      + Math.round(Number(current.visits_remaining) || 0),
    credits_remaining: Math.round(Number(keeper.credits_remaining) || 0)
      + Math.round(Number(current.credits_remaining) || 0),
    expires_at: laterExpiresAt(keeper.expires_at, current.expires_at),
  }
}

async function foldActiveMembershipIntoExisting(client, membershipId) {
  const found = await client.query(
    `
      SELECT id, shop_id, user_id, package_id, kind, status,
             visits_remaining, credits_remaining, expires_at, package_name, quantity
      FROM user_memberships
      WHERE id = $1
      FOR UPDATE
    `,
    [membershipId]
  )
  const current = found.rows[0]
  if (!current?.package_id || current.status !== 'active') return current || null
  const others = await client.query(
    `
      SELECT id, package_id, kind, status, visits_remaining, credits_remaining, expires_at, created_at
      FROM user_memberships
      WHERE shop_id = $1
        AND user_id = $2
        AND package_id = $3
        AND status = 'active'
        AND id <> $4
      ORDER BY created_at ASC
      FOR UPDATE
    `,
    [current.shop_id, current.user_id, current.package_id, current.id]
  )
  const plan = planMembershipFold(current, others.rows)
  if (!plan) return current
  await client.query(
    `
      UPDATE user_memberships
      SET visits_remaining = $2,
          credits_remaining = $3,
          expires_at = $4
      WHERE id = $1
    `,
    [plan.keeperId, plan.visits_remaining, plan.credits_remaining, plan.expires_at]
  )
  await client.query(
    `
      UPDATE user_memberships
      SET visits_remaining = 0, credits_remaining = 0
      WHERE id = $1
    `,
    [plan.donorId]
  )
  return {
    ...current,
    id: plan.keeperId,
    visits_remaining: plan.visits_remaining,
    credits_remaining: plan.credits_remaining,
    expires_at: plan.expires_at,
  }
}

function planCreditDeduction(wallets, amount) {
  let left = Math.max(0, Math.round(Number(amount) || 0))
  const steps = []
  for (const wallet of wallets || []) {
    if (left <= 0) break
    const have = Math.max(0, Math.round(Number(wallet.credits_remaining) || 0))
    const take = Math.min(have, left)
    if (take > 0) {
      steps.push({ id: wallet.id, take })
      left -= take
    }
  }
  const requested = Math.max(0, Math.round(Number(amount) || 0))
  return { steps, deducted: requested - left, shortfall: left }
}

async function payBookingWithMembership(client, {
  shopId,
  userId,
  bookingId,
  membershipId,
  paymentAmount,
}) {
  const bookingRes = await client.query(
    `
      SELECT id, status, user_id
      FROM bookings
      WHERE id = $1 AND shop_id = $2
      FOR UPDATE
    `,
    [bookingId, shopId]
  )
  const booking = bookingRes.rows[0]
  if (!booking || booking.user_id !== userId) throw httpError('ไม่พบคิว', 404)
  if (booking.status !== 'awaiting_payment') {
    throw httpError('คิวนี้ไม่อยู่ในสถานะรอชำระเงิน', 400)
  }

  const memRes = await client.query(
    `
      SELECT id, kind, status, package_id, package_name, visits_remaining, credits_remaining, expires_at
      FROM user_memberships
      WHERE id = $1 AND shop_id = $2 AND user_id = $3
      FOR UPDATE
    `,
    [membershipId, shopId, userId]
  )
  const membership = memRes.rows[0]
  if (!membership || membership.status !== 'active') {
    throw httpError('ไม่พบเมมเบอร์ของสาขานี้', 404)
  }
  if (membership.expires_at && new Date(membership.expires_at).getTime() <= Date.now()) {
    throw httpError('เมมเบอร์หมดอายุแล้ว', 400)
  }

  if (membership.kind === 'visits') {
    let visitWallet = membership
    if (Number(visitWallet.visits_remaining) < 1) {
      const extras = await client.query(
        `
          SELECT id, package_name, visits_remaining
          FROM user_memberships
          WHERE shop_id = $1
            AND user_id = $2
            AND kind = 'visits'
            AND status = 'active'
            AND visits_remaining > 0
            AND (expires_at IS NULL OR expires_at > NOW())
            AND (
              ($3::uuid IS NOT NULL AND package_id = $3::uuid)
              OR ($3::uuid IS NULL AND package_name = $4)
            )
          ORDER BY created_at ASC
          FOR UPDATE
          LIMIT 1
        `,
        [shopId, userId, membership.package_id || null, membership.package_name]
      )
      visitWallet = extras.rows[0]
    }
    if (!visitWallet || Number(visitWallet.visits_remaining) < 1) {
      throw httpError('จำนวนครั้งของเมมเบอร์หมดแล้ว', 400)
    }
    await client.query(
      `UPDATE user_memberships SET visits_remaining = visits_remaining - 1 WHERE id = $1`,
      [visitWallet.id]
    )
    await client.query(
      `
        UPDATE bookings
        SET status = 'pending',
            paid_via = 'membership_visits',
            membership_id = $2,
            membership_deposit_credits = 0
        WHERE id = $1
      `,
      [booking.id, visitWallet.id]
    )
    return { paid_via: 'membership_visits', package_name: visitWallet.package_name || membership.package_name }
  }

  if (membership.kind === 'credits') {
    const amount = Math.round(Number(paymentAmount))
    if (!Number.isInteger(amount) || amount < 1) throw httpError('ยอดที่ต้องชำระไม่ถูกต้อง', 400)
    const wallets = await client.query(
      `
        SELECT id, credits_remaining
        FROM user_memberships
        WHERE shop_id = $1
          AND user_id = $2
          AND kind = 'credits'
          AND status = 'active'
          AND (expires_at IS NULL OR expires_at > NOW())
          AND credits_remaining > 0
        ORDER BY CASE WHEN $3::uuid IS NOT NULL AND id = $3::uuid THEN 0 ELSE 1 END, created_at ASC
        FOR UPDATE
      `,
      [shopId, userId, membership.id]
    )
    const plan = planCreditDeduction(wallets.rows, amount)
    if (plan.shortfall > 0) throw httpError('เครดิตไม่พอสำหรับยอดนี้', 400)
    for (const step of plan.steps) {
      await client.query(
        `UPDATE user_memberships SET credits_remaining = credits_remaining - $2 WHERE id = $1`,
        [step.id, step.take]
      )
    }
    await client.query(
      `
        UPDATE bookings
        SET status = 'pending',
            paid_via = 'membership_credits',
            membership_id = $2,
            membership_deposit_credits = $3
        WHERE id = $1
      `,
      [booking.id, membership.id, amount]
    )
    return {
      paid_via: 'membership_credits',
      package_name: membership.package_name,
      amount,
    }
  }

  throw httpError('ประเภทเมมเบอร์ไม่ถูกต้อง', 400)
}

async function refundMembershipHold(client, booking) {
  if (!booking?.paid_via) return { refunded: false }
  if (booking.membership_id && booking.paid_via === 'membership_visits') {
    await client.query(
      `
        UPDATE user_memberships
        SET visits_remaining = visits_remaining + 1
        WHERE id = $1 AND shop_id = $2
      `,
      [booking.membership_id, booking.shop_id]
    )
  } else if (booking.membership_id && booking.paid_via === 'membership_credits') {
    const amount = Math.max(0, Math.round(Number(booking.membership_deposit_credits) || 0))
    if (amount > 0) {
      await client.query(
        `
          UPDATE user_memberships
          SET credits_remaining = credits_remaining + $3
          WHERE id = $1 AND shop_id = $2
        `,
        [booking.membership_id, booking.shop_id, amount]
      )
    }
  }
  await client.query(
    `
      UPDATE bookings
      SET paid_via = NULL, membership_id = NULL, membership_deposit_credits = 0
      WHERE id = $1 AND shop_id = $2
    `,
    [booking.id, booking.shop_id]
  )
  return { refunded: true }
}

function completeBookingTotal(booking, requestedTotal) {
  if (booking?.paid_via === 'membership_visits') return 0
  const total = Number(requestedTotal)
  if (!Number.isFinite(total) || total < 0) {
    throw httpError('กรุณาระบุยอดเงินที่ถูกต้อง', 400)
  }
  return total
}

async function deductMembershipCreditsOnComplete(client, {
  shopId,
  userId,
  membershipId,
  depositCredits,
  total,
}) {
  const due = remainingServiceDue(total, depositCredits)
  if (due <= 0) return { due: 0, deducted: 0, shortfall: 0 }
  const wallets = await client.query(
    `
      SELECT id, credits_remaining
      FROM user_memberships
      WHERE shop_id = $1
        AND user_id = $2
        AND kind = 'credits'
        AND status = 'active'
        AND (expires_at IS NULL OR expires_at > NOW())
        AND credits_remaining > 0
      ORDER BY CASE WHEN $3::uuid IS NOT NULL AND id = $3::uuid THEN 0 ELSE 1 END, created_at ASC
      FOR UPDATE
    `,
    [shopId, userId, membershipId || null]
  )
  const plan = planCreditDeduction(wallets.rows, due)
  for (const step of plan.steps) {
    await client.query(
      `UPDATE user_memberships SET credits_remaining = credits_remaining - $2 WHERE id = $1`,
      [step.id, step.take]
    )
  }
  return { due, deducted: plan.deducted, shortfall: plan.shortfall }
}

module.exports = {
  normalizePackageInput,
  remainingServiceDue,
  laterExpiresAt,
  soonestExpiresAt,
  groupCustomerMemberships,
  planMembershipFold,
  foldActiveMembershipIntoExisting,
  planCreditDeduction,
  payBookingWithMembership,
  refundMembershipHold,
  deductMembershipCreditsOnComplete,
  completeBookingTotal,
}
