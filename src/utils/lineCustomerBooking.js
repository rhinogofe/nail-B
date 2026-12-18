const { parseCustomerPhoneFromText, upsertShopUserLineLink } = require('./lineCustomerPhone')
const { collectLineBookingSlotOffers, formatThaiBookingDate } = require('./lineBookingAvailability')
const {
  loadBookableServicesForDate,
  buildLineServiceOffers,
  parseServicesMenuRequest,
} = require('./lineCustomerServices')
const {
  getLineBookingSession,
  upsertLineBookingSession,
  clearLineBookingSession,
  isActiveBookingSession,
} = require('./lineBookingSession')
const { getUiSettings } = require('./shopUiSettings')
const { resolveBookingPaymentAmount } = require('./depositSettings')
const { finalizeBookingSlotWithServices } = require('./bookingServiceDuration')
const { syncBookingOptions, validateOptionIds, validateRequiredOptions } = require('./bookingOptions')
const { getAdvanceSettings, validateBookingDateRange } = require('./bookingWindow')
const { expireUnpaidBookings, getUnpaidExpireSettings } = require('./unpaidExpire')
const { getBookingSlotHours } = require('./bookingSlotHours')
const { bookingRowToMinutes, rangesOverlap } = require('./bookingSlotTimes')
const { notifyShopNewBooking } = require('./bookingLineNotify')
const { notifyAdminNewBookingChat, notifyAdminPaymentSlipChat } = require('./bookingChatNotify')
const {
  LINE_CHAT_SLIP_PLACEHOLDER,
  isLineChatSlipFilename,
  deleteBookingPaymentSlip,
} = require('./bookingPaymentSlips')
const { emitBookingChanged } = require('./bookingEvents')
const { isShopFeatureOn } = require('./shopFeatureFlags')
const { formatHmLabel } = require('./clockLabel')
const {
  lineCustomerBotText,
  getLineCustomerBotSettings,
  matchesLineTrigger,
} = require('./lineCustomerBotSettings')

function parseBookingMenuRequest(text, bookTrigger = 'จอง') {
  return matchesLineTrigger(text, bookTrigger)
}

function parseSlotAvailabilityRequest(text, slotsTrigger = 'คิวว่าง') {
  return matchesLineTrigger(text, slotsTrigger)
}

function canStartLineBookingFromSession(session) {
  if (!session?.step || session.step === 'idle' || session.step === 'await_slip') return true
  return true
}

function parseBookingCancelRequest(text) {
  const t = String(text || '').trim().replace(/\s+/g, '').toLowerCase()
  return t === 'ยกเลิก' || t === 'cancel'
}

function parseBookingConfirmRequest(text) {
  const t = String(text || '').trim().replace(/\s+/g, '').toLowerCase()
  return t === 'ยืนยัน' || t === 'confirm' || t === 'ok' || t === 'ใช่'
}

function parseBookingEditRequest(text) {
  const t = String(text || '').trim().replace(/\s+/g, '').toLowerCase()
  return t === 'แก้ไข' || t === 'edit'
}

function formatPhoneDisplay(phoneDigits) {
  let d = String(phoneDigits || '').replace(/\D/g, '')
  if (d.length === 9) d = `0${d}`
  return d || '-'
}

async function buildBookingConfirmPrompt(pool, { customerName, phoneDigits }) {
  const trimmedName = String(customerName || '').trim()
  const displayPhone = formatPhoneDisplay(phoneDigits)
  const accounts = await findPhoneAccounts(pool, phoneDigits)
  const match = accounts.find(
    (row) => String(row.name || '').trim().toLowerCase() === trimmedName.toLowerCase()
  )
  let accountLine
  if (match) {
    accountLine = 'เมื่อยืนยัน ระบบจะใช้บัญชีเดิมของคุณ (ล็อกอินอัตโนมัติ)'
  } else if (accounts.length) {
    const names = accounts.map((a) => a.name).filter(Boolean).join(', ')
    accountLine = `เบอร์นี้มีบัญชีแล้ว — ยืนยันได้เฉพาะถ้าชื่อตรงกับที่ลงทะเบียน เช่น ${names}`
  } else {
    accountLine = 'เมื่อยืนยัน ระบบจะสร้างบัญชีใหม่ให้คุณ'
  }
  return [
    'ตรวจสอบข้อมูลก่อนจอง',
    '',
    `ชื่อ: ${trimmedName}`,
    `เบอร์: ${displayPhone}`,
    '',
    accountLine,
    '',
    'พิมพ์ ยืนยัน เพื่อเลือกคิวต่อ',
    'พิมพ์ แก้ไข เพื่อเริ่มกรอกชื่อใหม่',
    '',
    'พิมพ์ ยกเลิก เพื่อยกเลิกการจอง',
  ].join('\n')
}

