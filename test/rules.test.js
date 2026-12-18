import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SOL,
  MINUTE,
  defaults,
  screen,
  closeReason,
  breaker,
  size,
  pnl,
  lamports,
  sol
} from '../shared/rules.js'

const pool = {
  token_x: { address: 'mint' },
  token_y: { address: SOL },
  pool_config: { bin_step: 80 },
  tvl: 10000,
  volume: { '30m': 500, '1h': 499 }
}
const token = { id: 'mint', dev: 'creator', mcap: 150000, holderCount: 500, organicScore: 65 }
const row = { pool, token, activePct: 0.05 }

test('screen includes both endpoints and sorts by active fee percentage', () => {
  const high = {
    ...row,
    activePct: 0.06,
    token: { ...token, mcap: 10000000 },
    pool: {
      ...pool,
      tvl: 150000,
      pool_config: { bin_step: 125 },
      token_x: pool.token_y,
      token_y: pool.token_x
    }
  }

  assert.deepEqual(screen([row, high]), [high, row])
})

test('screen excludes non-SOL, low metrics, missing data and blocked pools', () => {
  const invalid = [
    { token_y: { address: 'other' } },
    { tvl: 9999 },
    { tvl: 150001 },
    { volume: { '30m': 499 } },
    { pool_config: { bin_step: 79 } },
    { pool_config: { bin_step: 126 } },
    { is_blacklisted: true }
  ]

  for (const change of invalid) {
    assert.deepEqual(screen([{ ...row, pool: { ...pool, ...change } }]), [])
  }

  const weak = [
    { mcap: 149999 },
    { mcap: 10000001 },
    { holderCount: 499 },
    { organicScore: 64 },
    { mcap: null }
  ]

  for (const change of weak) {
    assert.deepEqual(screen([{ ...row, token: { ...token, ...change } }]), [])
  }

  assert.deepEqual(
    screen([
      { ...row, activePct: 0.049 },
      { ...row, token: null }
    ]),
    []
  )

  assert.deepEqual(screen([row], { ...defaults, blockedMints: ['mint'] }), [])
  assert.deepEqual(screen([row], { ...defaults, blockedDeployers: ['creator'] }), [])
  assert.deepEqual(
    screen([row], { ...defaults, filters: { ...defaults.filters, timeframe: '1h' } }),
    []
  )
})

test('close picks the first matching rule', () => {
  const stale = { age: 61, daily: 6, outMinutes: 30 }

  assert.equal(closeReason({ ...stale, pct: -8.01 }), 'stop loss')
  assert.equal(closeReason({ ...stale, pct: 3.01 }), 'take profit')
  assert.equal(closeReason(stale), 'out of range')
  assert.equal(closeReason({ ...stale, outMinutes: 29.9 }), 'low fees')
  assert.equal(closeReason({ pct: -9 }, { ...defaults, takeProfitPct: -100 }), 'stop loss')
})

test('strict thresholds, unknown values and exact times', () => {
  for (const point of [
    { pct: -8 },
    { pct: 3 },
    { pct: null },
    { age: 60, daily: 6 },
    { age: 61, daily: 7 },
    { age: 61, daily: null },
    { outMinutes: 29.99 },
    {}
  ])
    assert.equal(closeReason(point), null)

  assert.equal(closeReason({ age: 60.01, daily: 0 }), 'low fees')
  assert.equal(closeReason({ outMinutes: 30 }), 'out of range')
})

test('sizing keeps reserve, applies floor, rounds down and caps', () => {
  const cases = [
    ['0.1', '0'],
    ['1.099999999', '0'],
    ['1.1', '1'],
    ['2', '1'],
    ['10.100000003', '3'],
    ['10.100000004', '3.000000001'],
    ['200', '50']
  ]

  for (const [balance, expected] of cases) {
    assert.equal(sol(size(lamports(balance), defaults)), expected)
  }

  assert.equal(size(2100000000n, { ...defaults, positionSizePct: 2 }), 2000000000n)
  assert.throws(() => lamports('1.0000000001'))
  assert.throws(() => lamports('-1'))
  assert.equal(lamports('9007199.254740993'), 9007199254740993n)
})

const initial = { losses: 0, errors: [], until: 0 }
const run = (events) => events.reduce((s, event, i) => breaker(s, event, i * MINUTE), initial)

test('three losses trip, a win resets, errors do not reset losses', () => {
  assert.equal(run(['loss', 'loss']).until, 0)
  assert.equal(run(['loss', 'loss', 'win', 'loss']).losses, 1)
  assert.deepEqual(run(['loss', 'error', 'loss', 'loss']), { ...initial, until: 63 * MINUTE })
})

test('five recent errors trip, errors expire at ten minutes', () => {
  const four = run(Array(4).fill('error'))

  assert.equal(four.until, 0)
  assert.equal(breaker(four, 'error', 10 * MINUTE).until, 0)
  assert.equal(breaker(four, 'error', 10 * MINUTE - 1).until, 70 * MINUTE - 1)
  assert.deepEqual(four.errors, [0, MINUTE, 2 * MINUTE, 3 * MINUTE])
})

test('PnL includes paid and pending fees exactly once', () => {
  assert.deepEqual(pnl(100n, 90n, 3n, 2n), { gain: -5n, pct: -5 })
  assert.deepEqual(pnl(10n, 11n, 1n), { gain: 2n, pct: 20 })
  assert.equal(pnl(0n, 1n, 1n), null)
  assert.equal(pnl(10n, null, 0n), null)
  assert.equal(pnl(10n, 1n, null), null)
})
