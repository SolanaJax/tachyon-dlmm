import { PublicKey } from '@solana/web3.js'
import {
  createBurnCheckedInstruction,
  createCloseAccountInstruction,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID
} from '@solana/spl-token'
import { owned } from '../shared/positions.js'
import { send } from '../shared/send.js'
import { units } from '../shared/rules.js'

const protectedMints = async (context) => {
  const rows = await owned(context)

  return new Set(
    rows.flatMap((row) => [
      ...row.mints,
      ...row.group.lbPair.rewardInfos.map((info) => String(info.mint))
    ])
  )
}

export const scan = async (context, burn, threshold) => {
  const owner = context.signer.address
  const read = async (program) => {
    const { value } = await context.rpc
      .getTokenAccountsByOwner(
        owner,
        { programId: String(program) },
        {
          encoding: 'jsonParsed',
          commitment: 'confirmed'
        }
      )
      .send()

    return value.map(({ pubkey, account }) => {
      const info = account.data.parsed.info

      return {
        address: pubkey,
        program,
        info,
        rent: account.lamports,
        mint: info.mint,
        amount: BigInt(info.tokenAmount.amount),
        decimals: Number(info.tokenAmount.decimals)
      }
    })
  }

  const [classic, modern, protectedSet] = await Promise.all([
    read(TOKEN_PROGRAM_ID),
    read(TOKEN_2022_PROGRAM_ID),
    protectedMints(context)
  ])

  const eligible = [...classic, ...modern].filter(
    ({ info, mint, amount }) =>
      !protectedSet.has(mint) &&
      info.owner === owner &&
      (!info.closeAuthority || info.closeAuthority === owner) &&
      info.state === 'initialized' &&
      !info.delegate &&
      (amount === 0n || (burn && !info.isNative))
  )

  const dust = eligible.filter((row) => row.amount > 0n)
  const prices = await context.api.tokens(dust.map((row) => row.mint))

  return eligible.filter(({ amount, decimals, mint }) => {
    if (!amount) return true

    const price = prices.get(mint)?.usdPrice

    return price > 0 && units(amount, decimals).times(price).lt(threshold)
  })
}

export const recover = async (context, rows, burn, threshold) => {
  const owner = new PublicKey(context.signer.address)

  for (const row of rows) {
    const fresh = await scan(context, burn, threshold)
    const valid = fresh.some(
      (item) =>
        item.address === row.address &&
        item.amount === row.amount &&
        item.mint === row.mint &&
        item.rent === row.rent
    )

    if (!valid) throw new Error('Accounts changed. Check again.')

    const { address, mint, amount, decimals, program } = row
    const account = new PublicKey(address)
    const instructions = []

    if (amount) {
      instructions.push(
        createBurnCheckedInstruction(
          account,
          new PublicKey(mint),
          owner,
          amount,
          decimals,
          [],
          program
        )
      )
    }

    instructions.push(createCloseAccountInstruction(account, owner, owner, [], program))
    await send(context, { instructions })
  }
}
