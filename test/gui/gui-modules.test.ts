import { describe, expect, test } from "bun:test"

const alertsModule = require("../../gui/alerts.js")
const compactionModule = require("../../gui/compaction.js")
const metrics = require("../../gui/metrics.js")
const prefsModule = require("../../gui/prefs.js")
const select = require("../../gui/select.js")
const surfaceModule = require("../../gui/surface.js")
const viewModule = require("../../gui/view.js")
const en = require("../../gui/locales/en.json")
const ru = require("../../gui/locales/ru.json")

const assistant = (id: string, patch: Record<string, unknown> = {}) => ({
  id,
  type: "assistant",
  time: { created: 1000, firstToken: 1500, completed: 3500 },
  content: [{ type: "text", text: "hello" }],
  model: { id: "model", providerID: "provider" },
  tokens: { input: 100, output: 20, reasoning: 0, cache: { read: 800, write: 0 } },
  ...patch,
})

describe("Psychoscript GUI catalog", () => {
  test("ships the same messages as the legacy i18n catalog", async () => {
    const source = await import("../../src/plugin/i18n")
    expect(en).toEqual(source.i18n.en)
    expect(ru).toEqual(source.i18n.ru)
  })

  test("parses transcript responses in descending order into chronological messages", () => {
    const messages = select.parseMessages({
      data: [
        { id: "msg_c", type: "compaction", status: "running", reason: "auto", summary: "sum", time: { created: 3000 } },
        assistant("msg_2", { time: { created: 2000, firstToken: 2200, completed: 4000 } }),
        assistant("msg_1", { time: { created: 500, firstToken: 600, completed: 1000 } }),
      ],
    })

    expect(messages.map((message: { id: string }) => message.id)).toEqual(["msg_1", "msg_2", "msg_c"])
    expect(select.lastAssistant(messages).id).toBe("msg_2")
    expect(select.streamingAssistant(messages)).toBeUndefined()
    expect(select.runningCompaction(messages).id).toBe("msg_c")
  })

  test("accepts an array response and the legacy info/parts shape", () => {
    const messages = select.parseMessages([
      {
        info: {
          id: "msg_1",
          role: "assistant",
          time: { created: 1000 } as { created: number; completed?: number },
          tokens: { input: 10, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
        },
        parts: [{ type: "text", text: "hello" }],
      },
    ])

    expect(messages).toHaveLength(1)
    expect(messages[0].type).toBe("assistant")
    expect(messages[0].content).toEqual([{ type: "text", text: "hello" }])
    expect(select.streamingAssistant(messages)?.id).toBe("msg_1")
  })

  test("maps session usage tokens into the meter shape", () => {
    const tokens = select.tokensFromUsage({
      input: 100,
      output: 20,
      reasoning: 5,
      cacheRead: 800,
      cacheWrite: 10,
    })

    expect(tokens).toEqual({
      input: 100,
      output: 20,
      reasoning: 5,
      cache: { read: 800, write: 10 },
    })
    expect(metrics.contextTokens(tokens)).toBe(935)
    expect(select.tokensFromUsage({ input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 })).toBeUndefined()
  })

  test("builds the header view and surface from GUI modules", () => {
    const t = (key: string, args?: Record<string, string | number>) =>
      args ? `${key}(${Object.values(args).join(",")})` : key
    const prefs = prefsModule.INITIAL_PREFS
    const view = viewModule.buildView(
      {
        tokens: { input: 100, output: 20, reasoning: 0, cache: { read: 199_880, write: 0 } },
        limit: 200_000,
        measured: 42,
        step: undefined,
        history: [1, 2],
        seconds: 30,
        collecting: false,
        diagnostic: undefined,
        warnPercent: 75,
        dangerPercent: 90,
      },
      prefs,
      t,
    )

    expect(view.segments.map((segment: { id: string }) => segment.id)).toEqual(["speed", "context", "cache"])
    expect(view.segments[1].tone).toBe("danger")
    expect(view.segments[1].text).toContain("⚠ ")
    expect(view.rows.map((row: { id: string }) => row.id)).toEqual(["speed", "context", "cache", "sep", "spark"])
    const surface = surfaceModule.buildSurface({ view, status: undefined, prefs, t })
    expect(surface.kind).toBe("metrics")
    if (surface.kind !== "metrics") return
    expect(surface.aria).toContain("tip.context")
  })

  test("computes compaction status and warning alerts", () => {
    const status = compactionModule.compactionStatus(
      { reason: "manual", summary: "x".repeat(8000), time: { created: 1000 } },
      4000,
      4,
    )
    expect(status).toMatchObject({ reason: "manual", seconds: 3, tokens: "2k" })
    expect(status.frame).toHaveLength(1)

    const calls: { level: string; percent: number }[] = []
    const alerts = alertsModule.createAlerts({
      warnPercent: 75,
      dangerPercent: 90,
      deliver: (_session: unknown, level: string, percent: number) => calls.push({ level, percent }),
    })
    const target = { server: "local", id: "ses_1" }
    alerts.observe(target, 60, true)
    alerts.observe(target, 80, true)
    alerts.observe(target, 85, true)
    alerts.observe(target, 95, true)

    expect(calls).toEqual([
      { level: "warning", percent: 80 },
      { level: "danger", percent: 95 },
    ])
  })

  test("normalizes stored preferences with defaults", () => {
    expect(prefsModule.normalizePrefs(undefined)).toEqual(prefsModule.INITIAL_PREFS)
    expect(prefsModule.normalizePrefs({ speed: false, notify: undefined })).toEqual({
      enabled: true,
      speed: false,
      context: true,
      cache: true,
      notify: true,
    })
    expect(prefsModule.gaugeEnabled({ speed: false }, "speed")).toBe(false)
    expect(prefsModule.notifyEnabled({ notify: false })).toBe(false)
  })
})
