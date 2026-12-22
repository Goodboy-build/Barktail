import { expect, test } from 'vitest'

import { previewHttpUserAgent } from '../http-user-agent'

const chrome = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36'
const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) '

test.each([
  ['Chrome 143.0.0.0', chrome],
  ['Edge 143.0.3650.80', chrome + ' Edg/143.0.3650.80'],
  ['Edge 143.0.3650.80', chrome + ' EdgA/143.0.3650.80'],
  ['Edge 143.0.3650.80', iphone + 'EdgiOS/143.0.3650.80 Mobile/15E148 Safari/605.1.15'],
  ['Opera 124.0.5705.42', chrome + ' OPR/124.0.5705.42'],
  ['Samsung Internet 28.0', chrome + ' SamsungBrowser/28.0'],
  ['Headless Chrome 143.0.0.0', chrome.replace('Chrome/', 'HeadlessChrome/')],
  ['Firefox 145.0', 'Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0'],
  ['Firefox 145.2', iphone + 'FxiOS/145.2 Mobile/15E148 Safari/605.1.15'],
  ['Chrome 143.0.7499.121', iphone + 'CriOS/143.0.7499.121 Mobile/15E148 Safari/605.1.15'],
  ['Safari 26.1', iphone + 'Version/26.1 Mobile/15E148 Safari/605.1.15'],
  ['Safari 26.1.1', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1.1 Safari/605.1.15']
])('uses the reported browser and version %s', (label, userAgent) => {
  expect(previewHttpUserAgent(userAgent)).toBe(label)
})

test.each([
  'curl/8.14.1',
  'CustomChrome/143.0.0.0',
  'Safari/605.1.15',
  chrome + ' (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  chrome + ' Edg/unknown',
  'Mozilla/5.0 (Linux; Android 15; K; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36'
])('keeps an original preview for %s', (userAgent) => {
  expect(previewHttpUserAgent(userAgent)).toBe(userAgent.length <= 39 ? userAgent : userAgent.slice(0, 38) + '…')
})
