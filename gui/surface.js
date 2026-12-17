function buildSurface(input) {
  if (!input.prefs.enabled) return { kind: "hidden" }

  const status = input.status
  if (status) {
    return {
      kind: "compaction",
      row: `${status.frame} ${input.t("header.compact", { seconds: status.seconds })}`,
      aria: input.t("header.compact", { seconds: status.seconds }),
      tooltip: input.t("tooltip.compact", {
        reason: input.t(status.reason === "manual" ? "reason.manual" : "reason.auto"),
        seconds: status.seconds,
        tokens: status.tokens,
      }),
    }
  }

  const view = input.view
  if (view.collecting) return { kind: "collecting", rows: view.rows, aria: view.aria }
  if (view.segments.length === 0 && view.rows.length === 0) return { kind: "hidden" }

  return { kind: "metrics", segments: view.segments, rows: view.rows, aria: view.aria }
}

module.exports = { buildSurface }