function publicApiBase() {
  return String(process.env.API_PUBLIC_URL || '').trim().replace(/\/$/, '')
}

function absolutePublicUrl(path) {
  if (!path) return ''
  const p = String(path).trim()
  if (/^https?:\/\//i.test(p)) return p
  const base = publicApiBase()
  if (!base) return ''
  return `${base}${p.startsWith('/') ? p : `/${p}`}`
}

async function findPhoneAccounts(pool, phoneDigits) {
  const variants = new Set([phoneDigits])
  if (phoneDigits.length === 9) variants.add(`0${phoneDigits}`)
  if (phoneDigits.length === 10 && phoneDigits.startsWith('0')) variants.add(phoneDigits.slice(1))
  const result = await pool.query(
    `
      SELECT id, name, provider_id
      FROM users
      WHERE provider = 'phone'
        AND provider_id = ANY($1::text[])
      ORDER BY created_at ASC
    `,
    [[...variants]]
  )
  return result.rows
}

async function resolveOrCreatePhoneUser(pool, { name, phoneDigits }) {
  const trimmedName = String(name || '').trim()
  if (!trimmedName) return { error: 'กรุณาระบุชื่อ' }
  if (!phoneDigits) return { error: 'กรุณาระบุเบอร์โทร 10 หลัก' }

  const accounts = await findPhoneAccounts(pool, phoneDigits)
  const match = accounts.find(
    (row) => String(row.name || '').trim().toLowerCase() === trimmedName.toLowerCase()
  )
  if (match) return { userId: match.id }

  if (accounts.length > 0) {
    const names = accounts.map((a) => a.name).filter(Boolean).join(', ')
    return {
      error: `เบอร์นี้มีบัญชีแล้ว — ใช้ชื่อเดิมที่ลงทะเบียน เช่น ${names}`,
    }
  }

  let digits10 = String(phoneDigits || '').replace(/\D/g, '')
  if (digits10.length === 9) digits10 = `0${digits10}`
  if (!/^0\d{9}$/.test(digits10)) return { error: 'เบอร์โทรไม่ถูกต้อง (10 หลัก)' }

  const created = await pool.query(
    `
      INSERT INTO users (name, email, avatar_url, provider, provider_id)
      VALUES ($1, $2, $3, 'phone', $4)
      RETURNING id
    `,
    [trimmedName, `${digits10}@phone.local`, null, digits10]
  )
  return { userId: created.rows[0].id }
}

function parseSessionJson(raw) {
  if (!raw) return null
  if (typeof raw === 'object') return raw
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function parseOfferedSlots(raw) {
  const parsed = parseSessionJson(raw)
  return Array.isArray(parsed) ? parsed : []
}

function parseSelectedSlot(raw) {
  const parsed = parseSessionJson(raw)
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
}

function parseSingleListChoice(token, offers) {
  const part = String(token || '').trim()
  if (!part || !offers?.length) return null

  const num = part.match(/^(\d{1,2})$/)
  if (num) {
    const idx = Number(num[1]) - 1
    if (idx >= 0 && idx < offers.length) return offers[idx]
  }

  const normalized = part.replace(/\s+/g, ' ')
  const byLabel = offers.find(
    (o) => String(o.label || '').toLowerCase() === normalized.toLowerCase()
  )
  if (byLabel) return byLabel

  const byName = offers.find(
    (o) => String(o.option_name || '').toLowerCase() === normalized.toLowerCase()
  )
  if (byName) return byName

  return null
}

function parseListChoice(text, offers) {
  return parseSingleListChoice(text, offers)
}

function parseServiceChoices(text, offers) {
  const trimmed = String(text || '').trim()
  if (!trimmed || !offers?.length) return null

  const parts = trimmed.split(/[,，]/).map((s) => s.trim()).filter(Boolean)
  if (parts.length === 1) {
    const one = parseSingleListChoice(parts[0], offers)
    return one ? [one] : null
  }

  const picked = []
  for (const part of parts) {
    const item = parseSingleListChoice(part, offers)
    if (!item) return null
    if (!picked.some((p) => p.id === item.id)) picked.push(item)
  }
  return picked.length ? picked : null
}

function parseSlotChoice(text, offers) {
  return parseListChoice(text, offers)
}

function looksLikeBookingFlowKeyword(text, triggers = {}) {
  const t = String(text || '').trim()
  if (!t) return false
  const bookTrigger = triggers.book || 'จอง'
  const slotsTrigger = triggers.slots || 'คิวว่าง'
  const servicesTrigger = triggers.services || 'บริการ'
  return (
    parseBookingMenuRequest(t, bookTrigger) ||
    parseSlotAvailabilityRequest(t, slotsTrigger) ||
    parseServicesMenuRequest(t, servicesTrigger) ||
    parseBookingConfirmRequest(t) ||
    parseBookingEditRequest(t)
  )
}

function isSlotOfferUnavailableError(message) {
  return /ถูกจอง|ปิดรับคิว/.test(String(message || ''))
}

async function loadRequiredOptionIdsForDate(pool, shopId, bookingDate) {
  const result = await pool.query(
    `
      SELECT id
      FROM nailoption
      WHERE shop_id = $1
        AND is_active = true
        AND is_required = true
        AND (show_from_date IS NULL OR show_from_date <= $2)
        AND (show_to_date IS NULL OR show_to_date >= $2)
      ORDER BY sort_order ASC, option_name ASC
    `,
    [shopId, bookingDate]
  )
  return result.rows.map((row) => String(row.id))
}

function mergeLineBookingOptionIds(pickedIds, requiredIds) {
  const merged = new Set()
  for (const id of requiredIds || []) merged.add(String(id))
  for (const id of pickedIds || []) merged.add(String(id))
  return [...merged]
}

async function createLineBookingRecord(pool, shopId, userId, offer, optionIds) {
  await expireUnpaidBookings(pool, shopId)
  const { bookUntilDate } = await getAdvanceSettings(pool, shopId)
  const dateError = validateBookingDateRange(offer.booking_date, bookUntilDate)
  if (dateError) return { error: dateError }

  const staffFeatureOn = await isShopFeatureOn(pool, shopId, 'feat_staff')
  const resolvedStaffId = null

  const body = {
    start_hour: offer.start_hour,
    start_minute: offer.start_minute ?? 0,
    end_hour: offer.end_hour,
    end_minute: offer.end_minute ?? 0,
  }

  const isValidOptions = await validateOptionIds(pool, shopId, optionIds, offer.booking_date)
  if (!isValidOptions) return { error: 'บริการสำหรับจองไม่พร้อมใช้งาน' }

  const requiredError = await validateRequiredOptions(pool, shopId, optionIds, offer.booking_date)
  if (requiredError) return { error: requiredError }

  const finalized = await finalizeBookingSlotWithServices(
    pool,
    shopId,
    offer.booking_date,
    body,
    optionIds,
    null,
    resolvedStaffId
  )
  if (finalized.error) return { error: finalized.error }
  const slot = finalized.slot
  const slotHours = await getBookingSlotHours(pool, shopId)

  const overlapQuery = staffFeatureOn
    ? await pool.query(
        `SELECT id, start_hour, start_minute, end_hour, end_minute
         FROM bookings
         WHERE shop_id = $1 AND booking_date = $2 AND status != 'cancelled' AND staff_id IS NULL`,
        [shopId, offer.booking_date]
      )
    : await pool.query(
        `SELECT id, start_hour, start_minute, end_hour, end_minute
         FROM bookings
         WHERE shop_id = $1 AND booking_date = $2 AND status != 'cancelled'`,
        [shopId, offer.booking_date]
      )

  const hasOverlap = overlapQuery.rows.some((row) => {
    const existing = bookingRowToMinutes(row, slotHours)
    return rangesOverlap(slot.startM, slot.endM, existing.startM, existing.endM)
  })
  if (hasOverlap) return { error: 'เวลานี้เพิ่งถูกจองแล้ว' }

  const blocked = await pool.query(
    `SELECT id, start_hour, end_hour, is_full_day FROM booking_blocks WHERE shop_id = $1 AND block_date = $2`,
    [shopId, offer.booking_date]
  )
  const isBlocked = blocked.rows.some((row) => {
    if (row.is_full_day) return true
    const blockStart = Number(row.start_hour) * 60
    const blockEnd = Number(row.end_hour) * 60
    return rangesOverlap(slot.startM, slot.endM, blockStart, blockEnd)
  })
  if (isBlocked) return { error: 'ช่วงเวลานี้ร้านปิดรับคิว' }

  const result = await pool.query(
    `
      INSERT INTO bookings (shop_id, user_id, booking_date, start_hour, start_minute, end_hour, end_minute, status, staff_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7, 'awaiting_payment', $8)
      RETURNING id, booking_date, start_hour, start_minute, end_hour, end_minute, status
    `,
    [
      shopId,
      userId,
      offer.booking_date,
      slot.startHour,
      slot.startMinute,
      slot.endHour,
      slot.endMinute,
      resolvedStaffId,
    ]
  )
  const booking = result.rows[0]
  await syncBookingOptions(pool, booking.id, optionIds)
  notifyShopNewBooking(pool, shopId, booking.id).catch(() => null)
  notifyAdminNewBookingChat(pool, shopId, booking.id).catch(() => null)
  emitBookingChanged(shopId, { type: 'created', booking_id: booking.id, booking_date: booking.booking_date })
  return { booking }
}

async function loadBookingServiceSummary(pool, shopId, bookingId) {
  const result = await pool.query(
    `
      SELECT n.option_name
      FROM booking_nailoptions bn
      JOIN nailoption n ON n.id = bn.nailoption_id AND n.shop_id = $2
      WHERE bn.booking_id = $1
      ORDER BY n.sort_order ASC, n.option_name ASC
    `,
    [bookingId, shopId]
  )
  return result.rows.map((r) => String(r.option_name || '').trim()).filter(Boolean).join(', ')
}

async function buildPaymentReplyMessages(pool, shopId, booking) {
  const [ui, payment, servicesLabel, unpaidExpire] = await Promise.all([
    getUiSettings(pool, shopId),
    resolveBookingPaymentAmount(pool, shopId, booking.id),
    loadBookingServiceSummary(pool, shopId, booking.id),
    getUnpaidExpireSettings(pool, shopId),
  ])
  const amount = payment.paymentAmount
  const dateLabel = formatThaiBookingDate(booking.booking_date)
  const start = formatHmLabel(booking.start_hour, booking.start_minute ?? 0)
  const endH = booking.end_hour ?? booking.start_hour
  const endM = booking.end_minute ?? 0
  const end = formatHmLabel(endH, endM)

  let amountLine
  if (payment.fullPaymentEnabled) {
    amountLine = `💰 ชำระเต็มจำนวน ${amount.toLocaleString('th-TH')} บาท (ตามราคาบริการ)`
  } else {
    amountLine = `💰 มัดจำ ${amount.toLocaleString('th-TH')} บาท`
    if (payment.serviceTotal > 0) {
      amountLine += `\nราคารวมบริการ ${payment.serviceTotal.toLocaleString('th-TH')} บาท — ชำระส่วนที่เหลือที่ร้าน`
    }
  }

  const [statusLine, howToPay, slipHint, footer] = await Promise.all([
    lineCustomerBotText(pool, shopId, 'payment_status_line'),
    lineCustomerBotText(pool, shopId, 'payment_how_to_pay'),
    lineCustomerBotText(pool, shopId, 'payment_slip_hint'),
    lineCustomerBotText(pool, shopId, 'payment_footer'),
  ])

  const lines = [statusLine, '', `📅 ${dateLabel} ${start}–${end}`]
  if (servicesLabel) {
    lines.push(`🛎 ${servicesLabel}`)
  }
  lines.push(amountLine, '', howToPay, '')
  if (unpaidExpire.enabled) {
    lines.push(
      `⏱ กรุณาชำระภายใน ${unpaidExpire.expireHours} ชม. (เวลาที่สาขากำหนด)`
    )
  } else {
    lines.push('⏱ กรุณาชำระภายในเวลาที่สาขากำหนด')
  }
  lines.push('', slipHint, '', footer)

  const messages = []
  const qrUrl = absolutePublicUrl(ui.ui_kshop_qr_url || '')
  if (qrUrl.startsWith('https://')) {
    messages.push({
      type: 'image',
      originalContentUrl: qrUrl,
      previewImageUrl: qrUrl,
    })
  }

  const bankNo = String(ui.ui_bank_account_no || '').trim()
  const bankName = String(ui.ui_bank_name || '').trim()
  const bankAccName = String(ui.ui_bank_account_name || '').trim()
  if (!messages.length && bankNo) {
    lines.push('', `🏦 ${bankName}`, `ชื่อบัญชี ${bankAccName}`, `เลขบัญชี ${bankNo}`)
  } else if (bankNo) {
    lines.push('', `หรือโอนบัญชี ${bankName} ${bankNo} (${bankAccName})`)
  }

  messages.push({ type: 'text', text: lines.join('\n').slice(0, 5000) })
  return messages
}

function formatChoiceListHeader({ title, exampleLine, multiHint }) {
  const lines = [
    title,
    '',
    'พิมพ์ เลขอย่างเดียว เช่น 1, 2 (ตรงกับเลขหน้าบรรทัดนั้น)',
    `หรือพิมพ์ ${exampleLine} (ต้องตรงกับที่แสดง)`,
  ]
  if (multiHint) lines.push(multiHint)
  lines.push('')
  return lines
}

function formatSlotAvailabilityList(offers, title = 'คิวว่าง') {
  const lines = [title, '']
  for (const o of offers) {
    lines.push(`${o.key}) ${o.label}`)
  }
  return lines.join('\n').trimEnd()
}

function formatSlotOffersList(offers) {
  const lines = formatChoiceListHeader({
    title: 'เลือกคิว — ตอบได้ 2 แบบ',
    exampleLine: 'ข้อความวันเวลาให้ตรงกับบรรทัด เช่น 18/12/2568 10:00 – 12:00',
  })
  for (const o of offers) {
    lines.push(`${o.key}) ${o.label}`)
  }
  lines.push('', 'พิมพ์ ยกเลิก เพื่อยกเลิกการจอง')
  return lines.join('\n')
}

function formatServiceOffersList(offers, slotLabel) {
  const lines = formatChoiceListHeader({
    title: 'เลือกบริการ — ตอบได้ 2 แบบ',
    exampleLine: 'ชื่อบริการหรือข้อความในบรรทัด เช่น ทำเล็บเจล · ฿500 · 1 ชม.',
    multiHint:
      'บริการที่มี (บังคับ) จะถูกรวมในคิวอัตโนมัติ — เลือกอย่างน้อยบริการที่ต้องการ (เลขเดียวหรือหลายเลข 1,2,3)',
  })
  if (slotLabel) {
    lines.push(`คิวที่เลือก: ${slotLabel}`, '')
  }
  for (const o of offers) {
    lines.push(`${o.key}) ${o.label}`)
  }
  lines.push('', 'พิมพ์ ยกเลิก เพื่อยกเลิกการจอง')
  return lines.join('\n')
}

async function handleLineCustomerBookingMessage(pool, {
  shopId,
  shopName,
  lineUserId,
  text,
}) {
  let session = await getLineBookingSession(pool, shopId, lineUserId)
  const botSettings = await getLineCustomerBotSettings(pool, shopId)
  const triggers = botSettings.triggers || {}
  const bot = (key, vars = {}) =>
    lineCustomerBotText(pool, shopId, key, { shop: shopName, ...vars })

  if (parseBookingCancelRequest(text)) {
    if (!isActiveBookingSession(session)) {
      return null
    }
    await clearLineBookingSession(pool, shopId, lineUserId)
    return { text: await bot('booking_cancelled') }
  }

  if (parseSlotAvailabilityRequest(text, triggers.slots)) {
    const offers = await collectLineBookingSlotOffers(pool, shopId)
    if (!offers.length) {
      return { text: await bot('slots_full') }
    }
    const title = await bot('slots_available_title')
    return { text: formatSlotAvailabilityList(offers, title) }
  }

  if (parseBookingMenuRequest(text, triggers.book) && canStartLineBookingFromSession(session)) {
    if (session) {
      await clearLineBookingSession(pool, shopId, lineUserId)
    }
    const offers = await collectLineBookingSlotOffers(pool, shopId)
    if (!offers.length) {
      return { text: await bot('slots_full') }
    }
    await upsertLineBookingSession(pool, shopId, lineUserId, {
      step: 'await_name',
      customer_name: null,
      phone_digits: null,
      user_id: null,
      offered_slots: offers,
      selected_slot: null,
      offered_services: null,
      last_booking_id: null,
    })
    return {
      text: await bot('booking_start'),
    }
  }

  if (!session || session.step === 'idle') {
    return null
  }

  if (session.step === 'await_name') {
    const name = String(text || '').trim()
    if (looksLikeBookingFlowKeyword(name, triggers)) {
      const examples = [triggers.book || 'จอง', triggers.services || 'บริการ', 'ยืนยัน'].join(' / ')
      return { text: `กรุณาพิมพ์ชื่อผู้จองจริง (ไม่ใช่คำสั่ง เช่น ${examples})` }
    }
    if (parseCustomerPhoneFromText(name)) {
      return { text: 'กรุณาพิมพ์ชื่อก่อน — เบอร์โทรจะถามในขั้นถัดไป' }
    }
    if (name.length < 2) {
      return { text: 'กรุณาพิมพ์ชื่อผู้จอง (อย่างน้อย 2 ตัวอักษร)' }
    }
    await upsertLineBookingSession(pool, shopId, lineUserId, {
      step: 'await_phone',
      customer_name: name,
    })
    return { text: await bot('booking_ask_phone') }
  }

  if (session.step === 'await_phone') {
    const phoneDigits = parseCustomerPhoneFromText(text)
    if (!phoneDigits) {
      return { text: 'เบอร์ไม่ถูกต้อง กรุณาส่งเฉพาะตัวเลขเบอร์ 10 หลัก' }
    }
    await upsertLineBookingSession(pool, shopId, lineUserId, {
      step: 'await_confirm',
      phone_digits: phoneDigits,
      user_id: null,
    })
    const confirmText = await buildBookingConfirmPrompt(pool, {
      customerName: session.customer_name,
      phoneDigits,
    })
    return { text: confirmText }
  }

  if (session.step === 'await_confirm') {
    if (parseBookingEditRequest(text)) {
      await upsertLineBookingSession(pool, shopId, lineUserId, {
        step: 'await_name',
        customer_name: null,
        phone_digits: null,
        user_id: null,
      })
      return {
        text: `กรุณาพิมพ์ชื่อผู้จองใหม่\n\nพิมพ์ ยกเลิก เพื่อยกเลิก`,
      }
    }
    if (!parseBookingConfirmRequest(text)) {
      const prompt = await buildBookingConfirmPrompt(pool, {
        customerName: session.customer_name,
        phoneDigits: session.phone_digits,
      })
      return {
        text: `พิมพ์ ยืนยัน หรือ แก้ไข\n\n${prompt}`,
      }
    }
    const resolved = await resolveOrCreatePhoneUser(pool, {
      name: session.customer_name,
      phoneDigits: session.phone_digits,
    })
    if (resolved.error) {
      return { text: `${resolved.error}\n\nพิมพ์ แก้ไข เพื่อเริ่มกรอกชื่อใหม่` }
    }
    await upsertShopUserLineLink(pool, {
      shopId,
      userId: resolved.userId,
      lineUserId,
    })
    const offers = parseOfferedSlots(session.offered_slots)
    await upsertLineBookingSession(pool, shopId, lineUserId, {
      step: 'await_slot',
      user_id: resolved.userId,
    })
    return { text: formatSlotOffersList(offers) }
  }

  if (session.step === 'await_slot') {
    const offers = parseOfferedSlots(session.offered_slots)
    const choice = parseSlotChoice(text, offers)
    if (!choice) {
      return {
        text: `ไม่ตรงกับตัวเลือก\n\n${formatSlotOffersList(offers)}`,
      }
    }

    const serviceRows = await loadBookableServicesForDate(pool, shopId, choice.booking_date)
    const serviceOffers = buildLineServiceOffers(serviceRows)
    if (!serviceOffers.length) {
      return { text: 'ร้านยังไม่มีบริการเปิดจองในวันนี้ — ติดต่อร้านโดยตรง' }
    }

    await upsertLineBookingSession(pool, shopId, lineUserId, {
      step: 'await_service',
      selected_slot: choice,
      offered_services: serviceOffers,
    })

    return {
      text: formatServiceOffersList(serviceOffers, choice.label),
    }
  }

  if (session.step === 'await_service') {
    const slot = parseSelectedSlot(session.selected_slot)
    const serviceOffers = parseOfferedSlots(session.offered_services)
    if (!slot || !serviceOffers.length) {
      await upsertLineBookingSession(pool, shopId, lineUserId, {
        step: 'await_slot',
        selected_slot: null,
        offered_services: null,
      })
      const slotOffers = parseOfferedSlots(session.offered_slots)
      return {
        text: `เซสชันจองไม่สมบูรณ์ — เลือกคิวใหม่\n\n${formatSlotOffersList(slotOffers)}`,
      }
    }

    const picked = parseServiceChoices(text, serviceOffers)
    if (!picked?.length) {
      return {
        text: `ไม่ตรงกับตัวเลือก\n\n${formatServiceOffersList(serviceOffers, slot.label)}`,
      }
    }

    const pickedIds = picked.map((p) => p.id)
    const requiredIds = await loadRequiredOptionIdsForDate(pool, shopId, slot.booking_date)
    const optionIds = mergeLineBookingOptionIds(pickedIds, requiredIds)
    const created = await createLineBookingRecord(pool, shopId, session.user_id, slot, optionIds)
    if (created.error) {
      if (isSlotOfferUnavailableError(created.error)) {
        const freshOffers = await collectLineBookingSlotOffers(pool, shopId)
        if (!freshOffers.length) {
          await clearLineBookingSession(pool, shopId, lineUserId)
          return {
            text: `${created.error}\n\nร้านไม่มีคิวว่างช่วงนี้แล้ว กรุณาทักใหม่ภายหลัง`,
          }
        }
        await upsertLineBookingSession(pool, shopId, lineUserId, {
          step: 'await_slot',
          offered_slots: freshOffers,
          selected_slot: null,
          offered_services: null,
        })
        return {
          text: `${created.error}\n\nเลือกคิวใหม่\n\n${formatSlotOffersList(freshOffers)}`,
        }
      }
      return {
        text: `${created.error}\n\n${formatServiceOffersList(serviceOffers, slot.label)}`,
      }
    }

    await clearLineBookingSession(pool, shopId, lineUserId)

    const messages = await buildPaymentReplyMessages(pool, shopId, created.booking)
    return { messages }
  }

  return null
}

async function resolveSlipUploadBooking(pool, shopId, lineUserId) {
  const linkRes = await pool.query(
    `
      SELECT user_id
      FROM shop_user_line_links
      WHERE shop_id = $1 AND line_user_id = $2
      LIMIT 1
    `,
    [shopId, lineUserId]
  )
  const linkedUserId = linkRes.rows[0]?.user_id
  if (!linkedUserId) return null

  const latestRes = await pool.query(
    `
      SELECT id, user_id
      FROM bookings
      WHERE shop_id = $1
        AND user_id = $2
        AND status = 'awaiting_payment'
      ORDER BY created_at DESC
      LIMIT 1
    `,
    [shopId, linkedUserId]
  )
  if (!latestRes.rows[0]) return null
  return {
    bookingId: latestRes.rows[0].id,
    expectedUserId: latestRes.rows[0].user_id,
  }
}

async function handleLineBookingSlipImage(pool, {
  shopId,
  lineUserId,
}) {
  const slipCtx = await resolveSlipUploadBooking(pool, shopId, lineUserId)
  if (!slipCtx) {
    return { text: null }
  }

  const bookingRes = await pool.query(
    `
      SELECT id, user_id, status, booking_date
      FROM bookings
      WHERE id = $1 AND shop_id = $2
      LIMIT 1
    `,
    [slipCtx.bookingId, shopId]
  )
  const booking = bookingRes.rows[0]
  if (!booking || String(booking.user_id) !== String(slipCtx.expectedUserId)) {
    return { text: null }
  }
  if (booking.status !== 'awaiting_payment') {
    await clearLineBookingSession(pool, shopId, lineUserId)
    return { text: null }
  }

  const existing = await pool.query(
    `SELECT id, slip_filename, status FROM booking_payment_slips WHERE booking_id = $1 LIMIT 1`,
    [booking.id]
  )
  const prev = existing.rows[0]
  if (prev?.status === 'confirmed') {
    return { text: null }
  }
  if (prev?.status === 'pending') {
    return { text: null }
  }

  const slipFilename = LINE_CHAT_SLIP_PLACEHOLDER
  if (prev?.slip_filename && !isLineChatSlipFilename(prev.slip_filename)) {
    await deleteBookingPaymentSlip(prev.slip_filename)
  }

  if (prev) {
    await pool.query(
      `
        UPDATE booking_payment_slips
        SET slip_filename = $1, status = 'pending', uploaded_by_user_id = $2,
            reviewed_by_user_id = NULL, reviewed_at = NULL, updated_at = NOW()
        WHERE booking_id = $3
      `,
      [slipFilename, booking.user_id, booking.id]
    )
  } else {
    await pool.query(
      `
        INSERT INTO booking_payment_slips (booking_id, shop_id, slip_filename, status, uploaded_by_user_id)
        VALUES ($1, $2, $3, 'pending', $4)
      `,
      [booking.id, shopId, slipFilename, booking.user_id]
    )
  }

  emitBookingChanged(shopId, {
    type: 'payment_slip_uploaded',
    booking_id: booking.id,
    booking_date: booking.booking_date,
  })
  notifyAdminPaymentSlipChat(pool, shopId, booking.id, { lineChatSlip: true }).catch(() => null)

  // ไม่ตอบลูกค้าอัตโนมัติ — แอดมินดูสลิปในแชท LINE โดยตรง
  return { text: null }
}

module.exports = {
  parseBookingMenuRequest,
  parseSlotAvailabilityRequest,
  canStartLineBookingFromSession,
  parseBookingCancelRequest,
  parseBookingConfirmRequest,
  parseBookingEditRequest,
  parseListChoice,
  parseServiceChoices,
  parseSlotChoice,
  mergeLineBookingOptionIds,
  isActiveBookingSession,
  handleLineCustomerBookingMessage,
  handleLineBookingSlipImage,
  getLineBookingSession,
}