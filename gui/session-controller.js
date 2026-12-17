const { createTranscriptPoller, POLL_INTERVAL_MS, POLL_TIMEOUT_MS } = require("./transport")
const { defaultTimers } = require("./timers")

const CONTROLLER_TICK_MS = 500
const SOURCE_TTL_MS = 10_000

function createSessionController(options) {
  const now = options.now ?? Date.now
  const timers = options.timers ?? defaultTimers
  const counters = { bridge: 0, client: 0, store: 0, http: 0 }
  const controllers = new Set()

  let polled = false
  let error
  let started = false
  let stopTimer
  let source
  let sourceAt = 0

  let published = ""
  const push = () => {
    const next = { counters: { ...counters }, polled, error }
    const key = `${counters.bridge}/${counters.client}/${counters.store}/${counters.http}|${polled}|${error ?? ""}`
    if (key === published) return
    published = key
    options.onState?.(next)
  }

  const poller = createTranscriptPoller({
    sessionID: options.sessionID,
    source: options.source,
    intervalMs: options.pollIntervalMs ?? POLL_INTERVAL_MS,
    timeoutMs: options.pollTimeoutMs ?? POLL_TIMEOUT_MS,
    timers,
    onLength(message) {
      counters.http += 1
      options.sampler.total(message.id, message.chars)
    },
    onState(snapshot) {
      polled = snapshot.answered
      error = snapshot.error
      push()
    },
  })

  // Two event streams can deliver the same deltas. The first one that reports
  // wins, so the sampler never counts a delta twice.
  const accept = (chars, from) => {
    const at = now()
    // A source that stopped delivering may be replaced after a grace window.
    if (source !== from) {
      if (source && at - sourceAt <= SOURCE_TTL_MS) return
      source = from
    }
    sourceAt = at
    counters[from] += 1
    options.sampler.delta(chars)
  }

  const tick = () => {
    const at = now()
    options.onTick?.(at)

    const probe = options.probe()
    options.sampler.tick(probe.running)

    if (probe.streaming && !polled) {
      counters.store += 1
      options.sampler.total(probe.streaming.id, probe.streaming.chars)
    }

    if (probe.running) poller.poll(at)
    push()
  }

  return {
    start() {
      if (started) return
      started = true

      const controller = new AbortController()
      controllers.add(controller)
      options.bridge.subscribe((chars) => accept(chars, "bridge"), controller.signal)
      options.client.subscribe((chars) => accept(chars, "client"), controller.signal)

      stopTimer = timers.every(options.tickMs ?? CONTROLLER_TICK_MS, tick)
      push()
    },
    stop() {
      started = false
      stopTimer?.()
      stopTimer = undefined
      for (const controller of controllers) controller.abort()
      controllers.clear()
      poller.stop()
    },
  }
}

module.exports = { CONTROLLER_TICK_MS, SOURCE_TTL_MS, createSessionController }
