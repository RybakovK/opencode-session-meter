const INITIAL_PREFS = { enabled: true, speed: true, context: true, cache: true, notify: true }

const PREF_IDS = ["enabled", "speed", "context", "cache", "notify"]

function normalizePrefs(value) {
  const source = value && typeof value === "object" ? value : {}
  const prefs = {}
  for (const id of PREF_IDS) {
    prefs[id] = typeof source[id] === "boolean" ? source[id] : true
  }
  return prefs
}

const gaugeEnabled = (prefs, id) => prefs[id] !== false

const notifyEnabled = (prefs) => prefs.notify ?? true

module.exports = { INITIAL_PREFS, PREF_IDS, gaugeEnabled, normalizePrefs, notifyEnabled }
