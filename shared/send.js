import {
  addSignersToTransactionMessage,
  appendTransactionMessageInstructions,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  estimateAndSetResourceLimitsFactory,
  estimateResourceLimitsFactory,
  fillTransactionMessageProvisoryResourceLimits,
  getBase64EncodedWireTransaction,
  getTransactionMessageSize,
  pipe,
  setTransactionMessageComputeUnitPrice,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners
} from '@solana/kit'
import { fromLegacyTransactionInstruction } from '@solana/compat'
import { ComputeBudgetProgram } from '@solana/web3.js'

const confirm = async (rpc, signature, expiry) => {
  for (;;) {
    const {
      value: [status]
    } = await rpc.getSignatureStatuses([signature]).send()

    if (status?.err) throw new Error(`Transaction failed ${ signature }`)

    if (['confirmed', 'finalized'].includes(status?.confirmationStatus)) return signature

    if ((await rpc.getBlockHeight({ commitment: 'confirmed' }).send()) > expiry) {
      throw new Error(`Check confirmation before retrying ${ signature }`)
    }

    await new Promise((resolve) => setTimeout(resolve, 750))
  }
}

const checkReserve = async (context, message) => {
  const { rpc, signer, reserve } = context

  if (!reserve) return

  const wire = getBase64EncodedWireTransaction(compileTransaction(message))
  const { value } = await rpc
    .simulateTransaction(wire, {
      encoding: 'base64',
      commitment: 'confirmed',
      sigVerify: false,
      accounts: { encoding: 'base64', addresses: [signer.address] }
    })
    .send()

  if (value.err || (value.accounts?.[0]?.lamports ?? 0n) < reserve) {
    throw new Error('Deposit would breach reserve or failed simulation')
  }
}

export const send = async (context, transaction, signers = [], tables = {}) => {
  const { rpc, signer, price } = context
  const instructions = transaction.instructions
    .filter((ix) => !ix.programId.equals(ComputeBudgetProgram.programId))
    .map(fromLegacyTransactionInstruction)

  const { value: lifetime } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send()
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(signer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => setTransactionMessageComputeUnitPrice(price, m),
    (m) => fillTransactionMessageProvisoryResourceLimits(m),
    (m) => appendTransactionMessageInstructions(instructions, m),
    (m) => addSignersToTransactionMessage(signers, m),
    (m) => compressTransactionMessageUsingAddressLookupTables(m, tables)
  )

  if (getTransactionMessageSize(message) > 1232) throw new Error('Transaction too large')

  const simulate = estimateResourceLimitsFactory({ rpc })
  const estimate = estimateAndSetResourceLimitsFactory(async (message, options) => {
    const limits = await simulate(message, options)

    // Bin activity can change the compute cost between simulation and execution.
    const buffered = Math.ceil(limits.computeUnitLimit * 1.1)

    return { ...limits, computeUnitLimit: Math.min(buffered, 1_400_000) }
  })

  const ready = await estimate(message, { commitment: 'confirmed' })

  await checkReserve(context, ready)

  const signed = await signTransactionMessageWithSigners(ready)
  const wire = getBase64EncodedWireTransaction(signed)
  const signature = await rpc
    .sendTransaction(wire, {
      encoding: 'base64',
      preflightCommitment: 'confirmed'
    })
    .send()

  return confirm(rpc, signature, lifetime.lastValidBlockHeight)
}
