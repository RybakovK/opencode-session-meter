const DIAGNOSTIC_DELAY_MS = 5000

function createDiagnostics(options = {}) {
  const delay = options.delayMs ?? DIAGNOSTIC_DELAY_MS

  let since
  let latest

  return {
    observe(waiting, progress, at) {
      if (!waiting) {
        since = undefined
        return
      }
      since ??= at
      latest = progress
    },
    hint(at) {
      if (since === undefined || !latest) return undefined
      if (at - since < delay) return undefined

      const { counters, error } = latest
      const counts = `bridge ${counters.bridge} · stream ${counters.client} · store ${counters.store} · http ${counters.http}`
      return error ? `${counts} · ${error}` : counts
    },
  }
}

module.exports = { DIAGNOSTIC_DELAY_MS, createDiagnostics }
