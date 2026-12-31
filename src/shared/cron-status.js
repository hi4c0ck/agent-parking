// Cron marker and tooltip state helpers shared by the Desktop renderer and tests.

const STATUS_COLORS = Object.freeze({
  silenced: '#e5484d',
  running: '#4bdd94',
  scheduled: '#58a6ff',
  mixed: '#e8b93c',
})

export function getCronJobState(job, parked = false) {
  if (parked) return 'silenced'
  if (!job || typeof job !== 'object') return 'unknown'

  const state = String(job.st || '').toLowerCase()
  if (state === 'running') return 'running'
  if (state === 'scheduled' && job.on !== false) return 'scheduled'
  if (state === 'paused') return 'paused'
  if (state === 'completed') return 'completed'
  if (job.on === false) return 'disabled'
  return 'unknown'
}

export function aggregateCronStatus(jobs, parked = false) {
  if (parked) return 'silenced'
  if (!Array.isArray(jobs) || jobs.length === 0) return 'idle'

  const states = jobs.map((job) => getCronJobState(job, false))
  if (states.includes('running')) return 'running'

  const scheduled = states.filter((state) => state === 'scheduled').length
  const inactive = states.some((state) =>
    state === 'paused' || state === 'disabled' || state === 'completed'
  )
  const unknown = states.includes('unknown')

  if (scheduled > 0) return (inactive || unknown) ? 'mixed' : 'scheduled'
  if (unknown) return 'unknown'
  return 'idle'
}

export function cronStatusColor(status, muted = '#7c8698') {
  return STATUS_COLORS[status] || muted
}

export function getCronTooltipPage(rowCount, paneHeight, now, startedAt, pageDurationMs = 7000) {
  const count = Number.isFinite(rowCount) ? Math.max(0, Math.floor(rowCount)) : 0
  const height = Number.isFinite(paneHeight) ? paneHeight : 0
  const perPage = Math.max(1, Math.min(10, Math.floor((height - 2 * 8 - 20) / (2 * 11))))
  const pages = Math.max(1, Math.ceil(count / perPage))
  const currentTime = Number.isFinite(now) ? now : 0
  const startTime = Number.isFinite(startedAt) ? startedAt : currentTime
  const duration = Number.isFinite(pageDurationMs) && pageDurationMs > 0 ? pageDurationMs : 7000
  const elapsed = Math.max(0, currentTime - startTime)
  const page = pages > 1 ? Math.floor(elapsed / duration) % pages : 0
  return { perPage, pages, page }
}
