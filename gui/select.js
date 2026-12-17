function toNumber(value) {
  const number =
    typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN
  return Number.isFinite(number) ? number : 0
}

function toMillis(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string") {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

function normalizeTokens(raw) {
  if (!raw || typeof raw !== "object") return undefined
  const cache = raw.cache && typeof raw.cache === "object" ? raw.cache : undefined
  const read = cache?.read ?? raw.cacheRead ?? raw.cache_read
  const write = cache?.write ?? raw.cacheWrite ?? raw.cache_write
  return {
    input: toNumber(raw.input),
    output: toNumber(raw.output),
    reasoning: toNumber(raw.reasoning),
    cache: { read: toNumber(read), write: toNumber(write) },
  }
}

function tokensFromUsage(usage) {
  if (!usage || typeof usage !== "object") return undefined
  const cache = usage.cache && typeof usage.cache === "object" ? usage.cache : undefined
  const read = usage.cacheRead ?? cache?.read
  const write = usage.cacheWrite ?? cache?.write
  const tokens = {
    input: toNumber(usage.input),
    output: toNumber(usage.output),
    reasoning: toNumber(usage.reasoning),
    cache: { read: toNumber(read), write: toNumber(write) },
  }
  return tokens.input + tokens.output + tokens.reasoning + tokens.cache.read + tokens.cache.write > 0
    ? tokens
    : undefined
}

function normalizeTime(raw) {
  const time = { created: toMillis(raw?.created) ?? 0 }
  const firstToken = toMillis(raw?.firstToken ?? raw?.first_token)
  const completed = toMillis(raw?.completed)
  if (firstToken !== undefined) time.firstToken = firstToken
  if (completed !== undefined) time.completed = completed
  return time
}

function normalizeModel(raw) {
  if (!raw || typeof raw !== "object") return undefined
  const providerID = raw.providerID ?? raw.providerId
  const id = raw.id ?? raw.modelID ?? raw.modelId
  if (typeof providerID !== "string" || typeof id !== "string") return undefined
  return { providerID, id }
}

function normalizeContent(raw) {
  if (!Array.isArray(raw)) return []
  const content = []
  for (const part of raw) {
    if (!part || typeof part !== "object") continue
    if (part.type === "text" || part.type === "reasoning") {
      const text = typeof part.text === "string" ? part.text : typeof part.content === "string" ? part.content : ""
      content.push({ type: part.type, text })
      continue
    }
    content.push({ type: typeof part.type === "string" ? part.type : "" })
  }
  return content
}

function normalizeMessage(raw) {
  if (!raw || typeof raw !== "object") return null
  const info = raw.info && typeof raw.info === "object" ? raw.info : null
  const pick = (key) => (raw[key] !== undefined ? raw[key] : info ? info[key] : undefined)

  let type = pick("type")
  if (type === undefined && info) {
    if (info.role === "assistant") type = "assistant"
    else if (info.role === "user") type = "user"
    else if (typeof info.role === "string") type = info.role
  }

  const id = pick("id")
  const message = {
    id: typeof id === "string" ? id : id != null ? String(id) : "",
    type: typeof type === "string" ? type : "",
    time: normalizeTime(pick("time")),
    content: normalizeContent(pick("content") ?? raw.parts ?? info?.content ?? info?.parts),
    tokens: normalizeTokens(pick("tokens")),
    model: normalizeModel(pick("model")),
  }

  if (message.type === "compaction") {
    message.status = pick("status")
    message.reason = pick("reason") === "manual" ? "manual" : "auto"
    const summary = pick("summary")
    message.summary = typeof summary === "string" ? summary : ""
  }

  return message
}

function parseMessages(json) {
  let items = []
  if (Array.isArray(json)) items = json
  else if (json && typeof json === "object") {
    if (Array.isArray(json.data)) items = json.data
    else if (json.data && typeof json.data === "object" && Array.isArray(json.data.data)) items = json.data.data
    else if (typeof json.type === "string") items = [json]
  }
  const messages = items.map(normalizeMessage).filter(Boolean)
  const timed = messages.every((message) => typeof message.time?.created === "number" && message.time.created > 0)
  if (timed) messages.sort((a, b) => a.time.created - b.time.created)
  return messages
}

function lastAssistant(list) {
  for (let index = list.length - 1; index >= 0; index--) {
    const message = list[index]
    if (message.type !== "assistant") continue
    if (!message.tokens) continue
    const tokens = message.tokens
    if (tokens.input + tokens.output + tokens.reasoning + tokens.cache.read + tokens.cache.write <= 0) continue
    return message
  }
  return undefined
}

function streamingAssistant(list) {
  for (let index = list.length - 1; index >= 0; index--) {
    const message = list[index]
    if (message.type !== "assistant") continue
    return message.time?.completed ? undefined : message
  }
  return undefined
}

function runningCompaction(list) {
  for (let index = list.length - 1; index >= 0; index--) {
    const message = list[index]
    if (message.type !== "compaction") continue
    return message.status === "running" ? message : undefined
  }
  return undefined
}

module.exports = {
  lastAssistant,
  normalizeMessage,
  normalizeModel,
  normalizeTokens,
  parseMessages,
  runningCompaction,
  streamingAssistant,
  tokensFromUsage,
}
