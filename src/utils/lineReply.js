async function replyLineMessages({ channelAccessToken, replyToken, messages }) {
  if (!channelAccessToken || !replyToken) {
    return { ok: false, skipped: true, reason: 'missing_config' }
  }
  const list = (messages || []).filter(Boolean).slice(0, 5)
  if (!list.length) {
    return { ok: false, skipped: true, reason: 'empty' }
  }

  const res = await fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${channelAccessToken}`,
    },
    body: JSON.stringify({ replyToken, messages: list }),
  })

  if (!res.ok) {
    const body = await res.text().catch(() => '')
    return { ok: false, status: res.status, error: body || res.statusText }
  }

  return { ok: true }
}

async function replyLineMessage({ channelAccessToken, replyToken, text }) {
  if (!text) {
    return { ok: false, skipped: true, reason: 'missing_config' }
  }
  return replyLineMessages({
    channelAccessToken,
    replyToken,
    messages: [{ type: 'text', text: String(text).slice(0, 5000) }],
  })
}

module.exports = { replyLineMessage, replyLineMessages }
