const { test } = require('node:test')
const assert = require('node:assert/strict')
const {
  fillTemplate,
  DEFAULT_TEMPLATES,
  matchesLineTrigger,
} = require('../src/utils/lineCustomerBotSettings')

test('fillTemplate replaces placeholders', () => {
  const out = fillTemplate('จองที่ {shop} — {shop}', { shop: 'ร้าน A' })
  assert.equal(out, 'จองที่ ร้าน A — ร้าน A')
})

test('default templates include booking_start placeholder', () => {
  assert.match(DEFAULT_TEMPLATES.booking_start, /\{shop\}/)
})

test('matchesLineTrigger exact match with whitespace trim', () => {
  assert.equal(matchesLineTrigger(' จองดู ', 'จองดู'), true)
  assert.equal(matchesLineTrigger('จองดูคิว', 'จองดู'), false)
})
