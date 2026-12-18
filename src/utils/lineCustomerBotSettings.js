const { getShopSettings, setShopSettings } = require('./shopSettings')
const { shopUsesOwnBot } = require('./linePushSettings')

const KEY_ENABLED = 'line_customer_bot_enabled'
const KEY_TEMPLATES = 'line_customer_bot_templates'
const KEY_TRIGGERS = 'line_customer_bot_triggers'

const DEFAULT_TRIGGERS = {
  book: 'จอง',
  slots: 'คิวว่าง',
  services: 'บริการ',
}

const TRIGGER_KEYS = ['book', 'slots', 'services']

const DEFAULT_TEMPLATES = {
  slots_full: 'คิวช่วงนี้เต็มแล้ว',
  slots_available_title: 'คิวว่าง',
  booking_start:
    'จองที่ {shop}\n\nกรุณาพิมพ์ชื่อผู้จอง\n\nพิมพ์ ยกเลิก เพื่อยกเลิก',
  booking_ask_phone: 'กรุณาพิมพ์เบอร์โทรที่ใช้ติดต่อ (10 หลัก)',
  booking_cancelled: 'ยกเลิกการจองแล้ว',
  booking_group_only: 'จองคิวใช้ได้ในแชทส่วนตัวกับร้าน (1:1) ไม่รองรับในกลุ่ม',
  booking_error:
    'ระบบจองมีปัญหาชั่วคราว กรุณาลองใหม่ในอีกสักครู่ หรือจองผ่านเว็บ',
  services_menu_title: 'บริการที่ {shop}',
  services_menu_empty: 'ยังไม่มีบริการที่เปิดรับจองในขณะนี้ที่ {shop}',
  payment_status_line: 'จองคิวแล้ว — สถานะรอชำระเงิน',
  payment_how_to_pay: 'วิธีชำระเงิน — โอนตามด้านล่าง',
  payment_slip_hint: 'โอนแล้วส่งสลิปในแชทนี้ได้',
  payment_footer: 'แอดมินจะตรวจสอบใน LINE แล้วยืนยันคิวให้ — จบการจองในแชท',
  phone_no_member:
    'ไม่พบสมาชิกที่ลงทะเบียนด้วยเบอร์นี้ในระบบ\n\nลองใช้เบอร์เดียวกับที่ล็อกอินจองคิว หรือจองผ่านเว็บก่อน',
  phone_no_bookings:
    'ไม่มีคิวที่รออยู่สำหรับเบอร์นี้ที่ {shop}\n\nหากเพิ่งจอง รอสักครู่แล้วส่งเบอร์อีกครั้ง',
  phone_list_header: 'คิวของคุณ',
  notify_link_success:
    '✅ ผูกรับแจ้งเตือนแล้ว\n\nร้าน: {shop}\nslug: {slug}\nส่งไปที่: LINE นี้\nID: {pushToId}\n\n{linkNote}',
}

/** จัดกลุ่มตามสิ่งที่ลูกค้า/ทีมร้านส่งในแชท */
const TEMPLATE_COMMAND_GROUPS = [
  {
    id: 'book',
    label: 'จอง',
    triggerKey: 'book',
    hint: 'ลูกค้าพิมพ์คำสั่งจอง (ตั้งค่าได้) แล้วไหลจนจบ (รวมข้อความชำระเงิน)',
    keys: [
      'booking_start',
      'booking_ask_phone',
      'booking_cancelled',
      'booking_group_only',
      'booking_error',
      'slots_full',
      'payment_status_line',
      'payment_how_to_pay',
      'payment_slip_hint',
      'payment_footer',
    ],
  },
  {
    id: 'slots',
    label: 'คิวว่าง',
    triggerKey: 'slots',
    hint: 'ลูกค้าพิมพ์คำสั่งดูคิวว่าง (ตั้งค่าได้)',
    keys: ['slots_available_title', 'slots_full'],
  },
  {
    id: 'services',
    label: 'บริการ',
    triggerKey: 'services',
    hint: 'ลูกค้าพิมพ์คำสั่งดูบริการ (ตั้งค่าได้)',
    keys: ['services_menu_title', 'services_menu_empty'],
  },
  {
    id: 'phone',
    label: 'เบอร์โทร',
    triggerKey: null,
    hint: 'ลูกค้าส่งเบอร์ 10 หลักเพื่อเช็คคิว (นอกขั้นจอง) — คำสั่งนี้แก้เป็นคำอื่นไม่ได้',
    keys: ['phone_list_header', 'phone_no_member', 'phone_no_bookings'],
  },
  {
    id: 'staff',
    label: 'ทีมร้าน',
    triggerKey: null,
    hint: 'ทีมร้องส่ง slug สาขาเพื่อผูกแจ้งเตือน',
    keys: ['notify_link_success'],
  },
]

