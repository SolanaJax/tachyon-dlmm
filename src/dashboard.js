import { MICRO_LAMPORTS_PER_CU } from '../config.js'
import {
  SOL,
  WINDOWS,
  defaults,
  lamports,
  sol,
  units,
  MINUTE,
  closeReason
} from '../shared/rules.js'
import { discover } from '../shared/api.js'
import { activeValues, openPosition, prepare } from '../shared/pools.js'
import { positions } from '../shared/positions.js'
import { claim, close, swapProceeds } from '../shared/actions.js'
import { $, busy, el, button, infoTable, stored, store, option, setStatus } from './dom.js'
import { errorText } from './errors.js'
import { scan, recover } from './tools.js'

const LABELS = {
  minTvl: 'Min TVL ($)',
  maxTvl: 'Max TVL ($)',
  minVolume: 'Min volume ($)',
  minFeePct: 'Min fee / active TVL (%)',
  minStep: 'Min bin step',
  maxStep: 'Max bin step',
  minCap: 'Min market cap ($)',
  maxCap: 'Max market cap ($)',
  minHolders: 'Min holders',
  minOrganic: 'Min organic score',
  timeframe: 'Timeframe'
}

const read = (key) => JSON.parse(stored(key) || '{}')
const save = (key, data) => store(key, JSON.stringify(data))
const format = (value) =>
  value == null ? 'Unknown' : units(value).toSignificantDigits(7).toFixed()
const poolLink = (pool, text) => el('a', { text, href: `https://app.meteora.ag/dlmm/${ pool }` })
const money = (value) => `$${ value.toLocaleString('en-US', { maximumFractionDigits: 2 }) }`
const status = (text) => setStatus('#status', text)

const filters = () =>
  Object.fromEntries(
    [...$('#fields').querySelectorAll('input,select')].map((node) => [
      node.name,
      node.name === 'timeframe' ? node.value : node.valueAsNumber
    ])
  )

const fields = (values) => {
  const labels = Object.entries(LABELS).map(([name, label]) => {
    const node =
      name === 'timeframe'
        ? el(
            'select',
            {},
            WINDOWS.map((w) => option(w, w))
          )
        : el('input')

    if (name !== 'timeframe') Object.assign(node, { type: 'number', step: 'any', min: 0 })

    Object.assign(node, { name, required: true, value: values[name] })

    return el('label', {}, [label, node])
  })

  $('#fields').replaceChildren(...labels)
}

const poolTable = (rows, timeframe, pick) => {
  const columns = [
    'Pool',
    'Step',
    'Base fee',
    'TVL',
    'Volume',
    'Fees',
    'Fee / active TVL',
    'Fee / TVL',
    'Market cap',
    'Holders',
    'Organic',
    ''
  ]

  const head = el(
    'tr',
    {},
    columns.map((text) => el('th', { text }))
  )

  const body = rows.map(({ pool, token, activePct }) => {
    const fees = pool.fees[timeframe]
    const values = [
      poolLink(pool.address, pool.name),
      pool.pool_config.bin_step,
      `${ pool.pool_config.base_fee_pct }%`,
      money(pool.tvl),
      money(pool.volume[timeframe]),
      money(fees),
      `${ activePct.toFixed(3) }%`,
      `${ ((100 * fees) / pool.tvl).toFixed(3) }%`,
      money(token.mcap),
      token.holderCount,
      token.organicScore.toFixed(1),
      button('Open', () => pick(pool.address))
    ]

    return el(
      'tr',
      {},
      values.map((value) => el('td', {}, [value]))
    )
  })

  return el('table', {}, [el('thead', {}, [head]), el('tbody', {}, body)])
}

const summary = (row) => {
  const { id, position, result, outSince } = row
  const { lowerBinId, upperBinId } = position.positionData
  const reason = closeReason({
    pct: result?.pct,
    outMinutes: outSince ? (Date.now() - outSince) / MINUTE : null
  })

  const stats = [
    ['Position', id],
    ['Bins', `${ lowerBinId } to ${ upperBinId }`],
    ['Range', outSince ? `Outside since ${ new Date(outSince).toLocaleString() }` : 'In range'],
    ['Deposited', format(row.deposit)],
    ['Current', format(row.current)],
    ['Unclaimed fees', format(row.fees)],
    ['PnL', result ? `${ format(result.gain) } SOL (${ result.pct.toFixed(2) }%)` : 'Unknown']
  ]

  if (reason) stats.push(['Default rule hit', reason])

  return infoTable(stats)
}

