const { getPool } = require('../db/pool')

const SETTING_KEY = 'admin_support_line_url'

function normalizeSupportLineUrl(raw) {
  return String(raw || '').trim()
}

function isValidSupportLineUrl(url) {
  const value = normalizeSupportLineUrl(url)
  if (!value) return true
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

async function getAdminSupportLineUrl(poolOrClient = getPool()) {
  const result = await poolOrClient.query(
    `SELECT setting_value FROM app_settings WHERE setting_key = $1 LIMIT 1`,
    [SETTING_KEY]
  )
  return normalizeSupportLineUrl(result.rows[0]?.setting_value)
}

async function setAdminSupportLineUrl(poolOrClient, rawUrl) {
  const url = normalizeSupportLineUrl(rawUrl)
  if (url && !isValidSupportLineUrl(url)) {
    const err = new Error('ลิงก์ LINE ไม่ถูกต้อง — ใช้ https://line.me/... หรือลิงก์เปิดแชท')
    err.status = 400
    throw err
  }
  await poolOrClient.query(
    `
      INSERT INTO app_settings (setting_key, setting_value)
      VALUES ($1, $2)
      ON CONFLICT (setting_key)
      DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = NOW()
    `,
    [SETTING_KEY, url]
  )
  return url
}

module.exports = {
  SETTING_KEY,
  normalizeSupportLineUrl,
  isValidSupportLineUrl,
  getAdminSupportLineUrl,
  setAdminSupportLineUrl,
}