const TEMPLATE_META = [
  { key: 'slots_full', label: 'ไม่มีคิวว่าง / คิวเต็ม', placeholders: '' },
  { key: 'slots_available_title', label: 'หัวข้อรายการคิวว่าง', placeholders: '' },
  { key: 'booking_start', label: 'เริ่มจอง', placeholders: '{shop}' },
  { key: 'booking_ask_phone', label: 'ถามเบอร์ระหว่างจอง', placeholders: '' },
  { key: 'booking_cancelled', label: 'ยกเลิกระหว่างจอง', placeholders: '' },
  { key: 'booking_group_only', label: 'จองในกลุ่ม (ไม่รองรับ)', placeholders: '' },
  { key: 'booking_error', label: 'ระบบจองขัดข้อง', placeholders: '' },
  { key: 'services_menu_title', label: 'หัวข้อรายการบริการ', placeholders: '{shop}' },
  { key: 'services_menu_empty', label: 'ไม่มีบริการ', placeholders: '{shop}' },
  { key: 'payment_status_line', label: 'หลังจอง — สถานะรอชำระ', placeholders: '' },
  { key: 'payment_how_to_pay', label: 'หลังจอง — วิธีโอน', placeholders: '' },
  { key: 'payment_slip_hint', label: 'หลังจอง — ส่งสลิป', placeholders: '' },
  { key: 'payment_footer', label: 'หลังจอง — ปิดท้าย', placeholders: '' },
  { key: 'phone_list_header', label: 'หัวข้อรายการคิว (มีคิว)', placeholders: '' },
  {
    key: 'phone_no_member',
    label: 'ไม่พบบัญชีเบอร์นี้',
    placeholders: '',
  },
  { key: 'phone_no_bookings', label: 'ไม่มีคิวรออยู่', placeholders: '{shop}' },
  { key: 'notify_link_success', label: 'ผูกรับแจ้งเตือนสำเร็จ', placeholders: '{shop}, {slug}, {pushToId}, {linkNote}' },
]

function normalizeLineTriggerText(text) {
  return String(text || '').trim().replace(/\s+/g, '').toLowerCase()
}

function matchesLineTrigger(text, triggerPhrase) {
  const normalized = normalizeLineTriggerText(text)
  const trigger = normalizeLineTriggerText(triggerPhrase)
  if (!normalized || !trigger) return false
  return normalized === trigger
}

function parseStoredTriggers(raw) {
  if (!raw || typeof raw !== 'string') return {}
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed
  } catch {
    return {}
  }
}

function mergeTriggers(stored = {}) {
  const merged = { ...DEFAULT_TRIGGERS }
  for (const key of TRIGGER_KEYS) {
    const custom = stored[key]
    if (typeof custom === 'string' && custom.trim()) {
      merged[key] = custom.trim()
    }
  }
  return merged
}

const TRIGGER_LABELS = { book: 'จอง', slots: 'คิวว่าง', services: 'บริการ' }

const RESERVED_TRIGGER_WORDS = [
  'ยกเลิก', 'cancel', 'ยืนยัน', 'confirm', 'ok', 'ใช่', 'แก้ไข', 'edit',
].map(normalizeLineTriggerText)

class LineCustomerBotValidationError extends Error {}

function validateTriggers(triggers, { shopSlug = '' } = {}) {
  const normalized = new Map()
  const slugNorm = normalizeLineTriggerText(shopSlug)
  for (const key of TRIGGER_KEYS) {
    const label = TRIGGER_LABELS[key] || key
    const phrase = String(triggers[key] || '').trim()
    if (phrase.length < 2) {
      return { error: `คำสั่ง「${label}」ต้องมีอย่างน้อย 2 ตัวอักษร` }
    }
    if (phrase.length > 40) {
      return { error: `คำสั่ง「${label}」ยาวเกินไป (สูงสุด 40 ตัวอักษร)` }
    }
    const norm = normalizeLineTriggerText(phrase)
    if (/^\d+$/.test(norm)) {
      return { error: `คำสั่ง「${label}」ต้องไม่ใช่ตัวเลขล้วน ตัวเลขใช้สำหรับเบอร์โทรและเลือกคิว` }
    }
    if (RESERVED_TRIGGER_WORDS.includes(norm)) {
      return { error: `「${phrase}」เป็นคำที่บอทใช้ระหว่างจองอยู่แล้ว เลือกคำอื่น` }
    }
    if (slugNorm && norm === slugNorm) {
      return { error: `「${phrase}」ตรงกับ slug ร้านที่ทีมร้านใช้ผูกแจ้งเตือน เลือกคำอื่น` }
    }
    if (normalized.has(norm)) {
      const other = TRIGGER_LABELS[normalized.get(norm)] || normalized.get(norm)
      return { error: `「${phrase}」ใช้เป็นคำสั่ง「${other}」อยู่แล้ว — แต่ละคำสั่งต้องไม่ซ้ำกัน` }
    }
    normalized.set(norm, key)
  }
  return { ok: true }
}

