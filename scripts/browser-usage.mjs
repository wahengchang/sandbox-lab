#!/usr/bin/env node
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const counters = ['uncachedInput', 'cachedInput', 'output']
const fields = ['role', 'model', 'rateVersion', ...counters]

// A request ID must identify the same provider request across all source records.
export function calculateUsage({ requests, rates = [], expectedRoles = [] }) {
  if (!Array.isArray(requests) || !Array.isArray(rates))
    throw new Error('requests and rates must be arrays')
  if (
    !Array.isArray(expectedRoles) ||
    expectedRoles.some((role) => typeof role !== 'string' || !role) ||
    new Set(expectedRoles).size !== expectedRoles.length
  )
    throw new Error('expectedRoles must contain unique nonempty strings')
  const rateMap = new Map()
  for (const rate of rates) {
    if (
      !rate ||
      typeof rate.model !== 'string' ||
      !rate.model ||
      typeof rate.rateVersion !== 'string' ||
      !rate.rateVersion
    )
      throw new Error('rate needs model and rateVersion')
    const key = JSON.stringify([rate.model, rate.rateVersion])
    if (rateMap.has(key)) throw new Error('duplicate rate')
    for (const field of counters) {
      if (rate[field] != null && (!Number.isFinite(rate[field]) || rate[field] < 0))
        throw new Error(`invalid rate ${field}`)
    }
    rateMap.set(key, rate)
  }
  const unique = new Map()
  for (const row of requests) {
    if (!row || typeof row.requestId !== 'string' || !row.requestId)
      throw new Error('requestId required; cannot deduplicate')
    for (const field of ['role', 'model', 'rateVersion']) {
      if (row[field] != null && (typeof row[field] !== 'string' || !row[field]))
        throw new Error(`invalid ${field}`)
    }
    for (const field of counters) {
      if (row[field] != null && (!Number.isSafeInteger(row[field]) || row[field] < 0))
        throw new Error(`invalid ${field}`)
    }
    const prev = unique.get(row.requestId) ?? { requestId: row.requestId }
    for (const field of fields) {
      if (row[field] == null) continue
      if (prev[field] != null && prev[field] !== row[field])
        throw new Error(`conflicting ${field} for request ${row.requestId}`)
      prev[field] = row[field]
    }
    unique.set(row.requestId, prev)
  }
  function summarize(rows) {
    const result = { requestCount: rows.length }
    for (const field of counters) {
      const missing = rows.filter((row) => row[field] == null).length
      result[field] = { known: rows.reduce((sum, row) => sum + (row[field] ?? 0), 0), missing }
    }
    result.totalTokens = counters.some((field) => result[field].missing)
      ? null
      : counters.reduce((sum, field) => sum + result[field].known, 0)
    let knownUsd = 0
    let missing = 0
    for (const row of rows) {
      const rate = rateMap.get(JSON.stringify([row.model, row.rateVersion]))
      if (!rate || counters.some((field) => row[field] == null || rate[field] == null)) {
        missing++
      } else {
        knownUsd += counters.reduce((sum, field) => sum + (row[field] * rate[field]) / 1_000_000, 0)
      }
    }
    result.costUsd = { known: knownUsd, missing, total: missing ? null : knownUsd }
    return result
  }
  const rows = [...unique.values()]
  const groups = new Map()
  for (const row of rows) {
    const key = JSON.stringify([row.role ?? null, row.model ?? null, row.rateVersion ?? null])
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(row)
  }
  const missingRoles = expectedRoles.filter((role) => !rows.some((row) => row.role === role))
  const total = summarize(rows)
  if (!rows.length || missingRoles.length) {
    total.totalTokens = null
    total.costUsd.total = null
  }
  return {
    expectedRoles,
    missingRoles,
    sourceRecordCount: requests.length,
    deduplicatedRecordCount: requests.length - rows.length,
    groups: [...groups].map(([key, group]) => {
      const [role, model, rateVersion] = JSON.parse(key)
      return { role, model, rateVersion, ...summarize(group) }
    }),
    total,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const input = process.argv[2]
      ? await readFile(process.argv[2], 'utf8')
      : await new Promise((resolve, reject) => {
          let data = ''
          process.stdin.setEncoding('utf8')
          process.stdin.on('data', (chunk) => {
            data += chunk
          })
          process.stdin.on('end', () => resolve(data))
          process.stdin.on('error', reject)
        })
    process.stdout.write(`${JSON.stringify(calculateUsage(JSON.parse(input)), null, 2)}\n`)
  } catch (error) {
    process.stderr.write(`${error.message}\n`)
    process.exitCode = 1
  }
}
