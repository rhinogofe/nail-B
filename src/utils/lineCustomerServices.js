const { lineCustomerBotText, matchesLineTrigger } = require('./lineCustomerBotSettings')

function parseServicesMenuRequest(text, servicesTrigger = 'บริการ') {
  return matchesLineTrigger(text, servicesTrigger)
}

function formatDurationMin(minutes) {
  const total = Math.max(0, Math.round(Number(minutes) || 0))
  if (total < 60) return `${total} นาที`
  const hours = Math.floor(total / 60)
  const rest = total % 60
  if (rest === 0) return `${hours} ชม.`
  return `${hours} ชม. ${rest} นาที`
}

function formatServicePrice(price) {
  if (price == null || Number.isNaN(Number(price))) return 'ไม่ระบุราคา'
  return `฿${Number(price).toLocaleString('th-TH', { maximumFractionDigits: 0 })}`
}

async function loadBookableServicesForDate(pool, shopId, bookingDate) {
  const params = [shopId, bookingDate]
  const result = await pool.query(
    `
      SELECT
        n.id,
        n.option_name,
        n.price,
        n.duration_min,
        n.is_required
      FROM nailoption n
      LEFT JOIN service_categories c ON c.id = n.category_id AND c.shop_id = n.shop_id
      WHERE n.shop_id = $1
        AND n.is_active = true
        AND (c.id IS NULL OR c.is_active = true)
        AND (n.show_from_date IS NULL OR n.show_from_date <= $2)
        AND (n.show_to_date IS NULL OR n.show_to_date >= $2)
      ORDER BY COALESCE(c.sort_order, 9999) ASC, n.sort_order ASC, n.option_name ASC
    `,
    params
  )
  return result.rows
}

function buildLineServiceOffers(rows) {
  const offers = []
  for (const row of rows) {
    const name = String(row.option_name || '').trim() || '-'
    const req = row.is_required ? ' (บังคับ)' : ''
    const label = `${name}${req} · ${formatServicePrice(row.price)} · ${formatDurationMin(row.duration_min)}`
    offers.push({
      key: String(offers.length + 1),
      id: String(row.id),
      option_name: name,
      label,
    })
  }
  return offers
}

async function loadVisibleShopServices(pool, shopId) {
  const result = await pool.query(
    `
      SELECT
        n.option_name,
        n.price,
        n.duration_min
      FROM nailoption n
      LEFT JOIN service_categories c ON c.id = n.category_id AND c.shop_id = n.shop_id
      WHERE n.shop_id = $1
        AND n.is_active = true
        AND (c.id IS NULL OR c.is_active = true)
        AND (n.show_from_date IS NULL OR n.show_from_date <= (NOW() AT TIME ZONE 'Asia/Bangkok')::date)
        AND (n.show_to_date IS NULL OR n.show_to_date >= (NOW() AT TIME ZONE 'Asia/Bangkok')::date)
      ORDER BY COALESCE(c.sort_order, 9999) ASC, n.sort_order ASC, n.option_name ASC
    `,
    [shopId]
  )
  return result.rows
}

async function buildShopServicesMenuReply(pool, { shopId, shopName }) {
  const rows = await loadVisibleShopServices(pool, shopId)
  if (!rows.length) {
    return {
      ok: true,
      text: await lineCustomerBotText(pool, shopId, 'services_menu_empty', { shop: shopName }),
    }
  }

  const title = await lineCustomerBotText(pool, shopId, 'services_menu_title', { shop: shopName })
  const lines = [title, '']
  for (const row of rows) {
    const name = String(row.option_name || '').trim() || '-'
    lines.push(
      `• ${name}`,
      `  ${formatServicePrice(row.price)} · ${formatDurationMin(row.duration_min)}`,
      ''
    )
  }
  return { ok: true, text: lines.join('\n').trimEnd().slice(0, 4800) }
}

module.exports = {
  parseServicesMenuRequest,
  buildShopServicesMenuReply,
  loadBookableServicesForDate,
  buildLineServiceOffers,
  formatDurationMin,
  formatServicePrice,
}