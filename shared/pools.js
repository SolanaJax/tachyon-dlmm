import { PublicKey } from '@solana/web3.js'
import { generateKeyPairSigner } from '@solana/kit'
import BN from 'bn.js'
import { DLMM, sdk } from '#sdk'
import { batches } from './api.js'
import { SOL, units } from './rules.js'
import { send } from './send.js'

export const activeValues = (connection) => async (pools) => {
  const program = sdk.createProgram(connection)
  const { lbPair, binArray } = program.account

  return batches(pools, 75, async (group) => {
    const keys = group.map((pool) => new PublicKey(pool.address))
    const pairs = await lbPair.fetchMultiple(keys)

    const arrays = pairs.map((pair, i) => {
      const index = sdk.binIdToBinArrayIndex(new BN(pair?.activeId ?? 0))

      return sdk.deriveBinArray(keys[i], index, program.programId)[0]
    })

    const bins = await binArray.fetchMultiple(arrays)

    return group.map(({ token_x: x, token_y: y }, i) => {
      const pair = pairs[i]

      if (!pair || !bins[i] || !x.price || !y.price) return 0

      if (String(pair.tokenXMint) !== x.address || String(pair.tokenYMint) !== y.address)
        return 0

      const bin = sdk.getBinFromBinArray(pair.activeId, bins[i])

      return units(bin.amountX, x.decimals)
        .mul(x.price)
        .plus(units(bin.amountY, y.decimals).mul(y.price))
        .toNumber()
    })
  })
}

export const range = (pair, strategy, below) => {
  const { activeId, binStep } = pair.lbPair
  const strategies = {
    spot: sdk.StrategyType.Spot,
    curve: sdk.StrategyType.Curve,
    'bid-ask': sdk.StrategyType.BidAsk
  }

  const singleSidedX = String(pair.tokenX.publicKey) === SOL

  if (!singleSidedX && String(pair.tokenY.publicKey) !== SOL)
    throw new Error('Choose a SOL pool')

  if (!Object.hasOwn(strategies, strategy)) throw new Error('Invalid strategy')

  if (!Number.isInteger(below) || below < 1 || below > 69)
    throw new Error('Choose 1 to 69 bins')

  const minBinId = singleSidedX ? activeId : activeId - below
  const maxBinId = singleSidedX ? activeId + below : activeId

  const price = (id) => {
    const raw = sdk.getPriceOfBinByBinId(id, binStep)
    const value = raw.mul(10 ** (pair.tokenX.mint.decimals - pair.tokenY.mint.decimals))

    return (singleSidedX ? value.pow(-1) : value).toSignificantDigits(9).toString()
  }

  return {
    low: price(singleSidedX ? maxBinId : minBinId),
    high: price(activeId),
    strategy: { strategyType: strategies[strategy], minBinId, maxBinId, singleSidedX }
  }
}

export const prepare = async (connection, pool, strategy, below) => {
  const pair = await DLMM.create(connection, new PublicKey(pool))

  return { pair, ...range(pair, strategy, below) }
}

export const openPosition = async (context, plan, amount) => {
  if (amount <= 0n) throw new Error('Enter a positive amount')

  const { pair, strategy } = plan
  const position = await generateKeyPairSigner()
  const deposit = new BN(String(amount))
  const transaction = await pair.initializePositionAndAddLiquidityByStrategy({
    positionPubKey: new PublicKey(position.address),
    totalXAmount: strategy.singleSidedX ? deposit : new BN(0),
    totalYAmount: strategy.singleSidedX ? new BN(0) : deposit,
    strategy,
    user: new PublicKey(context.signer.address),
    slippage: 0.1
  })

  await send(context, transaction, [position])

  return position.address
}
