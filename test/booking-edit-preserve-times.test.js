const test = require('node:test')
const assert = require('node:assert/strict')
const { applyServiceDurationToSlot } = require('../src/utils/bookingServiceDuration')
const { normalizeSlotInput } = require('../src/utils/bookingSlotTimes')

function sameOptionIds(a, b) {
  const left = [...new Set((a || []).map(String))].sort()
  const right = [...new Set((b || []).map(String))].sort()
  return left.length === right.length && left.every((id, i) => id === right[i])
}

function shouldPreserveExistingTimes({
  dateChanged,
  startUnchanged,
  endUnchanged,
  wantsShorten,
  optionsUnchanged,
}) {
  return !dateChanged && startUnchanged && endUnchanged && !wantsShorten && optionsUnchanged
}

test('แก้ยอดอย่างเดียว (บริการเดิม ไม่ย้ายเวลา) → preserve times', () => {
  assert.equal(
    shouldPreserveExistingTimes({
      dateChanged: false,
      startUnchanged: true,
      endUnchanged: true,
      wantsShorten: false,
      optionsUnchanged: true,
    }),
    true
  )
  assert.equal(sameOptionIds(['a', 'b'], ['b', 'a']), true)
})

test('เปลี่ยนบริการ → ไม่ preserve ต้อง finalize ใหม่', () => {
  assert.equal(sameOptionIds(['a'], ['a', 'b']), false)
  assert.equal(
    shouldPreserveExistingTimes({
      dateChanged: false,
      startUnchanged: true,
      endUnchanged: true,
      wantsShorten: false,
      optionsUnchanged: false,
    }),
    false
  )
})

test('คง end เดิมเป็นฐานแล้วรวมบริการสั้นกว่า → เวลาไม่หด', () => {
  const base = normalizeSlotInput(
    { start_hour: 10, start_minute: 30, end_hour: 11, end_minute: 30 },
    2
  )
  const slot = applyServiceDurationToSlot(base, 50, 2)
  assert.ok(slot)
  assert.equal(slot.endHour, 11)
  assert.equal(slot.endMinute, 30)
})

test('ถ้าไม่ส่ง end แล้วใช้สล็อตร้าน 2 ชม. → จบที่ชั่วโมงเต็ม 12:00 (บั๊กเดิมที่ทำให้ 10:30–11:30 เพี้ยน)', () => {
  const withoutEnd = normalizeSlotInput(
    { start_hour: 10, start_minute: 30 },
    2
  )
  // startHour+slotHours และ endMinute=0 → 10:30 กลายเป็น 12:00 ไม่ใช่ 11:30
  assert.equal(withoutEnd.endHour, 12)
  assert.equal(withoutEnd.endMinute, 0)
})
