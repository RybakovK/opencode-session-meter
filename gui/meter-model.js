const { createAlerts } = require("./alerts")
const { compactionStatus } = require("./compaction")
const { createDiagnostics } = require("./diagnostics")
const { contentChars, contextPercent, contextTokens, generationTokens, stepRate } = require("./metrics")
const { SAMPLER_DEFAULTS, createSampler } = require("./sampler")
const { notifyEnabled } = require("./prefs")
const { lastAssistant, parseMessages, runningCompaction, streamingAssistant, tokensFromUsage } = require("./select")
const { createSessionController } = require("./session-controller")
const { buildSurface } = require("./surface")
const { buildView } = require("./view")

const EMPTY_PROGRESS = {
  counters: { bridge: 0, client: 0, store: 0, http: 0 },
  polled: false,
  error: undefined,
}

const DELTA_TYPES = ["session.text.delta", "session.reasoning.delta", "session.tool.input.delta"]
const FETCH_DEBOUNCE_MS = 120
const TRANSCRIPT_TIMEOUT_S = 5

const serverOf = (session) => session?.serverId ?? ""
const sessionKeyOf = (session) => (session ? `${serverOf(session)}/${session.id ?? ""}` : "")

function sameNumbers(a, b) {
  if (!a || !b || a.length !== b.length) return false
  for (let index = 0; index < a.length; index++) {
    if (a[index] !== b[index]) return false
  }
  return true
}

function visibleSignature(session) {
  if (!session) return ""
  const usage = session.usage && typeof session.usage === "object" ? session.usage : undefined
  return [
    session.id ?? "",
    serverOf(session),
    session.usageProviderId ?? "",
    session.usageModelId ?? "",
    session.providerId ?? "",
    session.modelId ?? "",
    usage ? [usage.input, usage.output, usage.reasoning, usage.cacheRead, usage.cacheWrite].join(",") : "",
  ].join("|")
}

function runtimeSignature(session) {
  if (!session) return ""
  return [session.messagesVersion ?? "", session.busy ? 1 : 0, session.status ?? "", session.usageMessageId ?? ""].join(
    "|",
  )
}

function sessionRunning(session) {
  if (!session) return false
  if (session.busy) return true
  return session.status === "busy" || session.status === "waiting-permission" || session.status === "waiting-question"
}

function newestAssistant(messages) {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index].type === "assistant") return messages[index]
  }
  return undefined
}

function parseDeltaEvent(event) {
  let data = event?.data
  if (
    data &&
    typeof data === "object" &&
    data.sessionID == null &&
    data.sessionId == null &&
    data.data &&
    typeof data.data === "object"
  ) {
    data = data.data
  }
  if (!data || typeof data !== "object") return undefined
  const sessionID =
    typeof data.sessionID === "string"
      ? data.sessionID
      : typeof data.sessionId === "string"
        ? data.sessionId
        : undefined
  const delta = typeof data.delta === "string" ? data.delta : typeof data.text === "string" ? data.text : undefined
  if (!sessionID || delta == null) return undefined
  return { sessionID, chars: delta.length }
}

function createHostBridge(server, session) {
  const sessionId = session.id
  const serverId = serverOf(session)
  return {
    subscribe(onDelta, signal) {
      const connections = []
      const disconnect = () => {
        for (const connection of connections) {
          try {
            connection.Disconnect?.()
          } catch {
            // The host already dropped it.
          }
        }
        connections.length = 0
      }
      for (const type of DELTA_TYPES) {
        let connection
        try {
          connection = server.OnEvent(type).Connect((event) => {
            if (event && typeof event.serverId === "string" && serverId && event.serverId !== serverId) return
            const delta = parseDeltaEvent(event)
            if (!delta || delta.sessionID !== sessionId) return
            onDelta(delta.chars)
          })
          connections.push(connection)
        } catch {
          // An older host may not expose the event stream.
        }
      }
      if (signal?.aborted) disconnect()
      else signal?.addEventListener("abort", disconnect, { once: true })
    },
  }
}

const silentStream = { subscribe() {} }

