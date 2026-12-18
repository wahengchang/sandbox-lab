import test from 'node:test'
import assert from 'node:assert/strict'
import { calculateUsage } from '../scripts/browser-usage.mjs'

const rate = { model: 'm', rateVersion: 'v', uncachedInput: 8, cachedInput: 0.4, output: 40 }
const base = {
  requestId: 'a',
  role: 'controller',
  model: 'm',
  rateVersion: 'v',
  uncachedInput: 10,
  cachedInput: 100,
  output: 1,
}

test('deduplicates parent and worker records and groups by role, model, rate version', () => {
  const result = calculateUsage({
    requests: [base, { ...base }, { ...base, requestId: 'b', role: 'worker', output: 0 }],
    rates: [rate],
  })
  assert.equal(result.deduplicatedRecordCount, 1)
  assert.equal(result.groups.length, 2)
  assert.equal(result.total.requestCount, 2)
  assert.equal(result.total.totalTokens, 221)
  assert.ok(Math.abs(result.total.costUsd.total - 0.00028) < 1e-12)
})

test('merges complementary records but rejects conflicting attribution or counts', () => {
  const result = calculateUsage({
    requests: [
      { requestId: 'a', role: 'worker', uncachedInput: 0 },
      { requestId: 'a', model: 'm', cachedInput: 0, output: 0 },
    ],
  })
  assert.equal(result.total.totalTokens, 0)
  assert.equal(result.groups[0].role, 'worker')
  assert.throws(
    () => calculateUsage({ requests: [base, { ...base, role: 'worker' }] }),
    /conflicting role/,
  )
  assert.throws(
    () => calculateUsage({ requests: [base, { ...base, output: 2 }] }),
    /conflicting output/,
  )
})

test('unknown is distinct from zero and makes totals incomplete', () => {
  const result = calculateUsage({
    requests: [
      { ...base, requestId: 'a', output: null },
      { ...base, requestId: 'b', output: 0 },
    ],
    rates: [rate],
  })
  assert.deepEqual(result.total.output, { known: 0, missing: 1 })
  assert.equal(result.total.totalTokens, null)
  assert.equal(result.total.costUsd.missing, 1)
  assert.equal(result.total.costUsd.total, null)
  assert.equal(calculateUsage({ requests: [base] }).total.costUsd.total, null)
})

test('rejects missing IDs, invalid counters and duplicate rates', () => {
  assert.throws(() => calculateUsage({ requests: [{}] }), /requestId/)
  assert.throws(() => calculateUsage({ requests: [{ ...base, cachedInput: -1 }] }), /invalid/)
  assert.throws(() => calculateUsage({ requests: [base], rates: [rate, rate] }), /duplicate rate/)
})

test('expected roles and empty inputs cannot appear complete', () => {
  const result = calculateUsage({
    requests: [base],
    rates: [rate],
    expectedRoles: ['controller', 'worker'],
  })
  assert.deepEqual(result.missingRoles, ['worker'])
  assert.equal(result.total.totalTokens, null)
  assert.equal(result.total.costUsd.total, null)
  const empty = calculateUsage({ requests: [] })
  assert.equal(empty.total.totalTokens, null)
  assert.equal(empty.total.costUsd.total, null)
  assert.throws(
    () => calculateUsage({ requests: [], expectedRoles: ['worker', 'worker'] }),
    /expectedRoles/,
  )
})
