import { discover } from '../shared/api.js'
import { claim, close, swapProceeds } from '../shared/actions.js'
import { activeValues, openPosition, prepare } from '../shared/pools.js'
import { owned, positions } from '../shared/positions.js'
import { MINUTE, SOL, breaker, closeReason, lamports, size, sol } from '../shared/rules.js'
import { loadState, saveState } from './state.js'

export const createBot = async ({ context, config, path, dry, notify }) => {
  const state = await loadState(path)
  const owner = context.signer.address

  if (state.owner && state.owner !== owner)
    throw new Error('State belongs to a different signer')

  state.owner = owner

  const save = () => saveState(path, state)
  const log = (message) => console.log(`${ dry ? '[dry run] ' : '' }${ message }`)

  const report = async (message) => {
    log(message)

    if (!dry && notify) await notify(message)
  }

  const record = async (event) => {
    const prior = state.circuit.until

    state.circuit = breaker(state.circuit, event, Date.now(), config)
    await save()

    if (state.circuit.until > prior) {
      await report(`Deploys paused until ${ new Date(state.circuit.until).toISOString() }`)
    }
  }

  const failure = async (error) => {
    await record('error')
    await report(`Error: ${ error.message.replace(/https?:\/\/\S+/g, '[URL]') }`)
  }

  const deploy = async () => {
    if (Date.now() < state.circuit.until) return log('Deploys paused')

    const [rows, balance] = await Promise.all([
      owned(context),
      context.rpc.getBalance(owner, { commitment: 'confirmed' }).send()
    ])

    if (rows.length >= config.maxPositions) return log('At position limit')

    const amount = size(balance.value, config)

    if (!amount) return log('Below deployment floor')

    const list = await discover(context.api, config, activeValues(context.connection))
    const held = new Set([...rows, ...Object.values(state.open)].map((row) => row.pool))

    if (held.size >= config.maxPositions) return log('At position limit')

    const best = list.find(({ pool }) => !held.has(pool.address))

    if (!best) return log('No new pool passed')

    const pool = best.pool.address
    const plan = await prepare(context.connection, pool, config.strategy, config.binsBelow)
    const details = `${ sol(amount) } SOL into ${ pool } (${ plan.low } to ${ plan.high })`

    if (dry) return log(`Would deploy ${ details }`)

    const reserve = lamports(config.gasReserve)
    const id = await openPosition({ ...context, reserve }, plan, amount)

    state.open[id] = {
      pool,
      opened: Date.now(),
      deposit: String(amount),
      paid: '0',
      outSince: null
    }

    await save()
    await report(`Deployed ${ details } in ${ id }`)
  }

  const exit = async (row, reason) => {
    const gain = row.result?.gain
    const pnl = gain == null ? 'unknown' : `${ sol(gain) } SOL`
    const details = `${ row.id } for ${ reason }, PnL ${ pnl }`

    if (dry) return log(`Would close ${ details } and swap proceeds`)

    const convert = row.mints.includes(SOL)
    const receipt = await close(context, row, convert)
    const entry = {
      id: row.id,
      pool: row.pool,
      time: Date.now(),
      reason,
      pnlLamports: gain ?? null,
      pct: row.result?.pct ?? null,
      swap: convert ? 'pending' : 'non-SOL pair'
    }

    delete state.open[row.id]
    state.history.push(entry)

    const outcome = gain == null ? 'unknown' : gain < 0n ? 'loss' : 'win'

    await record(outcome)
    await report(`Closed ${ details }`)

    if (!convert) return

    try {
      const amount = await swapProceeds(context, row, receipt)

      entry.swap = amount > 0n ? 'sent' : 'no proceeds'
    } catch (error) {
      entry.swap = 'check balances'
      throw new Error(`Closed ${ row.id }. Check swap for ${ receipt.mint }. ${ error.message }`)
    } finally {
      await save()
    }
  }

  const manageOne = async (row) => {
    const saved = state.open[row.id]
    const age = row.opened ? (Date.now() - row.opened) / MINUTE : 0
    const outMinutes = row.outSince ? (Date.now() - row.outSince) / MINUTE : null
    const stats = { pct: row.result?.pct, age, outMinutes }
    const reason = closeReason(stats, config)

    if (reason) return exit(row, reason)

    if (age > config.minAgeMinutes) {
      const daily = await context.api.daily(row.pool)
      const feeReason = closeReason({ ...stats, daily }, config)

      if (feeReason) return exit(row, feeReason)
    }

    if (row.feeUsd == null || row.feeUsd <= config.claimMinUsd) return

    if (dry) return log(`Would claim fees for ${ row.id }`)

    await claim(context, row)

    if (saved.paid != null) saved.paid = String(BigInt(saved.paid) + row.fees)

    await save()
    log(`Claimed fees for ${ row.id }`)
  }

  const manage = async () => {
    const errors = []
    const rows = await positions(
      context,
      (id) => state.open[id],
      (error) => errors.push(error)
    )

    for (const error of errors) await failure(error)

    for (const id of Object.keys(state.open)) {
      if (rows.some((row) => row.id === id)) continue

      const info = await context.rpc
        .getAccountInfo(id, { encoding: 'base64', commitment: 'confirmed' })
        .send()

      if (!info.value) delete state.open[id]
    }

    for (const row of rows) {
      state.open[row.id] = {
        ...state.open[row.id],
        pool: row.pool,
        opened: row.opened,
        outSince: row.outSince
      }
    }

    await save()
    log(`Managing ${ rows.length } positions`)

    for (const row of rows) {
      try {
        await manageOne(row)
      } catch (error) {
        await failure(error)
      }
    }
  }

  return { manage, deploy, failure }
}
