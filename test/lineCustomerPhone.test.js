const { test } = require('node:test')
const assert = require('node:assert/strict')
const { parseCustomerPhoneFromText } = require('../src/utils/lineCustomerPhone')

test('parseCustomerPhoneFromText accepts Thai mobile formats', () => {
  assert.equal(parseCustomerPhoneFromText('0812345678'), '812345678')
  assert.equal(parseCustomerPhoneFromText('081-234-5678'), '812345678')
  assert.equal(parseCustomerPhoneFromText('+66812345678'), '812345678')
})

test('parseCustomerPhoneFromText rejects slug-like text', () => {
  assert.equal(parseCustomerPhoneFromText('copytest'), null)
  assert.equal(parseCustomerPhoneFromText('/mystore/bookings'), null)
})