function createMeterModel(options) {
  const now = options.now ?? (() => Date.now())
  const timers = options.timers
  const spawn = options.spawn ?? ((fn) => fn())
  const alerts = options.alerts ?? createAlerts({ ...options.thresholds, deliver() {} })
  const fetchDebounceMs = options.fetchDebounceMs ?? FETCH_DEBOUNCE_MS

  const initialSession = options.session ?? null
  let diagnostics = createDiagnostics()

  const state = {
    disposed: false,
    session: initialSession,
    sessionKey: sessionKeyOf(initialSession),
    controller: null,
    controllerKey: "",
    active: false,
    now: now(),
    measured: undefined,
    history: new Array(SAMPLER_DEFAULTS.seconds).fill(0),
    waiting: false,
    progress: EMPTY_PROGRESS,
    diagnostic: undefined,
    messages: [],
    lastAssistant: undefined,
    streaming: undefined,
    compaction: undefined,
    calibrated: "",
    fetch: {
      generation: 0,
      timer: null,
      inFlight: null,
      queued: false,
    },
  }

  const sampler = createSampler({
    now,
    onChange(next) {
      if (applySamplerState(next)) notify()
    },
  })

  function notify() {
    if (state.disposed) return
    options.onChange?.()
  }

  function applySamplerState(next) {
    let changed = false
    const measured = next.rate ?? next.lastRate
    if (state.measured !== measured) {
      state.measured = measured
      changed = true
    }
    const history = Array.isArray(next.history) ? next.history : []
    if (!sameNumbers(state.history, history)) {
      state.history = history
      changed = true
    }
    if (state.waiting !== next.waiting) {
      state.waiting = next.waiting
      changed = true
      if (refreshDiagnostic()) changed = true
    }
    return changed
  }

  function refreshDiagnostic() {
    diagnostics.observe(state.waiting, state.progress, state.now)
    const hint = diagnostics.hint(state.now)
    if (hint !== state.diagnostic) {
      state.diagnostic = hint
      return true
    }
    return false
  }

  function resetSamplerState() {
    state.measured = undefined
    state.history = new Array(SAMPLER_DEFAULTS.seconds).fill(0)
    state.waiting = false
    state.progress = EMPTY_PROGRESS
    state.diagnostic = undefined
    state.now = now()
    diagnostics = createDiagnostics()
    state.calibrated = ""
    sampler.reset()
    if (state.lastAssistant) calibrateFrom(state.lastAssistant)
  }

  function clearTranscriptState() {
    state.messages = []
    state.lastAssistant = undefined
    state.streaming = undefined
    state.compaction = undefined
    state.calibrated = ""
  }

  function calibrateFrom(message) {
    if (!message?.tokens) return
    const chars = contentChars(message.content)
    const tokens = generationTokens(message.tokens)
    if (!(chars > 0) || !(tokens > 0)) return
    const signature = `${message.id}:${chars}:${tokens}`
    if (signature === state.calibrated) return
    state.calibrated = signature
    sampler.calibrate(chars, tokens)
  }

  function resolveTokens() {
    const usageTokens = tokensFromUsage(state.session?.usage)
    if (usageTokens) return usageTokens
    const last = state.lastAssistant
    if (last?.tokens && contextTokens(last.tokens) > 0) return last.tokens
    return undefined
  }

  function resolveLimit(last) {
    const session = state.session
    const pairs = []
    if (session?.usageProviderId && session?.usageModelId) pairs.push([session.usageProviderId, session.usageModelId])
    if (session?.providerId && session?.modelId) pairs.push([session.providerId, session.modelId])
    if (last?.model?.providerID && last?.model?.id) pairs.push([last.model.providerID, last.model.id])
    for (const [provider, model] of pairs) {
      try {
        const info = options.models.Get(provider, model)
        const limit = info?.contextLimit
        if (typeof limit === "number" && Number.isFinite(limit) && limit > 0) return limit
      } catch {
        // The catalog may not know the model yet.
      }
    }
    return undefined
  }

  function evaluateAlerts() {
    const session = state.session
    if (!session) return
    const tokens = resolveTokens()
    const limit = resolveLimit(state.lastAssistant)
    const percent = tokens ? contextPercent(tokens, limit) : limit ? 0 : undefined
    const enabled = options.notifyEnabled ? options.notifyEnabled() : notifyEnabled(options.prefs())
    alerts.observe({ server: serverOf(session), id: session.id }, percent, enabled)
  }

  function surface() {
    if (!state.session) return { kind: "hidden" }
    const prefs = options.prefs()
    const last = state.lastAssistant
    const view = buildView(
      {
        tokens: resolveTokens(),
        limit: resolveLimit(last),
        measured: state.measured,
        step: stepRate(last?.tokens, last?.time),
        history: state.history,
        seconds: SAMPLER_DEFAULTS.seconds,
        collecting: state.waiting,
        diagnostic: options.debug ? state.diagnostic : undefined,
        warnPercent: options.thresholds.warnPercent,
        dangerPercent: options.thresholds.dangerPercent,
      },
      prefs,
      options.t,
    )
    const status = compactionStatus(state.compaction, state.now, sampler.ratio())
    return buildSurface({ view, status, prefs, t: options.t })
  }

  // Transcript caching: one in-flight GET at a time, debounced refreshes, and results
  // from a previous session or deactivated controller are dropped.

  function canFetch() {
    return !state.disposed && state.session != null && state.controller != null && Boolean(options.prefs().enabled)
  }

  function transcriptPath(session) {
    return `/api/session/${options.server.EncodeUri(session.id)}/message?limit=4&order=desc`
  }

  function cancelFetchTimer() {
    const cancel = state.fetch.timer
    state.fetch.timer = null
    if (!cancel) return
    try {
      cancel()
    } catch {
      // Already fired.
    }
  }

  function cancelFetch() {
    state.fetch.generation += 1
    cancelFetchTimer()
    state.fetch.queued = false
    const entry = state.fetch.inFlight
    state.fetch.inFlight = null
    entry?.cancel?.()
  }

  function scheduleTranscriptRefresh(delayMs = fetchDebounceMs) {
    if (!canFetch()) return
    cancelFetchTimer()
    const generation = state.fetch.generation
    const key = state.sessionKey
    state.fetch.timer = timers.timeout(delayMs, () => {
      state.fetch.timer = null
      if (!canFetch() || generation !== state.fetch.generation || key !== state.sessionKey) return
      runScheduledFetch(generation, key)
    })
  }

  function runScheduledFetch(generation, key) {
    const session = state.session
    if (!session) return
    const existing = state.fetch.inFlight
    if (existing && existing.key === key && existing.generation === generation) {
      state.fetch.queued = true
      existing.promise
        .catch(() => {})
        .finally(() => {
          if (!state.fetch.queued) return
          if (!canFetch() || generation !== state.fetch.generation) {
            state.fetch.queued = false
            return
          }
          state.fetch.queued = false
          scheduleTranscriptRefresh(fetchDebounceMs)
        })
      return
    }
    loadTranscript(session).catch(() => {})
  }

  function loadTranscript(session) {
    const key = sessionKeyOf(session)
    const generation = state.fetch.generation
    const existing = state.fetch.inFlight
    if (existing && existing.key === key && existing.generation === generation) return existing.promise

    let settleResolve
    let settleReject
    const promise = new Promise((resolve, reject) => {
      settleResolve = resolve
      settleReject = reject
    })
    const entry = {
      key,
      generation,
      promise,
      handle: null,
      cancelled: false,
      cancel() {
        if (entry.cancelled) return
        entry.cancelled = true
        try {
          entry.handle?.cancel?.()
        } catch {
          // Already settled.
        }
        settleResolve(undefined)
      },
    }
    state.fetch.inFlight = entry
    const clear = () => {
      if (state.fetch.inFlight === entry) state.fetch.inFlight = null
    }
    promise.then(clear, clear)

    try {
      entry.handle = spawn(async () => {
        if (entry.cancelled) return
        let res
        try {
          res = await options.server.RequestAsync("GET", transcriptPath(session), undefined, {
            timeout: TRANSCRIPT_TIMEOUT_S,
          })
        } catch (cause) {
          if (!entry.cancelled) settleReject(cause)
          return
        }
        if (entry.cancelled) return
        if (state.disposed || generation !== state.fetch.generation) {
          settleResolve(undefined)
          return
        }
        if (!res?.ok) {
          settleReject(new Error(res?.error || res?.text || "transcript request failed"))
          return
        }
        if (key !== state.sessionKey || state.session?.id !== session.id) {
          settleResolve(undefined)
          return
        }
        const messages = parseMessages(res.json)
        applyTranscript(messages)
        settleResolve({ messages })
      })
    } catch (cause) {
      settleReject(cause)
    }
    return promise
  }

  function applyTranscript(messages) {
    if (state.disposed) return
    state.messages = messages
    state.lastAssistant = lastAssistant(messages)
    state.streaming = streamingAssistant(messages)
    state.compaction = runningCompaction(messages)
    calibrateFrom(state.lastAssistant)
    evaluateAlerts()
    notify()
  }

  function probe() {
    const streaming = state.streaming
    return {
      streaming: streaming ? { id: streaming.id, chars: contentChars(streaming.content) } : undefined,
      running: Boolean(streaming) || sessionRunning(state.session),
    }
  }

  function source(sessionID, signal) {
    const session = state.session
    if (!session || session.id !== sessionID || signal?.aborted) return Promise.resolve(undefined)
    return loadTranscript(session).then((result) => {
      if (!result || signal?.aborted) return undefined
      const assistant = newestAssistant(result.messages)
      return assistant ? { id: assistant.id, chars: contentChars(assistant.content) } : undefined
    })
  }

  function onTick(at) {
    state.now = at
    let changed = false
    if (pullSession()) changed = true
    if (refreshDiagnostic()) changed = true
    evaluateAlerts()
    if (state.compaction) changed = true
    if (changed) notify()
  }

  function onState(progress) {
    state.progress = progress
  }

  function stopController() {
    const controller = state.controller
    state.controller = null
    state.controllerKey = ""
    if (!controller) return
    try {
      controller.stop()
    } catch {
      // The host is already disposing this half.
    }
  }

  function startController() {
    const session = state.session
    if (!session) return
    resetSamplerState()
    const controller = createSessionController({
      sessionID: session.id,
      sampler,
      probe,
      bridge: createHostBridge(options.server, session),
      client: silentStream,
      source,
      now,
      timers,
      tickMs: options.tickMs,
      pollIntervalMs: options.pollIntervalMs,
      pollTimeoutMs: options.pollTimeoutMs,
      onTick,
      onState,
    })
    state.controller = controller
    state.controllerKey = state.sessionKey
    controller.start()
    scheduleTranscriptRefresh()
  }

  function lookupSession(session) {
    try {
      const routed = options.sessions.Routed()
      if (routed && routed.id === session.id && (routed.serverId ?? "") === (session.serverId ?? "")) {
        return routed
      }
    } catch {
      // Fall through to Get.
    }
    let found = null
    try {
      found = options.sessions.Get(session.id, session.serverId)
    } catch {
      found = null
    }
    if (!found) {
      try {
        found = options.sessions.Get(session.id)
      } catch {
        found = null
      }
    }
    return found || null
  }

  function applyUpdatedSession(next) {
    const previous = state.session
    if (!previous || !next || previous.id !== next.id || serverOf(previous) !== serverOf(next)) return false
    const previousVisible = visibleSignature(previous)
    const previousRuntime = runtimeSignature(previous)
    state.session = next
    if (runtimeSignature(next) !== previousRuntime) scheduleTranscriptRefresh()
    if (visibleSignature(next) !== previousVisible) {
      evaluateAlerts()
      return true
    }
    return false
  }

  function pullSession() {
    if (!state.session) return false
    const next = lookupSession(state.session)
    if (!next || next === state.session) return false
    return applyUpdatedSession(next)
  }

  function sync(nextSession, slotActive) {
    if (state.disposed) return
    const next = nextSession ?? null
    const nextKey = sessionKeyOf(next)
    const prefs = options.prefs()
    const wantActive = Boolean(slotActive && prefs?.enabled && next)
    let changed = false

    if (nextKey !== state.sessionKey) {
      cancelFetch()
      stopController()
      clearTranscriptState()
      resetSamplerState()
      state.session = next
      state.sessionKey = nextKey
      changed = true
      if (wantActive) {
        startController()
        changed = true
      }
    } else {
      if (next && next !== state.session) {
        if (applyUpdatedSession(next)) changed = true
      }
      if (wantActive) {
        if (!state.controller) {
          startController()
          changed = true
        }
      } else if (state.controller) {
        cancelFetch()
        stopController()
        changed = true
      }
    }

    state.active = wantActive
    evaluateAlerts()
    if (changed) notify()
  }

  function handleSessionChanged(session) {
    if (state.disposed || !session || !state.session) return
    if (session.id !== state.session.id || serverOf(session) !== serverOf(state.session)) return
    if (applyUpdatedSession(session)) notify()
  }

  function handleModelsChanged() {
    if (state.disposed) return
    evaluateAlerts()
    notify()
  }

  function handlePrefsChanged() {
    if (state.disposed) return
    evaluateAlerts()
  }

  function handleServerConnected(up) {
    if (state.disposed || !up || !state.controller) return
    scheduleTranscriptRefresh(50)
  }

  function stop() {
    if (state.disposed) return
    state.disposed = true
    cancelFetch()
    stopController()
    clearTranscriptState()
    state.session = null
    state.sessionKey = ""
    state.active = false
  }

  return {
    handleModelsChanged,
    handlePrefsChanged,
    handleServerConnected,
    handleSessionChanged,
    stop,
    surface,
    sync,
  }
}

module.exports = { EMPTY_PROGRESS, createMeterModel }
