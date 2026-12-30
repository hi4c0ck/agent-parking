import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  aggregateCronStatus,
  cronStatusColor,
  getCronJobState,
  getCronTooltipPage,
} from '../../../src/shared/cron-status.js'

const job = (st, on = true, last = '') => ({ st, on, last })

test('job state distinguishes running from scheduled and inactive states', () => {
  assert.equal(getCronJobState(job('running')), 'running')
  assert.equal(getCronJobState(job('scheduled')), 'scheduled')
  assert.equal(getCronJobState(job('paused')), 'paused')
  assert.equal(getCronJobState(job('completed')), 'completed')
  assert.equal(getCronJobState(job('scheduled', false)), 'disabled')
  assert.equal(getCronJobState(job('unknown')), 'unknown')
  assert.equal(getCronJobState(job('running'), true), 'silenced')
})

test('aggregate status reflects running, scheduled, mixed, idle and parked', () => {
  assert.equal(aggregateCronStatus([job('running'), job('scheduled')]), 'running')
  assert.equal(aggregateCronStatus([job('scheduled'), job('scheduled')]), 'scheduled')
  assert.equal(aggregateCronStatus([job('scheduled'), job('paused')]), 'mixed')
  assert.equal(aggregateCronStatus([job('paused'), job('completed'), job('scheduled', false)]), 'idle')
  assert.equal(aggregateCronStatus([job('unknown')]), 'unknown')
  assert.equal(aggregateCronStatus([job('running')], true), 'silenced')
  assert.equal(aggregateCronStatus([]), 'idle')
})

test('marker tint uses distinct semantic colors for running and scheduled', () => {
  assert.equal(cronStatusColor('running'), '#4bdd94')
  assert.equal(cronStatusColor('scheduled'), '#58a6ff')
  assert.equal(cronStatusColor('mixed'), '#e8b93c')
  assert.equal(cronStatusColor('silenced'), '#e5484d')
  assert.equal(cronStatusColor('idle', '#777'), '#777')
})

test('seven jobs at the standard pane height paginate 6 + 1 and start on page one', () => {
  const first = getCronTooltipPage(7, 188, 10000, 10000)
  assert.deepEqual(first, { perPage: 6, pages: 2, page: 0 })
  assert.equal(getCronTooltipPage(7, 188, 16999, 10000).page, 0)
  assert.equal(getCronTooltipPage(7, 188, 17000, 10000).page, 1)
  assert.equal(getCronTooltipPage(7, 188, 24000, 10000).page, 0)
})

test('one page remains stable for 1 and 6 jobs; 12 jobs fit two pages', () => {
  assert.equal(getCronTooltipPage(1, 188, 90000, 10000).page, 0)
  assert.equal(getCronTooltipPage(6, 188, 90000, 10000).pages, 1)
  assert.deepEqual(getCronTooltipPage(12, 188, 10000, 10000), {
    perPage: 6, pages: 2, page: 0,
  })
})

test('module-level renderer receives the component-owned tooltip timer', () => {
  const source = readFileSync(resolve('src/desktop/plugin.js'), 'utf8')
  const start = source.indexOf('function drawParking(')
  const end = source.indexOf('// ================= DRIVE MODE', start)
  assert.ok(start >= 0 && end > start, 'drawParking source block must exist')
  const renderer = source.slice(start, end)
  assert.match(renderer, /function drawParking\([^)]*\btipStart\b/)
  assert.match(renderer, /drawHoverTip\([^;]*\btNow, tipStart\)/)
  assert.doesNotMatch(renderer, /tipStartRef/)
  assert.match(source, /zoo, tip, tipStartRef\.current, effectsRef\.current\.on/)
})
