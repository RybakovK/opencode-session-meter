function createAlerts(options) {
  const previous = new Map()
  const seen = new Set()

  const keyOf = (session) => `${session.server}/${session.id}`

  return {
    observe(session, percent, enabled) {
      if (percent === undefined) return

      const key = keyOf(session)
      const last = previous.get(key)
      previous.set(key, percent)
      if (last === undefined || !enabled) return

      const level =
        percent >= options.dangerPercent && last < options.dangerPercent
          ? "danger"
          : percent >= options.warnPercent && last < options.warnPercent
            ? "warning"
            : undefined
      if (!level) return

      const mark = `${key}/${level}`
      if (seen.has(mark)) return
      seen.add(mark)
      options.deliver(session, level, percent)
    },
    reset() {
      previous.clear()
      seen.clear()
    },
  }
}

module.exports = { createAlerts }
