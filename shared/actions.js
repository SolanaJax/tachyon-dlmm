import { PublicKey, TransactionInstruction } from '@solana/web3.js'
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from '@solana/spl-token'
import { Buffer } from 'buffer'
import BN from 'bn.js'
import { DLMM } from '#sdk'
import { SOL } from './rules.js'
import { send } from './send.js'

const JUPITER = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4'
const ATA = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'

const instruction = (ix) =>
  new TransactionInstruction({
    programId: new PublicKey(ix.programId),
    data: Buffer.from(ix.data, 'base64'),
    keys: ix.accounts.map((meta) => ({ ...meta, pubkey: new PublicKey(meta.pubkey) }))
  })

export const swap = async (context, mint, amount) => {
  const owner = context.signer.address
  const route = await context.api.swap(mint, amount, owner)
  const valid =
    route.inputMint === mint &&
    route.outputMint === SOL &&
    route.inAmount === String(amount) &&
    route.swapMode === 'ExactIn' &&
    route.slippageBps === 50 &&
    BigInt(route.otherAmountThreshold) > 0n &&
    route.swapInstruction.programId === JUPITER

  if (!valid) throw new Error('Unexpected swap quote')

  const setup = [...route.setupInstructions, ...(route.otherInstructions ?? [])]
  const cleanup = route.cleanupInstruction
  const wrapped = getAssociatedTokenAddressSync(new PublicKey(SOL), new PublicKey(owner))
  const safeClose =
    cleanup?.programId === String(TOKEN_PROGRAM_ID) &&
    Buffer.from(cleanup.data, 'base64').equals(Buffer.from([9])) &&
    cleanup.accounts[0].pubkey === String(wrapped) &&
    cleanup.accounts[1].pubkey === owner

  if (!safeClose || setup.some((ix) => ix.programId !== ATA)) {
    throw new Error('Unsupported swap instructions')
  }

  const instructions = [...setup, route.swapInstruction, cleanup].map(instruction)

  return send(context, { instructions }, [], route.addressesByLookupTableAddress ?? {})
}

export const claim = async (context, row) => {
  const owner = new PublicKey(context.signer.address)
  const pair = await DLMM.create(context.connection, new PublicKey(row.pool))
  const transactions = await pair.claimSwapFee({ owner, position: row.position })

  for (const transaction of transactions) await send(context, transaction)
}

const balance = async (context, token) => {
  const owner = new PublicKey(context.signer.address)
  const account = getAssociatedTokenAddressSync(token.publicKey, owner, false, token.owner)
  const { value } = await context.rpc
    .getAccountInfo(String(account), {
      commitment: 'confirmed',
      encoding: 'base64'
    })
    .send()

  return value ? Buffer.from(value.data[0], 'base64').readBigUInt64LE(64) : 0n
}

export const close = async (context, row, convert) => {
  const user = new PublicKey(context.signer.address)
  const pair = await DLMM.create(context.connection, new PublicKey(row.pool))
  const token = row.mints[0] === SOL ? pair.tokenY : pair.tokenX
  const before = convert ? await balance(context, token) : 0n
  const position = row.position
  const data = position.positionData
  const empty =
    data.positionBinData.every((bin) => bin.positionLiquidity === '0') &&
    [data.feeX, data.feeY, data.rewardOne, data.rewardTwo].every((amount) => amount.isZero())

  const transactions = empty
    ? [await pair.closePosition({ owner: user, position })]
    : await pair.removeLiquidity({
        user,
        position: position.publicKey,
        fromBinId: data.lowerBinId,
        toBinId: data.upperBinId,
        bps: new BN(10000),
        shouldClaimAndClose: true
      })

  for (const transaction of transactions) await send(context, transaction)

  if (await context.connection.getAccountInfo(position.publicKey, 'confirmed')) {
    throw new Error('Position still exists. Refresh before retrying.')
  }

  return convert ? { mint: String(token.publicKey), before } : null
}

export const swapProceeds = async (context, row, receipt) => {
  const { mint, before } = receipt
  const token = row.mints[0] === mint ? row.group.tokenX : row.group.tokenY
  const amount = (await balance(context, token)) - before

  if (amount > 0n) await swap(context, mint, amount)

  return amount
}
