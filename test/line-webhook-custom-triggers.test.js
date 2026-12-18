const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')

const SHOP = { id: 'shop-1', slug: 'nailtest', name: 'ร้านทดสอบ' }
const LINE_USER = 'U-customer'

const shopSettings = new Map()
const sessions = new Map()
const replies = []

function stub(relPath, exports) {
  const resolved = require.resolve(path.join(__dirname, '..', 'src', relPath))
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports }
}

const fakePool = {
  async query(sql, params = []) {
    if (/FROM shop_settings/.test(sql)) {
      const keys = params[1] || []
      const rows = keys
        .filter((k) => shopSettings.has(k))
        .map((k) => ({ setting_key: k, setting_value: shopSettings.get(k) }))
      return { rows }
    }
    if (/INSERT INTO shop_settings/.test(sql)) {
      shopSettings.set(params[1], params[2])
      return { rows: [] }
    }
    return { rows: [] }
  },
}

stub('db/pool.js', { getPool: () => fakePool })
stub('utils/linePushSettings.js', {
  shopUsesOwnBot: () => true,
  getLinePushSettings: async () => ({ channelAccessToken: 'token', pushEnabledFlag: true }),
  setLinePushSettings: async () => ({}),
})
stub('utils/lineReply.js', {
  replyLineMessage: async ({ text }) => {
    replies.push(text)
    return { ok: true }
  },
  replyLineMessages: async ({ messages }) => {
    replies.push(messages.map((m) => m.text).join('\n'))
    return { ok: true }
  },
})
stub('utils/lineBookingSession.js', {
  getLineBookingSession: async (_p, shopId, userId) => sessions.get(`${shopId}:${userId}`) || null,
  upsertLineBookingSession: async (_p, shopId, userId, partial) => {
    const key = `${shopId}:${userId}`
    const next = { ...(sessions.get(key) || {}), ...partial }
    sessions.set(key, next)
    return next
  },
  clearLineBookingSession: async (_p, shopId, userId) => {
    sessions.delete(`${shopId}:${userId}`)
  },
  isActiveBookingSession: (s) => Boolean(s?.step) && s.step !== 'idle',
})
stub('utils/lineBookingAvailability.js', {
  collectLineBookingSlotOffers: async () => [
    { key: '1', label: '20/12/2569 10:00 – 12:00', booking_date: '2026-12-20' },
  ],
  formatThaiBookingDate: (d) => d,
})

const { handleLineWebhookPayload } = require('../src/utils/lineWebhookHandler')
const { setLineCustomerBotSettings } = require('../src/utils/lineCustomerBotSettings')

function textEvent(text) {
  return {
    type: 'message',
    replyToken: 'reply-token',
    source: { type: 'user', userId: LINE_USER },
    message: { type: 'text', text },
  }
}

async function send(text) {
  replies.length = 0
  await handleLineWebhookPayload({ events: [textEvent(text)] }, { shop: SHOP })
  return replies.slice()
}

beforeEach(() => {
  shopSettings.clear()
  sessions.clear()
  replies.length = 0
})

test('default จอง starts booking', async () => {
  const out = await send('จอง')
  assert.equal(out.length, 1)
  assert.match(out[0], /กรุณาพิมพ์ชื่อผู้จอง/)
  assert.equal(sessions.get(`${SHOP.id}:${LINE_USER}`)?.step, 'await_name')
})

test('custom จองดู starts booking; old จอง is silent', async () => {
  await setLineCustomerBotSettings(fakePool, SHOP.id, { triggers: { book: 'จองดู' } })

  assert.deepEqual(await send('จอง'), [])
  assert.equal(sessions.size, 0)

  const out = await send(' จองดู ')
  assert.equal(out.length, 1)
  assert.match(out[0], /กรุณาพิมพ์ชื่อผู้จอง/)
})

test('custom trigger is rejected as a customer name mid-booking', async () => {
  await setLineCustomerBotSettings(fakePool, SHOP.id, {
    triggers: { book: 'จองดู', services: 'เมนู' },
  })
  await send('จองดู')
  const out = await send('เมนู')
  assert.match(out[0], /ไม่ใช่คำสั่ง เช่น จองดู \/ เมนู/)
  assert.equal(sessions.get(`${SHOP.id}:${LINE_USER}`)?.step, 'await_name')
})

test('custom slots and services triggers reply', async () => {
  await setLineCustomerBotSettings(fakePool, SHOP.id, {
    triggers: { slots: 'ว่างไหม', services: 'เมนู' },
  })
  const slots = await send('ว่างไหม')
  assert.match(slots[0], /20\/12\/2569/)
  assert.deepEqual(await send('คิวว่าง'), [])
})

test('bot disabled ignores trigger', async () => {
  await setLineCustomerBotSettings(fakePool, SHOP.id, { enabled: false })
  assert.deepEqual(await send('จอง'), [])
})

test('reserved and duplicate triggers are rejected', async () => {
  for (const book of ['ยกเลิก', 'cancel', 'ยืนยัน', '0812345678', 'คิวว่าง', 'nailtest', 'ก']) {
    await assert.rejects(
      setLineCustomerBotSettings(fakePool, SHOP.id, { triggers: { book } }, { shopSlug: SHOP.slug }),
      { name: 'Error' },
      `should reject ${book}`
    )
  }
  assert.equal(shopSettings.get('line_customer_bot_triggers'), undefined)
})
