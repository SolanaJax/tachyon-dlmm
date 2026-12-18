import Decimal from 'decimal.js'
import defaults from '../bot/config.example.json' with { type: 'json' }

export { defaults }

export const SOL = 'So11111111111111111111111111111111111111112'
export const WINDOWS = ['5m', '30m', '1h', '2h', '4h', '12h', '24h']
export const MINUTE = 60_000
export const units = (amount, decimals = 9) =>
  new Decimal(String(amount)).div(new Decimal(10).pow(decimals))

export const sol = (amount) => units(amount).toFixed()

export const lamports = (amount) => {
  const value = new Decimal(amount).mul(1e9)

  if (!value.isInteger() || value.isNegative()) throw new Error('Invalid SOL amount')

  return BigInt(value.toFixed())
}

export const size = (balance, config) => {
  const available = balance - lamports(config.gasReserve)
  const floor = lamports(config.deployAmountSol)
  const cap = lamports(config.maxDeployAmount)

  if (available < floor || cap < floor) return 0n

  const fraction = new Decimal(config.positionSizePct)
  const target = BigInt(fraction.times(String(available)).floor().toFixed())

  return [available, cap, target < floor ? floor : target].reduce((a, b) => (a < b ? a : b))
}

export const pnl = (deposit, current, fees, paid = 0n) => {
  if (!deposit || current == null || fees == null) return null

  const gain = current + fees + paid - deposit
  const pct = new Decimal(String(gain)).mul(100).div(String(deposit)).toNumber()

  return { gain, pct }
}

const RULES = [
  ['stop loss', (p, c) => p.pct != null && p.pct < c.stopLossPct],
  ['take profit', (p, c) => p.pct != null && p.pct > c.takeProfitPct],
  ['out of range', (p, c) => p.outMinutes != null && p.outMinutes >= c.outMinutes],
  [
    'low fees',
    (p, c) => p.age > c.minAgeMinutes && p.daily != null && p.daily < c.minDailyFeePct
  ]
]

export const closeReason = (position, config = defaults) =>
  RULES.find(([, matches]) => matches(position, config))?.[0] ?? null

export const breaker = (state, event, now, config = defaults) => {
  const cutoff = now - config.errorMinutes * MINUTE
  const errors = state.errors.filter((time) => time > cutoff)
  const losses = event === 'loss' ? state.losses + 1 : state.losses

  if (event === 'error') errors.push(now)

  const trip = losses >= config.lossLimit || errors.length >= config.errorLimit

  if (trip) {
    return { losses: 0, errors: [], until: now + config.pauseMinutes * MINUTE }
  }

  return { losses: event === 'win' ? 0 : losses, errors, until: state.until }
}

const between = (value, min, max) => Number.isFinite(value) && value >= min && value <= max

export const poolMatches = (pool, filters) =>
  [pool.token_x.address, pool.token_y.address].includes(SOL) &&
  !pool.is_blacklisted &&
  between(pool.tvl, filters.minTvl, filters.maxTvl) &&
  between(pool.pool_config.bin_step, filters.minStep, filters.maxStep) &&
  pool.volume[filters.timeframe] >= filters.minVolume

export const screen = (rows, config = defaults) => {
  const { filters, blockedMints, blockedDeployers } = config

  const eligible = ({ pool, token, activePct }) =>
    poolMatches(pool, filters) &&
    token &&
    !blockedMints.includes(token.id) &&
    (!blockedDeployers.length || (token.dev && !blockedDeployers.includes(token.dev))) &&
    between(token.mcap, filters.minCap, filters.maxCap) &&
    Number.isFinite(token.holderCount) &&
    token.holderCount >= filters.minHolders &&
    Number.isFinite(token.organicScore) &&
    token.organicScore >= filters.minOrganic &&
    Number.isFinite(activePct) &&
    activePct >= filters.minFeePct

  return rows.filter(eligible).sort((a, b) => b.activePct - a.activePct)
}
