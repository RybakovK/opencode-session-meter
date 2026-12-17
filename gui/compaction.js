const { formatTokens } = require("./metrics")

const COMPACT_FRAMES = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█", "▇", "▆", "▅", "▄", "▃", "▂"]

function compactionStatus(message, now, ratio) {
  if (!message) return undefined
  const summary = typeof message.summary === "string" ? message.summary : ""
  const created = message.time && typeof message.time.created === "number" ? message.time.created : now
  const reason = message.reason === "manual" ? "manual" : "auto"
  return {
    reason,
    frame: COMPACT_FRAMES[Math.floor(now / 180) % COMPACT_FRAMES.length],
    seconds: Math.max(0, Math.round((now - created) / 1000)),
    tokens: formatTokens(summary.length / ratio),
  }
}

module.exports = { COMPACT_FRAMES, compactionStatus }
