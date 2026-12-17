const DEFAULT_CHARS_PER_TOKEN = 4
const WARNING_PERCENT = 75
const DANGER_PERCENT = 90
const CACHE_LOW_SHARE = 0.4
const CACHE_MIN_PROMPT = 2000

const SPARK_GLYPHS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"]

const contextTokens = (tokens) =>
  tokens.input + tokens.output + tokens.reasoning + tokens.cache.read + tokens.cache.write

const promptTokens = (tokens) => tokens.input + tokens.cache.read + tokens.cache.write

const generationTokens = (tokens) => tokens.output + tokens.reasoning

const cacheShare = (tokens) => {
  const prompt = promptTokens(tokens)
  return prompt > 0 ? tokens.cache.read / prompt : undefined
}

const charsPerToken = (chars, tokens) =>
  chars > 0 && tokens > 0 ? clamp(chars / tokens, 1.5, 8) : DEFAULT_CHARS_PER_TOKEN

const stepRate = (tokens, time) => {
  if (!tokens || !time?.completed) return undefined
  const started = time.firstToken ?? time.created
  if (time.completed <= started) return undefined
  const generated = generationTokens(tokens)
  if (generated <= 0) return undefined
  return (generated / (time.completed - started)) * 1000
}

const contextPercent = (tokens, limit) => (limit ? Math.round((contextTokens(tokens) / limit) * 100) : undefined)

const cacheDiagnostic = (tokens) => {
  if (!tokens || promptTokens(tokens) < CACHE_MIN_PROMPT) return false
  const share = cacheShare(tokens)
  return share !== undefined && share < CACHE_LOW_SHARE
}

const sparkline = (values) => {
  const peak = values.reduce((max, value) => Math.max(max, value), 0)
  if (peak <= 0) return ""
  return values
    .map((value) => SPARK_GLYPHS[Math.min(SPARK_GLYPHS.length - 1, Math.floor((value / peak) * SPARK_GLYPHS.length))])
    .join("")
}

const contextTone = (percent, warning = WARNING_PERCENT, danger = DANGER_PERCENT) => {
  if (percent === undefined) return undefined
  if (percent >= danger) return "danger"
  if (percent >= warning) return "warning"
  return undefined
}

const streamRate = (samples, now, windowMs, idleMs) => {
  const last = samples[samples.length - 1]
  if (!last || now - last.at > idleMs) return undefined

  const recent = samples.filter((sample) => now - sample.at <= windowMs)
  if (recent.length === 0) return undefined

  const span = Math.max(now - recent[0].at, 600)
  const tokens = recent.reduce((sum, sample) => sum + sample.tokens, 0)
  return (tokens / span) * 1000
}

const contentChars = (content) =>
  content.reduce(
    (sum, part) => (part.type === "text" || part.type === "reasoning" ? sum + (part.text?.length ?? 0) : sum),
    0,
  )

const formatTokens = (value) => {
  if (value >= 1_000_000) return `${oneDecimal(value / 1_000_000)}M`
  if (value >= 1000) return `${oneDecimal(value / 1000)}k`
  return String(Math.round(value))
}

const oneDecimal = (value) => {
  const rounded = Math.round(value * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

const clamp = (value, min, max) => Math.min(Math.max(value, min), max)

module.exports = {
  CACHE_LOW_SHARE,
  CACHE_MIN_PROMPT,
  DANGER_PERCENT,
  DEFAULT_CHARS_PER_TOKEN,
  WARNING_PERCENT,
  cacheDiagnostic,
  cacheShare,
  charsPerToken,
  contentChars,
  contextPercent,
  contextTokens,
  contextTone,
  formatTokens,
  generationTokens,
  promptTokens,
  sparkline,
  stepRate,
  streamRate,
}
