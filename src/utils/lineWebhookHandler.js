const { getPool } = require('../db/pool')
const { setLinePushSettings, getLinePushSettings } = require('./linePushSettings')
const { isCentralLineBotEnabled, getCentralLineBotCredentials } = require('./lineBotMode')
const { replyLineMessage, replyLineMessages } = require('./lineReply')

const { isShopSlugFormat, normalizeShopSlugParam } = require('./shopSlug')
const { parseCustomerPhoneFromText, buildCustomerBookingsReply } = require('./lineCustomerPhone')
const { parseServicesMenuRequest, buildShopServicesMenuReply } = require('./lineCustomerServices')
const {
  handleLineCustomerBookingMessage,
  handleLineBookingSlipImage,
  parseBookingMenuRequest,
} = require('./lineCustomerBooking')
const {
  isLineCustomerBotEnabled,
  lineCustomerBotText,
  getLineCustomerBotSettings,
} = require('./lineCustomerBotSettings')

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

async function linkShopPushTarget(pool, shop, pushToId, accessToken, replyToken, { reply = true } = {}) {
  const existing = await getLinePushSettings(pool, shop.id, { includeToken: true })
  await setLinePushSettings(pool, shop.id, { pushToId })
  console.log(`lineWebhook: linked shop "${shop.slug}" → ${pushToId}`)

  const enabledNow = existing.pushEnabledFlag
  const linkNote = enabledNow
    ? 'เมื่อลูกค้าจองคิว จะแจ้งเตือนที่นี่อัตโนมัติ'
    : 'แจ้งเตือนยังปิดอยู่ — แอดมินหลักต้องเปิดให้ก่อนจึงจะส่งเมื่อมีคิวจอง'

  if (reply && replyToken && accessToken) {
    const text = await lineCustomerBotText(pool, shop.id, 'notify_link_success', {
      shop: shop.name,
      slug: shop.slug,
      pushToId,
      linkNote,
    })
    const replyResult = await replyLineMessage({
      channelAccessToken: accessToken,
      replyToken,
      text,
    }).catch((err) => ({ ok: false, error: err.message }))
    if (!replyResult?.ok) {
      console.error('lineWebhook reply failed:', replyResult?.status, replyResult?.error)
    }
  } else if (reply && replyToken && !accessToken) {
    console.error('lineWebhook: linked OK but no access token to reply')
  }
}

async function handleLineWebhookEvent(event, { shop: shopFromRoute = null } = {}) {
  if (event.type !== 'message') {
    return
  }

  const replyToken = event.replyToken
  const pool = getPool()

  if (shopFromRoute && event.message?.type === 'image') {
    const lineUserId = event.source?.type === 'user' ? event.source.userId : null
    if (lineUserId && replyToken) {
      const accessToken = await resolveAccessToken(pool, shopFromRoute.id)
      const slipResult = await handleLineBookingSlipImage(pool, {
        shopId: shopFromRoute.id,
        lineUserId,
      })
      if (slipResult?.text && accessToken) {
        await replyLineMessage({
          channelAccessToken: accessToken,
          replyToken,
          text: slipResult.text,
        }).catch(() => null)
      }
    }
    return
  }

  if (event.message?.type !== 'text') {
    return
  }

  const text = event.message.text
  const pushToId = getPushToIdFromSource(event.source)
  if (!pushToId) return

  if (shopFromRoute) {
    const accessToken = await resolveAccessToken(pool, shopFromRoute.id)
    const lineUserId = event.source?.type === 'user' ? event.source.userId : null
    const customerBotOn = await isLineCustomerBotEnabled(pool, shopFromRoute.id)
    const customerBotSettings = customerBotOn
      ? await getLineCustomerBotSettings(pool, shopFromRoute.id)
      : null
    const triggers = customerBotSettings?.triggers || {}

    if (!customerBotOn) {
      return
    }

    if (lineUserId) {
      let bookingResult
      try {
        bookingResult = await handleLineCustomerBookingMessage(pool, {
          shopId: shopFromRoute.id,
          shopName: shopFromRoute.name,
          lineUserId,
          text,
        })
      } catch (err) {
        console.error(`lineWebhook booking handler error shop=${shopFromRoute.slug}:`, err.message)
        if (parseBookingMenuRequest(text, triggers.book) && replyToken && accessToken) {
          const errText = await lineCustomerBotText(pool, shopFromRoute.id, 'booking_error')
          await replyLineMessage({
            channelAccessToken: accessToken,
            replyToken,
            text: errText,
          }).catch(() => null)
        }
        return
      }
      if (bookingResult) {
        if (!accessToken) {
          console.error(
            `lineWebhook: booking reply skipped — no access token shop=${shopFromRoute.slug} (ตั้ง Token ในแอดมิน + Premium/บอทร้านเอง)`
          )
        } else if (!replyToken) {
          console.error(`lineWebhook: booking reply skipped — no replyToken shop=${shopFromRoute.slug}`)
        } else {
          const payload = bookingResult.messages?.length
            ? { messages: bookingResult.messages }
            : bookingResult.text
              ? { text: bookingResult.text }
              : null
          if (payload?.messages) {
            await replyLineMessages({
              channelAccessToken: accessToken,
              replyToken,
              messages: payload.messages,
            }).catch((err) => {
              console.error('lineWebhook booking reply failed:', err.message)
            })
          } else if (payload?.text) {
            await replyLineMessage({
              channelAccessToken: accessToken,
              replyToken,
              text: payload.text,
            }).catch((err) => {
              console.error('lineWebhook booking reply failed:', err.message)
            })
          }
        }
        return
      }
    }

    if (!lineUserId && parseBookingMenuRequest(text, triggers.book) && replyToken && accessToken) {
      const groupText = await lineCustomerBotText(pool, shopFromRoute.id, 'booking_group_only')
      await replyLineMessage({
        channelAccessToken: accessToken,
        replyToken,
        text: groupText,
      }).catch(() => null)
      return
    }

    const phoneDigits = parseCustomerPhoneFromText(text)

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

    if (parseServicesMenuRequest(text, triggers.services)) {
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
      return
    }

    await linkShopPushTarget(pool, shopFromRoute, pushToId, accessToken, replyToken)
    return
  }

  const helpText = `สวัสดีครับ 👋\n\nพิมพ์ slug ร้านของคุณเพื่อผูกรับแจ้งเตือนคิวจอง\n\nตัวอย่าง:\ncopytest\n/copytest/bookings\n\nslug ดูได้ที่แอดมิน → ร้าน / สาขา`
  const centralToken = isCentralLineBotEnabled() ? getCentralLineBotCredentials().channelAccessToken : ''

  if (parseBookingMenuRequest(text) && replyToken && centralToken) {
    await replyLineMessage({
      channelAccessToken: centralToken,
      replyToken,
      text:
        'จองคิวผ่าน LINE ทำที่ OA ร้านโดยตรง (add เพื่อนสาขา) แล้วพิมพ์ จอง\n\nบอทกลางใช้สำหรับทีมร้านส่ง slug รับแจ้งจองเท่านั้น',
    }).catch(() => null)
    return
  }

  const slug = extractSlugFromMessage(text)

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