const positionAction = async (current, row, mode) => {
  const { id } = row

  if (mode === 'claim') {
    await claim(current, row)

    const data = read(id)

    if (data.paid != null && row.fees != null) {
      save(id, { ...data, paid: String(BigInt(data.paid) + row.fees) })
    }

    return
  }

  const receipt = await close(current, row, mode === 'swap')

  store(id, null)
  $('#positions').replaceChildren()

  if (!receipt) return

  try {
    await swapProceeds(current, row, receipt)
  } catch (error) {
    throw new Error(`Closed. Swap failed. Check balances. ${ errorText(error) }`)
  }
}

export const dashboard = (app) => {
  const run = (task) => async (event) => {
    event?.preventDefault()
    status('Working...')

    try {
      if (!app.client) throw new Error(app.noHelius)

      const context = {
        connection: app.connection,
        api: app.api,
        rpc: app.client.rpc,
        price: MICRO_LAMPORTS_PER_CU,
        signer: app.connected()?.signer
      }

      if (!context.signer && event?.target !== $('#filters')) throw new Error('Connect first.')

      const message = await busy($('main'), () => task(context))

      status(message)
    } catch (error) {
      setStatus('#status', errorText(error), 'error')
    }
  }

  const submit = (selector, task) => $(selector).addEventListener('submit', run(task))
  const clear = (selector) => $(selector).replaceChildren()
  const pick = (address) => {
    $('#address').value = address
    clear('#range')
    app.showTab('open')
  }

  fields({ ...defaults.filters, ...read('filters') })
  $('#fields').onchange = () => save('filters', filters())
  $('#reset').onclick = () => {
    fields(defaults.filters)
    save('filters', defaults.filters)
    clear('#pools')
  }

  submit('#filters', async (context) => {
    const config = { ...defaults, filters: filters() }

    save('filters', config.filters)
    clear('#pools')

    const rows = await discover(context.api, config, activeValues(context.connection))

    $('#pools').replaceChildren(poolTable(rows, config.filters.timeframe, pick))

    return `${ rows.length } matching pools`
  })

  $('#plan').oninput = () => clear('#range')
  submit('#plan', async (context) => {
    clear('#range')

    const pool = $('#address').value.trim()
    const amount = lamports($('#amount').value)
    const plan = await prepare(
      context.connection,
      pool,
      $('#strategy').value,
      $('#bins').valueAsNumber
    )

    const text = `${ sol(amount) } SOL · ${ plan.low } to ${ plan.high } SOL per token`

    const open = run(async (current) => {
      const id = await openPosition(current, plan, amount)

      save(id, { deposit: String(amount), paid: '0', opened: Date.now() })
      clear('#range')

      return `Opened ${ id }. Refresh Positions to see it.`
    })

    $('#range').replaceChildren(
      el('div', { className: 'card' }, [
        el('p', { text }),
        poolLink(pool, pool),
        el('p', { text: 'Network fees and account rent apply.' }),
        button('Open position', open)
      ])
    )

    return 'Review the range before signing.'
  })

  const refresh = async (context) => {
    clear('#positions')

    const rows = await positions(context, read)

    const cards = rows.map((row) => {
      save(row.id, { ...read(row.id), outSince: row.outSince })

      const act = (label, mode) =>
        button(
          label,
          run(async (current) => {
            await positionAction(current, row, mode)
            await refresh(current)

            return `${ label } complete`
          })
        )

      const actions = [act('Claim fees', 'claim'), act('Close', 'close')]

      if (row.mints.includes(SOL)) actions.push(act('Close and swap to SOL', 'swap'))

      return el('article', { className: 'card' }, [
        poolLink(row.pool, row.name),
        summary(row),
        el('div', { className: 'row' }, actions)
      ])
    })

    $('#positions').replaceChildren(...cards)

    return `${ rows.length } open positions`
  }

  $('#refresh').onclick = run(refresh)
  $('#scan').oninput = () => clear('#accounts')
  submit('#scan', async (context) => {
    clear('#accounts')

    const burn = $('#burn').checked
    const threshold = $('#dust').value
    const rows = await scan(context, burn, threshold)
    const total = rows.reduce((sum, row) => sum + row.rent, 0n)

    if (!rows.length) return 'No eligible accounts.'

    const lines = rows.map((row) => [
      row.address,
      row.amount ? `Burn ${ units(row.amount, row.decimals) } of ${ row.mint }` : 'Empty'
    ])

    const execute = run(async (current) => {
      clear('#accounts')
      await recover(current, rows, burn, threshold)

      return 'Accounts closed.'
    })

    const label = rows.some((row) => row.amount)
      ? 'Burn dust and close'
      : 'Close empty accounts'

    $('#accounts').replaceChildren(infoTable(lines), button(label, execute))

    return `Recover ${ sol(total) } SOL before fees for ${ rows.length } transactions.`
  })

  app.walletListeners.push(() => {
    clear('#positions')
    clear('#range')
    clear('#accounts')
  })
}
