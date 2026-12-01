const test = require('node:test')
const assert = require('node:assert/strict')
const { parseAllowedOrigins, isAllowedOrigin } = require('../src/config/cors')

test('local FRONTEND_URL also allows nearby Vite ports', () => {
  const prev = process.env.FRONTEND_URL
  process.env.FRONTEND_URL = 'http://localhost:5174'
  try {
    const allowed = parseAllowedOrigins()
    assert.equal(isAllowedOrigin('http://localhost:5174', allowed), true)
    assert.equal(isAllowedOrigin('http://localhost:5173', allowed), true)
    assert.equal(isAllowedOrigin('http://127.0.0.1:5173', allowed), true)
    assert.equal(isAllowedOrigin('https://evil.example', allowed), false)
  } finally {
    if (prev == null) delete process.env.FRONTEND_URL
    else process.env.FRONTEND_URL = prev
  }
})
