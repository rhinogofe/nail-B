const { getLinePushSettings } = require('./linePushSettings')
const { pushLineMessage } = require('./linePush')
const { getShopLineUserIdForCustomer } = require('./lineCustomerPhone')

async function pushLineToLinkedCustomer(poolOrClient, shopId, userId, text) {
  const body = String(text || '').trim()
  if (!body) return { ok: false, skipped: true, reason: 'empty' }

  const settings = await getLinePushSettings(poolOrClient, shopId, { includeToken: true })
  if (!settings.uses_own_bot || !settings.channelAccessToken) {
    return { ok: false, skipped: true, reason: 'no_own_bot' }
  }

  const lineUserId = await getShopLineUserIdForCustomer(poolOrClient, shopId, userId)
  if (!lineUserId) return { ok: false, skipped: true, reason: 'not_linked' }

  return pushLineMessage({
    channelAccessToken: settings.channelAccessToken,
    toId: lineUserId,
    text: body,
  })
}

module.exports = { pushLineToLinkedCustomer }