const extraPrecision = /(\.\d{3})(\d+)(?=[Zz+-]|$)/

export function parseLogTimestamp(timestamp = '') {
  const value = timestamp.trim()
  const fraction = extraPrecision.exec(value)
  // WebKit can round extra digits into the next millisecond.
  const milliseconds = Date.parse(fraction ? value.replace(fraction[0], fraction[1]) : value)
  const subMillisecondNanos = fraction && Number.isFinite(milliseconds)
    ? Number(fraction[2].slice(0, 6).padEnd(6, '0'))
    : 0

  return {
    milliseconds,
    subMillisecondNanos
  }
}
