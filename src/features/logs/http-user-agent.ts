const USER_AGENT_MAX_LENGTH = 39
const BROWSER_PARSE_MAX_LENGTH = 1024
const PREVIEW_CACHE_LIMIT = 256
const previews = new Map<string, string>()

// Browsers that carry Chrome or Firefox compatibility tokens take precedence.
const browsers = [
  ['Edge', 'Edg(?:e|A|iOS)?'],
  ['Opera', 'OPR|OPT'],
  ['Samsung Internet', 'SamsungBrowser'],
  ['Vivaldi', 'Vivaldi'],
  ['Brave', 'Brave'],
  ['Yandex Browser', 'YaBrowser'],
  ['Headless Chrome', 'HeadlessChrome'],
  ['Electron', 'Electron'],
  ['Chromium', 'Chromium'],
  ['Chrome', 'Chrome|CriOS'],
  ['SeaMonkey', 'SeaMonkey'],
  ['Waterfox', 'Waterfox'],
  ['Firefox', 'Firefox|FxiOS']
].map(([name, product]) => ({
  name,
  product: new RegExp(String.raw`(?:^|\s)(?:${product})/(\S+)`, 'i')
}))

const nonBrowserClient = /;\s*wv[;)]|\(compatible;|(?:^|[\s(;])[\w.-]*(?:bot|crawler|spider)\//i
const browserVersion = /^\d+(?:\.\d+)*(?:[ab]\d+)?$/i
const safariVersion = /(?:^|\s)Version\/(\d+(?:\.\d+)*)(?:\s+Mobile\/\w+)?\s+Safari\/\d/i

function browserLabel(value: string) {
  if (nonBrowserClient.test(value)) {
    return
  }

  for (const { name, product } of browsers) {
    const version = product.exec(value)?.[1]
    if (version) {
      return browserVersion.test(version) ? `${name} ${version}` : undefined
    }
  }

  const version = safariVersion.exec(value)?.[1]
  if (version) {
    return `Safari ${version}`
  }
}

function truncateUserAgent(value: string) {
  if (value.length <= USER_AGENT_MAX_LENGTH) {
    return value
  }

  const prefixLimit = USER_AGENT_MAX_LENGTH * 2
  const characters = Array.from(value.slice(0, prefixLimit))
  if (value.length <= prefixLimit && characters.length <= USER_AGENT_MAX_LENGTH) {
    return value
  }

  return characters.slice(0, USER_AGENT_MAX_LENGTH - 1).join('') + '…'
}

export function previewHttpUserAgent(value: string) {
  if (value.length > BROWSER_PARSE_MAX_LENGTH) {
    return truncateUserAgent(value)
  }

  let preview = previews.get(value)
  if (preview === undefined) {
    preview = truncateUserAgent(browserLabel(value) ?? value)
    if (previews.size === PREVIEW_CACHE_LIMIT) {
      previews.clear()
    }

    previews.set(value, preview)
  }

  return preview
}
