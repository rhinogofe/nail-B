/** Tab keys a branch admin can land on. `features` stays last and is not stored here. */
const ADMIN_TAB_ORDER_DEFAULT = [
  'bookings',
  'calendar',
  'revenue',
  'services',
  'staff',
  'membership',
  'prizes',
  'settings',
  'ui',
  'blocks',
  'reviews',
  'renewal',
  'manual',
  'users',
]

const ADMIN_TAB_ORDER_KEY = 'admin_tab_order'
const ADMIN_TAB_ORDER_DEFAULT_KEY = 'admin_tab_order_default'

function normalizeAdminTabOrder(raw) {
  const known = new Set(ADMIN_TAB_ORDER_DEFAULT)
  const parts = Array.isArray(raw) ? raw : String(raw || '').split(',')
  const out = []
  const seen = new Set()
  for (const part of parts) {
    const key = String(part || '').trim()
    if (!known.has(key) || seen.has(key)) continue
    seen.add(key)
    out.push(key)
  }
  for (const key of ADMIN_TAB_ORDER_DEFAULT) {
    if (!seen.has(key)) out.push(key)
  }
  return out
}

module.exports = {
  ADMIN_TAB_ORDER_DEFAULT,
  ADMIN_TAB_ORDER_KEY,
  ADMIN_TAB_ORDER_DEFAULT_KEY,
  normalizeAdminTabOrder,
}
