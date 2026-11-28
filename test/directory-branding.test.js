const test = require('node:test')
const assert = require('node:assert/strict')
const { coordinatesFromMapUrls, provinceNameFromAddress } = require('../src/utils/directoryBranding')

test('directory coordinates come from a maps pin url', () => {
  const coords = coordinatesFromMapUrls(
    'https://www.google.com/maps/place/Nail/@13.756331,100.501765,17z',
    ''
  )
  assert.equal(coords.lat, 13.756331)
  assert.equal(coords.lng, 100.501765)
})

test('province name comes from the map address', () => {
  assert.equal(provinceNameFromAddress({ province: 'จังหวัดเชียงใหม่' }), 'เชียงใหม่')
  assert.equal(provinceNameFromAddress({ city: 'กรุงเทพมหานคร' }), 'กรุงเทพมหานคร')
  assert.equal(provinceNameFromAddress({ city: 'ตำบลปากน้ำ' }), '')
})

test('directory coordinates stay empty when the map link has no pin', () => {
  const coords = coordinatesFromMapUrls('https://example.com/shop', '')
  assert.equal(coords.lat, null)
  assert.equal(coords.lng, null)
})
