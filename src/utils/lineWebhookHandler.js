const { getPool } = require('../db/pool')
const { setLinePushSettings, getLinePushSettings } = require('./linePushSettings')
const { isCentralLineBotEnabled, getCentralLineBotCredentials } = require('./lineBotMode')
const { replyLineMessage } = require('./lineReply')

const { isShopSlugFormat, normalizeShopSlugParam } = require('./shopSlug')
const { parseCustomerPhoneFromText, buildCustomerBookingsReply } = require('./lineCustomerPhone')
const { parseServicesMenuRequest, buildShopServicesMenuReply } = require('./lineCustomerServices')

function extractSlugFromMessage(text) {
  if (!text || typeof text !== 'string') return null
  const trimmed = text.trim()

  const urlMatch = trimmed.match(/https?:\/\/[^\s/]+\/([^\s/?#]+)(?:\/|$)/i)
  if (urlMatch) {
    const slug = normalizeShopSlugParam(urlMatch[1])
    if (isShopSlugFormat(slug)) return slug
  }

  const pathMatch = trimmed.match(/^\/([^\s/?#]+)(?:\/bookings)?\/?$/i)
  if (pathMatch) {
    const slug = normalizeShopSlugParam(pathMatch[1])
    if (isShopSlugFormat(slug)) return slug
  }

  const bare = normalizeShopSlugParam(trimmed)
  if (isShopSlugFormat(bare)) return bare

  return null
}

function getPushToIdFromSource(source) {
  if (!source) return null
  if (source.type === 'user' && source.userId) return source.userId
  if (source.type === 'group' && source.groupId) return source.groupId
  if (source.type === 'room' && source.roomId) return source.roomId
  return null
}

async function resolveAccessToken(pool, shopId) {
  const settings = await getLinePushSettings(pool, shopId, { includeToken: true })
  return settings.channelAccessToken || ''
}

async function lookupShopBySlug(pool, slug) {
  const result = await pool.query(
    `SELECT id, slug, name FROM shops WHERE slug = $1 AND is_active = true LIMIT 1`,
    [slug]
  )
  return result.rows[0] || null
}

async function linkShopPushTarget(pool, shop, pushToId, accessToken, replyToken) {
  const existing = await getLinePushSettings(pool, shop.id, { includeToken: true })
  await setLinePushSettings(pool, shop.id, { pushToId })
  console.log(`lineWebhook: linked shop "${shop.slug}" → ${pushToId}`)

  const destLabel = 'LINE นี้'
  const enabledNow = existing.pushEnabledFlag
  const linkNote = enabledNow
    ? 'เมื่อลูกค้าจองคิว จะแจ้งเตือนที่นี่อัตโนมัติ'
    : 'แจ้งเตือนยังปิดอยู่ — แอดมินหลักต้องเปิดให้ก่อนจึงจะส่งเมื่อมีคิวจอง'

  if (replyToken && accessToken) {
    const reply = await replyLineMessage({
      channelAccessToken: accessToken,
      replyToken,
      text: `✅ ผูกรับแจ้งเตือนแล้ว\n\nร้าน: ${shop.name}\nslug: ${shop.slug}\nส่งไปที่: ${destLabel}\nID: ${pushToId}\n\n${linkNote}`,
    }).catch((err) => ({ ok: false, error: err.message }))
    if (!reply?.ok) {
      console.error('lineWebhook reply failed:', reply?.status, reply?.error)
    }
  } else if (replyToken && !accessToken) {
    console.error('lineWebhook: linked OK but no access token to reply')
  }
}

async function handleLineWebhookEvent(event, { shop: shopFromRoute = null } = {}) {
  if (event.type !== 'message' || event.message?.type !== 'text') {
    return
  }

  const replyToken = event.replyToken
  const text = event.message.text
  const pushToId = getPushToIdFromSource(event.source)
  if (!pushToId) return

  const pool = getPool()

  if (shopFromRoute) {
    const accessToken = await resolveAccessToken(pool, shopFromRoute.id)
    const phoneDigits = parseCustomerPhoneFromText(text)
    const lineUserId = event.source?.type === 'user' ? event.source.userId : null

    if (phoneDigits && lineUserId) {
      const result = await buildCustomerBookingsReply(pool, {
        shopId: shopFromRoute.id,
        shopName: shopFromRoute.name,
        phoneDigits,
        lineUserId,
      })
      if (replyToken && accessToken && result.text) {
        await replyLineMessage({
          channelAccessToken: accessToken,
          replyToken,
          text: result.text,
        }).catch((err) => {
          console.error('lineWebhook customer phone reply failed:', err.message)
        })
      }
      return
    }

    if (parseServicesMenuRequest(text)) {
      const result = await buildShopServicesMenuReply(pool, {
        shopId: shopFromRoute.id,
        shopName: shopFromRoute.name,
      })
      if (replyToken && accessToken && result.text) {
        await replyLineMessage({
          channelAccessToken: accessToken,
          replyToken,
          text: result.text,
        }).catch((err) => {
          console.error('lineWebhook services menu reply failed:', err.message)
        })
      }
      return
    }

    const slugFromText = extractSlugFromMessage(text)
    const routeSlug = normalizeShopSlugParam(shopFromRoute.slug)
    if (!slugFromText) {
      return
    }
    if (slugFromText !== routeSlug) {
      if (replyToken && accessToken) {
        await replyLineMessage({
          channelAccessToken: accessToken,
          replyToken,
          text: `slug ไม่ตรงกับ OA สาขานี้\n\nส่ง slug ของสาขานี้เท่านั้น เช่น\n${routeSlug}\n/${routeSlug}/bookings\n\nทีมร้านใช้เพื่อผูกรับแจ้งคิวจอง · ลูกค้าดูคิวให้ส่งเบอร์ที่ใช้ล็อกอิน`,
        }).catch(() => null)
      }
      return
    }

    await linkShopPushTarget(pool, shopFromRoute, pushToId, accessToken, replyToken)
    return
  }

  const helpText = `สวัสดีครับ 👋\n\nพิมพ์ slug ร้านของคุณเพื่อผูกรับแจ้งเตือนคิวจอง\n\nตัวอย่าง:\ncopytest\n/copytest/bookings\n\nslug ดูได้ที่แอดมิน → ร้าน / สาขา`

  const slug = extractSlugFromMessage(text)
  const centralToken = isCentralLineBotEnabled() ? getCentralLineBotCredentials().channelAccessToken : ''

  if (!slug) {
    if (replyToken && centralToken) {
      await replyLineMessage({ channelAccessToken: centralToken, replyToken, text: helpText }).catch(() => null)
    }
    return
  }

  const shop = await lookupShopBySlug(pool, slug)
  const accessToken = shop ? await resolveAccessToken(pool, shop.id) : centralToken
  if (!shop) {
    if (replyToken && accessToken) {
      await replyLineMessage({
        channelAccessToken: accessToken,
        replyToken,
        text: `ไม่พบร้าน slug "${slug}"\n\nตรวจสอบ slug ในแอดมิน → ร้าน / สาขา แล้วลองใหม่`,
      }).catch(() => null)
    }
    return
  }

  await linkShopPushTarget(pool, shop, pushToId, accessToken, replyToken)
}

async function handleLineWebhookPayload(payload, { shop = null } = {}) {
  const events = payload?.events
  if (!Array.isArray(events) || !events.length) return

  await Promise.all(events.map((event) => handleLineWebhookEvent(event, { shop }).catch((err) => {
    console.error('lineWebhook event:', err.message)
  })))
}

module.exports = {
  extractSlugFromMessage,
  getPushToIdFromSource,
  handleLineWebhookPayload,
}
