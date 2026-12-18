import { PublicKey } from '@solana/web3.js'
import Decimal from 'decimal.js'
import { DLMM } from '#sdk'
import { SOL, pnl, units } from './rules.js'

export const owned = async ({ connection, signer }) => {
  const groups = await DLMM.getAllLbPairPositionsByUser(
    connection,
    new PublicKey(signer.address)
  )

  return [...groups.values()].flatMap((group) =>
    group.lbPairPositionsData.map((position) => {
      const { lowerBinId, upperBinId } = position.positionData
      const active = group.lbPair.activeId

      return {
        id: String(position.publicKey),
        pool: String(group.publicKey),
        group,
        position,
        mints: [String(group.tokenX.publicKey), String(group.tokenY.publicKey)],
        outside: active < lowerBinId || active > upperBinId
      }
    })
  )
}

const fromSol = (value) =>
  value == null ? null : BigInt(new Decimal(value).mul(1e9).round().toFixed())

const basis = (record) => {
  if (!record) return {}

  const deposit = fromSol(record?.allTimeDeposits?.total?.sol)
  const withdrawals = fromSol(record?.allTimeWithdrawals?.total?.sol)
  const fees = fromSol(record?.allTimeFees?.total?.sol)
  const created = record.createdAt

  return {
    deposit,
    paid: fees == null || withdrawals == null ? null : withdrawals + fees,
    opened: created && created < 1e12 ? created * 1000 : created
  }
}

const evaluate = (row, tokens, saved, record) => {
  const { tokenX, tokenY } = row.group
  const [x, y] = row.mints.map((mint) => tokens.get(mint))
  const data = row.position.positionData
  const solPrice = tokens.get(SOL)?.usdPrice

  const value = (a, b) => {
    const missingPrice = (!x?.usdPrice && !a.isZero()) || (!y?.usdPrice && !b.isZero())

    if (!solPrice || missingPrice) return null

    const usd = units(a, tokenX.mint.decimals)
      .mul(x?.usdPrice ?? 0)
      .plus(units(b, tokenY.mint.decimals).mul(y?.usdPrice ?? 0))

    return fromSol(usd.div(solPrice))
  }

  const current = value(
    data.totalXAmountExcludeTransferFee,
    data.totalYAmountExcludeTransferFee
  )

  const fees = value(data.feeXExcludeTransferFee, data.feeYExcludeTransferFee)
  const indexed = basis(record)
  const deposit = saved?.deposit ? BigInt(saved.deposit) : indexed.deposit
  const paid = saved?.paid != null ? BigInt(saved.paid) : indexed.paid
  const result = paid == null ? null : pnl(deposit, current, fees, paid)
  const feeUsd = fees == null ? null : units(fees).mul(solPrice).toNumber()

  return {
    ...row,
    name: `${ x?.symbol ?? row.mints[0] } / ${ y?.symbol ?? row.mints[1] }`,
    current,
    fees,
    feeUsd,
    deposit,
    result,
    opened: saved?.opened ?? indexed.opened,
    outSince: row.outside ? (saved?.outSince ?? Date.now()) : null
  }
}

export const positions = async (context, read, onError = () => {}) => {
  const rows = await owned(context)

  if (!rows.length) return []

  const pools = [
    ...new Set(rows.filter((row) => !read(row.id)?.deposit).map((row) => row.pool))
  ]

  const lookup = (pool) =>
    context.api.history(pool, context.signer.address).catch((error) => {
      onError(error)

      return []
    })

  const [tokens, history] = await Promise.all([
    context.api.tokens([SOL, ...rows.flatMap((row) => row.mints)]).catch((error) => {
      onError(error)

      return new Map()
    }),
    Promise.all(pools.map(lookup))
  ])

  const records = new Map(history.flat().map((record) => [record.positionAddress, record]))

  return rows.map((row) => evaluate(row, tokens, read(row.id), records.get(row.id)))
}
