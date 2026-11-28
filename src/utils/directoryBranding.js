const { parseBase64Image, saveUiImage, deleteUiImageFile, readUiImageFile, MIME_EXT } = require('./shopUiImages')
const { parseGoogleMapsLocation } = require('./googleMapEmbed')
const { enrichShopUsage } = require('./shopUsageLimit')

const DIRECTORY_FOLDER = 'directory'
const KEYS = {
  logo: 'directory_logo_filename',
  hero: 'directory_hero_filename',
}

function publicImagePath(kind, filename) {
  const safeKind = kind === 'logo' || kind === 'hero' ? kind : ''
  const safeName = String(filename || '').trim()
  if (!safeKind || !safeName) return ''
  return `/api/shops/directory-image/${safeKind}?v=${encodeURIComponent(safeName)}`
}

async function getSettingMap(pool, keys) {
  const result = await pool.query(
    `SELECT setting_key, setting_value FROM app_settings WHERE setting_key = ANY($1::text[])`,
    [keys]
  )
  return Object.fromEntries(result.rows.map((row) => [row.setting_key, row.setting_value]))
}

async function setSetting(pool, key, value) {
  await pool.query(
    `
      INSERT INTO app_settings (setting_key, setting_value)
      VALUES ($1, $2)
      ON CONFLICT (setting_key)
      DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = NOW()
    `,
    [key, String(value ?? '')]
  )
}

const provinceCache = new Map()

function provinceNameFromAddress(address = {}) {
  const province = String(address.province || '').trim()
  if (province) return province.replace(/^จังหวัด/, '').replace(/^จ\./, '').trim()
  const city = String(address.city || '').trim()
  if (city === 'กรุงเทพมหานคร' || city === 'Bangkok') return 'กรุงเทพมหานคร'
  return ''
}

async function provinceFromCoordinates(lat, lng) {
  const key = `${Number(lat).toFixed(3)},${Number(lng).toFixed(3)}`
  if (provinceCache.has(key)) return provinceCache.get(key)
  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&zoom=10&accept-language=th`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5000)
  try {
    const response = await fetch(url, {
      headers: {
        'User-Agent': 'nail-booking-directory/1.0',
        'Accept-Language': 'th',
      },
      signal: controller.signal,
    })
    if (!response.ok) return ''
    const data = await response.json()
    const province = provinceNameFromAddress(data.address)
    provinceCache.set(key, province)
    return province
  } catch {
    return ''
  } finally {
    clearTimeout(timer)
  }
}

function coordinatesFromMapUrls(mapUrl, embedUrl) {
  for (const raw of [mapUrl, embedUrl]) {
    const location = parseGoogleMapsLocation(raw)
    const lat = Number(location?.lat)
    const lng = Number(location?.lng)
    if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng }
  }
  return { lat: null, lng: null }
}

async function getDirectoryBranding(pool) {
  const map = await getSettingMap(pool, Object.values(KEYS))
  return {
    name: 'ค้นหาร้านเล็บ',
    logo_url: publicImagePath('logo', map[KEYS.logo]),
    hero_url: publicImagePath('hero', map[KEYS.hero]),
  }
}

async function saveDirectoryImage(pool, kind, imageData, imageMime) {
  const safeKind = kind === 'logo' || kind === 'hero' ? kind : ''
  if (!safeKind) return { error: 'kind ต้องเป็น logo หรือ hero', status: 400 }
  const parsed = parseBase64Image(imageData, imageMime)
  if (!parsed) return { error: 'ต้องส่งรูปภาพ', status: 400 }
  if (parsed.error) return { error: parsed.error, status: 400 }
  const map = await getSettingMap(pool, [KEYS[safeKind]])
  const previous = String(map[KEYS[safeKind]] || '').trim()
  const saved = await saveUiImage(DIRECTORY_FOLDER, safeKind, parsed.buffer, parsed.ext)
  await setSetting(pool, KEYS[safeKind], saved.filename)
  if (previous && previous !== saved.filename) {
    await deleteUiImageFile(DIRECTORY_FOLDER, safeKind, previous)
  }
  return { kind: safeKind, url: publicImagePath(safeKind, saved.filename) }
}

async function removeDirectoryImage(pool, kind) {
  const safeKind = kind === 'logo' || kind === 'hero' ? kind : ''
  if (!safeKind) return { error: 'kind ต้องเป็น logo หรือ hero', status: 400 }
  const map = await getSettingMap(pool, [KEYS[safeKind]])
  const filename = String(map[KEYS[safeKind]] || '').trim()
  if (filename) await deleteUiImageFile(DIRECTORY_FOLDER, safeKind, filename)
  await setSetting(pool, KEYS[safeKind], '')
  return { kind: safeKind, url: '' }
}

async function readDirectoryImage(pool, kind) {
  const safeKind = kind === 'logo' || kind === 'hero' ? kind : ''
  if (!safeKind) return null
  const map = await getSettingMap(pool, [KEYS[safeKind]])
  const filename = String(map[KEYS[safeKind]] || '').trim()
  if (!filename) return null
  const buffer = await readUiImageFile(DIRECTORY_FOLDER, safeKind, filename)
  if (!buffer) return null
  const ext = filename.split('.').pop()?.toLowerCase()
  const mime = Object.entries(MIME_EXT).find(([, value]) => value === ext)?.[0] || 'application/octet-stream'
  return { buffer, mime }
}

async function listDirectoryShops(pool) {
  const result = await pool.query(
    `
      SELECT
        s.id, s.slug, s.name, s.is_active, s.created_at, s.usage_limit_days, s.usage_started_at,
        MAX(CASE WHEN ss.setting_key = 'ui_shop_address_detail' THEN ss.setting_value END) AS address,
        MAX(CASE WHEN ss.setting_key = 'ui_logo_url' THEN ss.setting_value END) AS logo_url,
        MAX(CASE WHEN ss.setting_key = 'ui_hero_image_url' THEN ss.setting_value END) AS hero_url,
        MAX(CASE WHEN ss.setting_key = 'ui_shop_map_url' THEN ss.setting_value END) AS map_url,
        MAX(CASE WHEN ss.setting_key = 'ui_shop_map_embed_url' THEN ss.setting_value END) AS map_embed_url
      FROM shops s
      LEFT JOIN shop_settings ss
        ON ss.shop_id = s.id
       AND ss.setting_key IN (
         'ui_shop_address_detail', 'ui_logo_url', 'ui_hero_image_url', 'ui_shop_map_url', 'ui_shop_map_embed_url'
       )
      WHERE s.is_active = true
      GROUP BY s.id
      ORDER BY s.name ASC
    `
  )
  const shops = result.rows
    .map(enrichShopUsage)
    .filter((shop) => !shop.usage_expired)
    .map((shop) => {
      const coords = coordinatesFromMapUrls(shop.map_url, shop.map_embed_url)
      return {
        id: shop.id,
        slug: shop.slug,
        name: shop.name,
        address: String(shop.address || '').trim(),
        logo_url: String(shop.logo_url || '').trim(),
        hero_url: String(shop.hero_url || '').trim(),
        map_url: String(shop.map_url || '').trim(),
        lat: coords.lat,
        lng: coords.lng,
      }
    })
  await Promise.all(shops.map(async (shop) => {
    shop.province = shop.lat == null ? '' : await provinceFromCoordinates(shop.lat, shop.lng)
  }))
  return shops
}

module.exports = {
  coordinatesFromMapUrls,
  provinceNameFromAddress,
  getDirectoryBranding,
  saveDirectoryImage,
  removeDirectoryImage,
  readDirectoryImage,
  listDirectoryShops,
}
