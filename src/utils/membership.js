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
  return {
    name,
    kind,
    price,
    quantity,
    is_active: body.is_active !== false,
  }
}

function remainingServiceDue(total, depositCredits) {
  const bill = Math.round(Number(total))
  const paid = Math.max(0, Math.round(Number(depositCredits) || 0))
  if (!Number.isFinite(bill) || bill < 0) return 0
  return Math.max(0, bill - paid)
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
      SELECT id, kind, status, package_name, visits_remaining, credits_remaining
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

  if (membership.kind === 'visits') {
    if (Number(membership.visits_remaining) < 1) {
      throw httpError('จำนวนครั้งของเมมเบอร์หมดแล้ว', 400)
    }
    await client.query(
      `UPDATE user_memberships SET visits_remaining = visits_remaining - 1 WHERE id = $1`,
      [membership.id]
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
      [booking.id, membership.id]
    )
    return { paid_via: 'membership_visits', package_name: membership.package_name }
  }

  if (membership.kind === 'credits') {
    const amount = Math.round(Number(paymentAmount))
    if (!Number.isInteger(amount) || amount < 1) throw httpError('ยอดที่ต้องชำระไม่ถูกต้อง', 400)
    if (Number(membership.credits_remaining) < amount) {
      throw httpError('เครดิตไม่พอสำหรับยอดนี้', 400)
    }
    await client.query(
      `UPDATE user_memberships SET credits_remaining = credits_remaining - $2 WHERE id = $1`,
      [membership.id, amount]
    )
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
  planCreditDeduction,
  payBookingWithMembership,
  refundMembershipHold,
  deductMembershipCreditsOnComplete,
}
