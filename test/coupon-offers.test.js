const test = require('node:test')
const assert = require('node:assert/strict')
const { normalizeCouponOfferInput } = require('../src/utils/couponSettings')

test('coupon offers accept several types and days after redeem', () => {
  const offer = normalizeCouponOfferInput({
    name: 'ลด 20%',
    discount_percent: 20,
    required_points: 100,
    valid_days: 30,
  })
  assert.equal(offer.name, 'ลด 20%')
  assert.equal(offer.discountPercent, 20)
  assert.equal(offer.requiredPoints, 100)
  assert.equal(offer.validDays, 30)
  assert.equal(normalizeCouponOfferInput({
    name: 'ลด 50%',
    discount_percent: 50,
    required_points: 300,
  }).validDays, null)
})

test('coupon offers reject a missing name or bad days', () => {
  assert.throws(() => normalizeCouponOfferInput({
    name: '',
    discount_percent: 20,
    required_points: 100,
  }))
  assert.throws(() => normalizeCouponOfferInput({
    name: 'ลด 20%',
    discount_percent: 20,
    required_points: 100,
    valid_days: 0,
  }))
})
