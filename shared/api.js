import { SOL, WINDOWS, poolMatches, screen } from './rules.js'

export const HELIUS = 'https://mainnet.helius-rpc.com/'
export const heliusUrl = (key) => `${ HELIUS }?api-key=${ encodeURIComponent(key) }`

const METEORA = 'https://dlmm.datapi.meteora.ag'
const JUPITER = 'https://api.jup.ag'
const FIXTURES = 'http://127.0.0.1:8943'
export const FORK = 'http://127.0.0.1:8931'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const get = async (base, path, params = {}, retries = 2) => {
  const url = new URL(path, base)

  url.search = new URLSearchParams(params)

  const response = await fetch(url, { signal: AbortSignal.timeout(20000) })

  if (response.status === 429 && retries) {
    await sleep(1200)

    return get(base, path, params, retries - 1)
  }

  if (!response.ok) throw new Error(`${ path } failed (${ response.status })`)

  return response.json()
}

export const batches = async (items, count, task) => {
  const results = []

  for (let index = 0; index < items.length; index += count) {
    results.push(...(await task(items.slice(index, index + count))))
  }

  return results
}

export const createApi = (fork = false) => {
  const meteora = fork ? FIXTURES : METEORA
  const jupiter = fork ? FIXTURES : JUPITER

  const tokens = async (mints) => {
    const rows = await batches([...new Set(mints)], 50, (group) =>
      get(jupiter, '/tokens/v2/search', { query: group.join(',') })
    )

    return new Map(rows.map((token) => [token.id, token]))
  }

  const history = async (pool, user, page = 1) => {
    const result = await get(meteora, `/positions/${ pool }/pnl`, { user, status: 'open', page })

    if (!result.hasNext) return result.positions

    return [...result.positions, ...(await history(pool, user, page + 1))]
  }

  const recent = async (pool) => {
    const path = `/pools/${ pool.address }/volume/history`
    const { data } = await get(meteora, path, { timeframe: '5m' })
    const boundary = Math.floor(Date.now() / 300000) * 300
    const bucket = data.findLast((item) => item.timestamp < boundary)

    if (!bucket || bucket.timestamp < boundary - 300) return

    pool.volume['5m'] = bucket.volume
    pool.fees['5m'] = bucket.fees
  }

  const pools = async (filters) => {
    const { minTvl, maxTvl, minStep, maxStep, minVolume, timeframe } = filters

    if (!WINDOWS.includes(timeframe)) throw new Error('Invalid timeframe')

    const conditions = [
      `tvl>=${ minTvl }`,
      `tvl<=${ maxTvl }`,
      `bin_step>=${ minStep }`,
      `bin_step<=${ maxStep }`,
      `volume_${ timeframe === '5m' ? '30m' : timeframe }>=${ minVolume }`
    ]

    const params = { filter_by: conditions.join('&&'), query: SOL, page_size: 1000 }
    const first = await get(meteora, '/pools', params)
    const pages = Array.from({ length: Math.max(0, first.pages - 1) }, (_, i) => i + 2)
    const rest = await batches(pages, 4, (group) =>
      Promise.all(group.map((page) => get(meteora, '/pools', { ...params, page })))
    )

    const unique = new Map(
      [first, ...rest].flatMap((page) => page.data.map((p) => [p.address, p]))
    )

    const list = [...unique.values()]

    if (timeframe === '5m') {
      await batches(
        list.filter((p) => p.volume['5m'] == null),
        5,
        async (group) => {
          await sleep(210)

          return Promise.all(group.map(recent))
        }
      )
    }

    return list.filter((pool) => poolMatches(pool, filters))
  }

  const swap = (inputMint, amount, taker) =>
    get(jupiter, '/swap/v2/build', {
      inputMint,
      outputMint: SOL,
      amount: String(amount),
      taker,
      slippageBps: 50,
      maxAccounts: 32
    })

  const daily = async (pool) => (await get(meteora, `/pools/${ pool }`)).fee_tvl_ratio['24h']

  return { tokens, pools, daily, history, swap }
}

export const discover = async (api, config, activeValues) => {
  const pools = await api.pools(config.filters)
  const mint = (pool) =>
    pool.token_x.address === SOL ? pool.token_y.address : pool.token_x.address

  const [values, tokens] = await Promise.all([
    activeValues(pools),
    api.tokens(pools.map(mint))
  ])

  const rows = pools.map((pool, i) => ({
    pool,
    token: tokens.get(mint(pool)),
    activeTvl: values[i],
    activePct: values[i] > 0 ? (100 * pool.fees[config.filters.timeframe]) / values[i] : null
  }))

  return screen(rows, config)
}
