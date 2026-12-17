const plugin = require("@opencode/plugin")
const { createAlerts } = require("./alerts")
const { DANGER_PERCENT, WARNING_PERCENT } = require("./metrics")
const { createMeterModel } = require("./meter-model")
const { INITIAL_PREFS, normalizePrefs, notifyEnabled } = require("./prefs")
const { SETTINGS_ROWS, buildSettings, renderSurface, renderUnavailable } = require("./render")
const { createTaskTimers } = require("./timers")

const PLUGIN_ID = "opencode-session-meter"

module.exports = plugin.defineWindow((ctx) => {
  const I18n = ctx.GetService("I18n")
  const Sessions = ctx.GetService("Sessions")
  const Models = ctx.GetService("Models")
  const Server = ctx.GetService("Server")
  const Store = ctx.GetService("Store")
  const Toast = ctx.GetService("Toast")
  const Notifications = ctx.GetService("Notifications")

  const t = (key, args) => I18n.T(key, args)
  const localeId = () => I18n.Locale()?.id ?? ""

  const prefs = Store.Value("prefs", INITIAL_PREFS)
  const currentPrefs = () => normalizePrefs(prefs.Get())

  const options = ctx.options && typeof ctx.options === "object" ? ctx.options : {}
  const warnOption = percentOption(options.warnPercent, WARNING_PERCENT)
  const dangerOption = percentOption(options.dangerPercent, DANGER_PERCENT)
  const thresholds =
    warnOption < dangerOption
      ? { warnPercent: warnOption, dangerPercent: dangerOption }
      : { warnPercent: WARNING_PERCENT, dangerPercent: DANGER_PERCENT }

  const changed = ctx.CreateSignal()
  const timers = createTaskTimers(task)

  let disposed = false
  let slotSid = ""
  let slotActive = false
  let slotSeen = false
  const connections = []
  let commandContributions = []
  let settingsContribution = null
  let slotContribution = null

  const alerts = createAlerts({
    ...thresholds,
    deliver(session, level, percent) {
      const title = t(level === "danger" ? "notify.danger.title" : "notify.warn.title")
      const message = t(level === "danger" ? "notify.danger.message" : "notify.warn.message", { percent })
      const variant = level === "danger" ? "error" : "default"
      try {
        Toast.Show({ title, description: message, variant })
      } catch {
        // A window without toasts still gets the notification below.
      }
      try {
        Notifications.Notify({
          id: `${PLUGIN_ID}:${session.server}/${session.id}/${level}`,
          title,
          body: message,
          sessionId: session.id,
          server: session.server,
          variant,
        })
      } catch {
        // The user may have system notifications disabled.
      }
    },
  })

  const model = createMeterModel({
    session: Sessions.Routed() ?? null,
    sessions: Sessions,
    models: Models,
    server: Server,
    alerts,
    prefs: currentPrefs,
    thresholds,
    debug: options.debug === true,
    t,
    timers,
    spawn: (fn) => task.spawn(fn),
    now: () => Date.now(),
    notifyEnabled: () => notifyEnabled(currentPrefs()),
    onChange: () => changed.Fire(),
  })

  function percentOption(value, fallback) {
    return typeof value === "number" && value > 0 && value <= 100 ? value : fallback
  }

  function setPref(id, value) {
    const current = currentPrefs()
    prefs.Set({ ...current, [id]: Boolean(value) })
  }

  function toggleEnabled() {
    const current = currentPrefs()
    prefs.Set({ ...current, enabled: !current.enabled })
  }

  function showCompactFailure(description) {
    try {
      Toast.Show({
        title: t("command.compactFailed"),
        description: description || undefined,
        variant: "error",
      })
    } catch {
      // Nothing else to report through.
    }
  }

  async function compactRoutedSession() {
    const session = Sessions.Routed()
    if (!session) return
    let res
    try {
      res = await Server.RequestAsync("POST", `/api/session/${Server.EncodeUri(session.id)}/compact`, {})
    } catch (err) {
      showCompactFailure(err instanceof Error ? err.message : String(err))
      return
    }
    if (!res?.ok) {
      const detail = res?.error || res?.text || (res?.status ? `HTTP ${res.status}` : "")
      showCompactFailure(detail)
    }
  }

  function registerCommands() {
    for (const contribution of commandContributions) {
      try {
        contribution.Withdraw?.()
      } catch {
        // Already withdrawn.
      }
    }
    commandContributions = []
    commandContributions.push(
      ctx.AddCommand({
        id: "toggle",
        title: t("command.toggle"),
        keywords: "tokens speed context cache meter токены контекст кэш",
        run: toggleEnabled,
      }),
    )
    commandContributions.push(
      ctx.AddCommand({
        id: "compact",
        title: t("command.compact"),
        keywords: "compact context summarize сжать контекст",
        enabled: () => Boolean(Sessions.Routed()),
        run: compactRoutedSession,
      }),
    )
  }

  function registerSettingsPage() {
    if (settingsContribution) {
      try {
        settingsContribution.Withdraw?.()
      } catch {
        // Already withdrawn.
      }
    }
    settingsContribution = ctx.AddSettingsPage({
      id: "session-meter",
      icon: "waveform",
      title: t("settings.title"),
      description: t("settings.description"),
      entries: SETTINGS_ROWS.map((row) => ({ id: row.id, title: t(row.title) })),
      render: (view) =>
        view.Memo("settings", `${prefs.Version()}:${localeId()}`, () => buildSettings(currentPrefs(), t, setPref)),
    })
  }

  function resolvedSession() {
    const routed = Sessions.Routed() ?? null
    if (slotSeen && slotSid) {
      if (routed && routed.id === slotSid) return routed
      try {
        const found = Sessions.Get(slotSid)
        if (found) return found
      } catch {
        // Fall back to the routed session.
      }
    }
    return routed
  }

  function applyContext() {
    if (disposed) return
    model.sync(resolvedSession(), Boolean(slotSeen && slotSid && slotActive))
  }

  function onRoutedChanged(session) {
    if (disposed) return
    const next = session ?? Sessions.Routed() ?? null
    if (next) {
      slotSid = next.id
      slotSeen = true
    } else {
      slotSid = ""
    }
    applyContext()
    changed.Fire()
  }

  function onSessionChanged(session) {
    if (disposed) return
    model.handleSessionChanged(session)
  }

  function onPrefsChanged() {
    if (disposed) return
    applyContext()
    model.handlePrefsChanged()
    changed.Fire()
    try {
      settingsContribution?.Refresh?.()
    } catch {
      // The page is closed.
    }
  }

  function onLocaleChanged() {
    if (disposed) return
    registerCommands()
    registerSettingsPage()
    changed.Fire()
  }

  function cleanup() {
    if (disposed) return
    disposed = true
    for (const connection of connections) {
      try {
        connection.Disconnect?.()
      } catch {
        // Already disconnected.
      }
    }
    connections.length = 0
    try {
      model.stop()
    } catch {
      // The window is closing.
    }
    if (settingsContribution) {
      try {
        settingsContribution.Withdraw?.()
      } catch {
        // Already withdrawn.
      }
      settingsContribution = null
    }
    if (slotContribution) {
      try {
        slotContribution.Withdraw?.()
      } catch {
        // Already withdrawn.
      }
      slotContribution = null
    }
    for (const contribution of commandContributions) {
      try {
        contribution.Withdraw?.()
      } catch {
        // Already withdrawn.
      }
    }
    commandContributions = []
  }

  function renderSlot(view, props) {
    const sid = typeof props.sessionId === "string" ? props.sessionId : ""
    const active = props.active !== false
    if (!slotSeen || sid !== slotSid || active !== slotActive) {
      slotSid = sid
      slotActive = active
      slotSeen = true
      task.defer(() => {
        applyContext()
        if (!disposed) changed.Fire()
      })
    }
    if (!sid) return null

    return view.Memo("header", `${changed.Version()}:${prefs.Version()}:${localeId()}`, () => {
      try {
        return renderSurface(model.surface(), t) ?? null
      } catch {
        return renderUnavailable(t)
      }
    })
  }

  registerCommands()
  registerSettingsPage()

  connections.push(ctx.Disposing.Connect(cleanup))
  connections.push(Sessions.RoutedChanged.Connect(onRoutedChanged))
  connections.push(Sessions.Changed.Connect(onSessionChanged))
  connections.push(
    Models.Changed.Connect(() => {
      if (!disposed) model.handleModelsChanged()
    }),
  )
  connections.push(prefs.Changed.Connect(onPrefsChanged))
  connections.push(I18n.Changed.Connect(onLocaleChanged))
  connections.push(
    Server.Connected.Connect((up) => {
      if (!disposed) model.handleServerConnected(Boolean(up))
    }),
  )

  slotContribution = ctx.AddSlot({
    id: "header",
    at: "session.header",
    order: 30,
    render: renderSlot,
  })
})
