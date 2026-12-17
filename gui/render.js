const ui = require("@opencode/ui")
const { GAUGES } = require("./gauges")
const { segmentTone } = require("./view")

const ROW = Object.freeze({ role: "img", h: 28, px: 6, align: "center", shrink: false })
const TEXT = Object.freeze({
  size: 12,
  lineHeight: 16,
  tabular: true,
  noWrap: true,
  color: "text-faint",
})
const SEP = Object.freeze({
  size: 12,
  lineHeight: 16,
  tabular: true,
  noWrap: true,
  color: "text-faint",
  mx: 6,
  opacity: 0.4,
})
const MUTED = Object.freeze({ size: 12, lineHeight: 16, color: "text-faint", opacity: 0.55 })
const DANGER = Object.freeze({ color: "status-danger", weight: "semibold" })
const WARN = Object.freeze({ color: "status-warning" })
const TOOLTIP = Object.freeze({ key: "tip", side: "bottom" })
const TIP = Object.freeze({ minW: 200, maxW: 340, gap: 4 })
const TIP_ROW = Object.freeze({ w: "full", gap: 16, align: "center", justify: "between" })
const TIP_LABEL = Object.freeze({ size: 12, lineHeight: 16, tabular: true, opacity: 0.6 })
const TIP_VALUE = Object.freeze({ size: 12, lineHeight: 16, tabular: true, noWrap: true })
const TIP_SPARK = Object.freeze({
  size: 12,
  lineHeight: 16,
  tabular: true,
  mono: true,
  noWrap: true,
  tracking: 0.5,
  color: "status-success",
})
const TIP_HINT = Object.freeze({ size: 12, lineHeight: 16, tabular: true, wrap: true, color: "status-warning" })
const TIP_COMPACT = Object.freeze({ size: 12, lineHeight: 16, tabular: true, wrap: true })
const TIP_SEP = Object.freeze({ my: 2, opacity: 0.12, color: "border-weak" })

const SETTINGS_ROWS = [
  { id: "enabled", title: "settings.enabled", description: "settings.enabled.description" },
  ...GAUGES.map((gauge) => ({ id: gauge.id, title: gauge.title, description: gauge.description })),
  { id: "notify", title: "settings.notify", description: "settings.notify.description" },
]

function renderTooltipBody(surface) {
  if (surface.kind === "compaction") {
    return ui.col(TIP, { key: "tip-body" }, [ui.text(surface.tooltip, TIP_COMPACT, { key: "compact-tip" })])
  }

  const rows = []
  const items = surface.rows ?? []
  for (let index = 0; index < items.length; index++) {
    const item = items[index]
    if (item.kind === "sep") {
      rows.push(ui.divider({ ...TIP_SEP, key: `tip-sep-${index}` }))
    } else if (item.kind === "hint") {
      rows.push(ui.text(item.value, TIP_HINT, { key: `tip-hint-${item.id}` }))
    } else {
      const spark = item.kind === "spark"
      rows.push(
        ui.row(TIP_ROW, { key: `tip-row-${item.id}` }, [
          ui.text(item.label, TIP_LABEL, { key: "label" }),
          ui.text(item.value, spark ? TIP_SPARK : TIP_VALUE, { key: spark ? "spark" : "value" }),
        ]),
      )
    }
  }
  return ui.col(TIP, { key: "tip-body" }, rows)
}

function renderSurface(surface, t) {
  if (!surface || surface.kind === "hidden") return null

  const aria = surface.aria ?? ""
  const triggerChildren = []

  if (surface.kind === "compaction") {
    triggerChildren.push(ui.text(surface.row, TEXT, { key: "compact" }))
  } else if (surface.kind === "collecting") {
    triggerChildren.push(ui.text(t("header.collecting"), MUTED, { key: "collecting" }))
  } else {
    const segments = surface.segments ?? []
    for (let index = 0; index < segments.length; index++) {
      const segment = segments[index]
      if (index > 0) triggerChildren.push(ui.text("·", SEP, { key: `sep-${index}` }))
      const tone = segmentTone(segment)
      if (tone === "danger") {
        triggerChildren.push(ui.text(segment.text, TEXT, { key: `seg-${segment.id}`, ...DANGER }))
      } else if (tone === "warn") {
        triggerChildren.push(ui.text(segment.text, TEXT, { key: `seg-${segment.id}`, ...WARN }))
      } else {
        triggerChildren.push(ui.text(segment.text, TEXT, { key: `seg-${segment.id}` }))
      }
    }
  }

  const trigger = ui.row(ROW, { key: "meter", label: aria }, triggerChildren)
  return ui.tooltip(TOOLTIP, [trigger, renderTooltipBody(surface)])
}

function renderUnavailable(t) {
  const text = t("header.failed")
  return ui.row(ROW, { key: "meter", label: text }, [ui.text(text, MUTED, { key: "failed" })])
}

function buildSettings(prefs, t, onToggle) {
  const rows = SETTINGS_ROWS.map((row) => {
    const checked = prefs[row.id] !== false
    const title = t(row.title)
    return ui.settingsRow(
      { key: `row-${row.id}`, id: row.id, title, description: t(row.description) },
      ui.switch({
        key: `switch-${row.id}`,
        checked,
        label: title,
        onChange: (event) => {
          const next = event && typeof event.checked === "boolean" ? event.checked : !checked
          onToggle(row.id, next)
        },
      }),
    )
  })
  return ui.settingsList({ key: "settings-list", title: t("settings.section") }, rows)
}

module.exports = { SETTINGS_ROWS, buildSettings, renderSurface, renderUnavailable }
