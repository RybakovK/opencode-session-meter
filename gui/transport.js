const { defaultTimers } = require("./timers")

const POLL_INTERVAL_MS = 1000
const POLL_TIMEOUT_MS = 5000

function createTranscriptPoller(options) {
  const interval = options.intervalMs ?? POLL_INTERVAL_MS
  const timeout = options.timeoutMs ?? POLL_TIMEOUT_MS
  const timers = options.timers ?? defaultTimers

  let stopped = false
  let inFlight = false
  let lastAt = Number.NEGATIVE_INFINITY
  let answered = false
  let error
  const controllers = new Set()
  const cancelTimers = new Set()

  const snapshot = () => ({ answered, error })

  return {
    poll(now) {
      if (stopped || inFlight || now - lastAt < interval) return

      lastAt = now
      inFlight = true

      const controller = new AbortController()
      controllers.add(controller)

      let cancelTimeout
      const deadline = new Promise((_, reject) => {
        cancelTimeout = timers.timeout(timeout, () => {
          controller.abort()
          reject(new Error(`transcript timed out after ${timeout}ms`))
        })
        cancelTimers.add(cancelTimeout)
      })

      let request
      try {
        request = Promise.resolve(options.source(options.sessionID, controller.signal))
      } catch (cause) {
        request = Promise.reject(cause)
      }

      Promise.race([request, deadline])
        .then((message) => {
          if (stopped) return
          error = undefined
          if (!message) return
          answered = true
          options.onLength(message)
        })
        .catch((cause) => {
          if (stopped) return
          error = cause instanceof Error ? cause.message : String(cause)
        })
        .finally(() => {
          cancelTimeout?.()
          cancelTimers.delete(cancelTimeout)
          controllers.delete(controller)
          inFlight = false
          if (!stopped) options.onState?.(snapshot())
        })
    },
    stop() {
      stopped = true
      for (const cancel of cancelTimers) cancel()
      cancelTimers.clear()
      for (const controller of controllers) controller.abort()
      controllers.clear()
    },
  }
}

module.exports = { POLL_INTERVAL_MS, POLL_TIMEOUT_MS, createTranscriptPoller }