function fillTemplate(template, vars = {}) {
  let out = String(template || '')
  for (const [key, value] of Object.entries(vars)) {
    out = out.split(`{${key}}`).join(value == null ? '' : String(value))
  }
  return out
}

function parseStoredTemplates(raw) {
  if (!raw || typeof raw !== 'string') return {}
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed
  } catch {
    return {}
  }
}

function mergeTemplates(stored = {}) {
  const merged = { ...DEFAULT_TEMPLATES }
  for (const key of Object.keys(DEFAULT_TEMPLATES)) {
    const custom = stored[key]
    if (typeof custom === 'string' && custom.trim()) {
      merged[key] = custom.trim()
    }
  }
  return merged
}

async function getLineCustomerBotSettings(poolOrClient, shopId) {
  const map = await getShopSettings(poolOrClient, shopId, [
    KEY_ENABLED,
    KEY_TEMPLATES,
    KEY_TRIGGERS,
    'line_use_own_bot',
  ])
  const usesOwnBot = shopUsesOwnBot(map)
  const stored = parseStoredTemplates(map[KEY_TEMPLATES])
  const templates = mergeTemplates(stored)
  const triggers = mergeTriggers(parseStoredTriggers(map[KEY_TRIGGERS]))
  const enabled = usesOwnBot && map[KEY_ENABLED] !== 'false'
  return {
    uses_own_bot: usesOwnBot,
    enabled,
    templates,
    triggers,
    defaults: { ...DEFAULT_TEMPLATES },
    default_triggers: { ...DEFAULT_TRIGGERS },
    template_meta: TEMPLATE_META,
    template_command_groups: TEMPLATE_COMMAND_GROUPS,
  }
}

async function isLineCustomerBotEnabled(poolOrClient, shopId) {
  const settings = await getLineCustomerBotSettings(poolOrClient, shopId)
  return Boolean(settings.enabled)
}

async function lineCustomerBotText(poolOrClient, shopId, key, vars = {}) {
  const settings = await getLineCustomerBotSettings(poolOrClient, shopId)
  const template = settings.templates[key] ?? DEFAULT_TEMPLATES[key] ?? ''
  return fillTemplate(template, vars)
}

async function setLineCustomerBotSettings(poolOrClient, shopId, partial, { shopSlug = '' } = {}) {
  const entries = {}
  if (typeof partial.enabled === 'boolean') {
    entries[KEY_ENABLED] = partial.enabled ? 'true' : 'false'
  }
  if (partial.templates && typeof partial.templates === 'object') {
    const map = await getShopSettings(poolOrClient, shopId, [KEY_TEMPLATES])
    const next = parseStoredTemplates(map[KEY_TEMPLATES])
    for (const [key, value] of Object.entries(partial.templates)) {
      if (!(key in DEFAULT_TEMPLATES)) continue
      if (value == null || String(value).trim() === '') {
        delete next[key]
        continue
      }
      const v = String(value).trim()
      if (v === DEFAULT_TEMPLATES[key]) delete next[key]
      else next[key] = v
    }
    entries[KEY_TEMPLATES] = Object.keys(next).length ? JSON.stringify(next) : ''
  }
  if (partial.triggers && typeof partial.triggers === 'object') {
    const map = await getShopSettings(poolOrClient, shopId, [KEY_TRIGGERS])
    const next = parseStoredTriggers(map[KEY_TRIGGERS])
    for (const key of TRIGGER_KEYS) {
      if (partial.triggers[key] == null) continue
      const v = String(partial.triggers[key]).trim()
      if (!v || v === DEFAULT_TRIGGERS[key]) delete next[key]
      else next[key] = v
    }
    const merged = mergeTriggers(next)
    const check = validateTriggers(merged, { shopSlug })
    if (check.error) {
      throw new LineCustomerBotValidationError(check.error)
    }
    entries[KEY_TRIGGERS] = Object.keys(next).length ? JSON.stringify(next) : ''
  }
  if (Object.keys(entries).length) {
    await setShopSettings(poolOrClient, shopId, entries)
  }
  return getLineCustomerBotSettings(poolOrClient, shopId)
}

module.exports = {
  DEFAULT_TEMPLATES,
  DEFAULT_TRIGGERS,
  TEMPLATE_META,
  TEMPLATE_COMMAND_GROUPS,
  getLineCustomerBotSettings,
  setLineCustomerBotSettings,
  isLineCustomerBotEnabled,
  lineCustomerBotText,
  fillTemplate,
  normalizeLineTriggerText,
  matchesLineTrigger,
  validateTriggers,
  LineCustomerBotValidationError,
}