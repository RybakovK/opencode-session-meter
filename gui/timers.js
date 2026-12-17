// Timer adapter shaped around task.delay/task.cancel in the plugin; Node's timers
// serve standalone use (tests) when no adapter is injected.
const defaultTimers = {
  every(ms, run) {
    const id = setInterval(run, ms)
    return () => clearInterval(id)
  },
  timeout(ms, run) {
    const id = setTimeout(run, ms)
    return () => clearTimeout(id)
  },
}

function createTaskTimers(taskApi) {
  const delayMs = (ms) => Math.max(0.001, ms / 1000)
  const cancelHandle = (handle) => {
    if (!handle) return
    try {
      taskApi.cancel(handle)
    } catch {
      // Already settled.
    }
  }

  return {
    every(ms, run) {
      let stopped = false
      let handle = null
      const schedule = () => {
        if (stopped) return
        handle = taskApi.delay(delayMs(ms), () => {
          handle = null
          if (stopped) return
          try {
            run()
          } finally {
            schedule()
          }
        })
      }
      schedule()
      return () => {
        stopped = true
        const pending = handle
        handle = null
        cancelHandle(pending)
      }
    },
    timeout(ms, run) {
      let cancelled = false
      const handle = taskApi.delay(delayMs(ms), () => {
        if (!cancelled) run()
      })
      return () => {
        cancelled = true
        cancelHandle(handle)
      }
    },
  }
}

module.exports = { createTaskTimers, defaultTimers }
