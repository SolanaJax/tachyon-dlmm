import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { createKeyPairSignerFromBytes, createSolanaRpc } from '@solana/kit'
import { Connection } from '@solana/web3.js'
import { createApi, FORK, heliusUrl } from '../shared/api.js'
import { defaults, MINUTE } from '../shared/rules.js'
import { createBot } from './engine.js'
import { readJson } from './state.js'

const { KEYPAIR_PATH, HELIUS_KEY, DRY_RUN, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID } = process.env
const fork = process.env.DLMM_FORK === '1'
const dry = DRY_RUN !== 'false'
const file = (name) => (fork ? name : fileURLToPath(new URL(name, import.meta.url)))

const notify = async (text) => {
  if (fork || !TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return

  try {
    const response = await fetch(
      `https://api.telegram.org/bot${ TELEGRAM_BOT_TOKEN }/sendMessage`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, text }),
        signal: AbortSignal.timeout(8000)
      }
    )

    if (!response.ok) console.log(`Telegram failed (${ response.status })`)
  } catch {
    console.log('Telegram unavailable')
  }
}

const start = async () => {
  if (!KEYPAIR_PATH || (!fork && !HELIUS_KEY))
    throw new Error('Set KEYPAIR_PATH and HELIUS_KEY')

  const raw = await readFile(KEYPAIR_PATH, 'utf8')
  const values = JSON.parse(raw)

  if (!Array.isArray(values) || values.length !== 64) throw new Error('Invalid keypair file')

  const signer = await createKeyPairSignerFromBytes(Uint8Array.from(values))
  const url = fork ? FORK : heliusUrl(HELIUS_KEY)

  const custom = await readJson(file('config.json'), {})
  const config = {
    ...defaults,
    ...custom,
    filters: { ...defaults.filters, ...custom.filters }
  }

  for (const [key, value] of Object.entries(defaults)) {
    if (typeof value === 'number' && !Number.isFinite(config[key]))
      throw new Error(`Invalid ${ key }`)
  }

  if (config.manageMinutes <= 0 || config.screenMinutes <= 0)
    throw new Error('Invalid interval')

  const context = {
    signer,
    price: config.microLamportsPerCu,
    connection: new Connection(url, 'confirmed'),
    rpc: createSolanaRpc(url),
    api: createApi(fork)
  }

  const bot = await createBot({ context, config, path: file('state.json'), dry, notify })

  console.log(`${ fork ? 'Fork' : 'Mainnet' } ${ dry ? 'dry run' : 'live trading' }`)

  if (fork && process.argv.includes('--manage-once')) return bot.manage()

  if (fork && process.argv.includes('--deploy-once')) return bot.deploy()

  const cycles = [
    { run: bot.manage, interval: config.manageMinutes * MINUTE, next: 0 },
    { run: bot.deploy, interval: config.screenMinutes * MINUTE, next: 0 }
  ]

  for (;;) {
    for (const cycle of cycles) {
      if (cycle.next > Date.now()) continue

      await cycle.run().catch(bot.failure)
      cycle.next = Date.now() + cycle.interval
    }

    await sleep(Math.max(0, Math.min(...cycles.map((cycle) => cycle.next)) - Date.now()))
  }
}

start().catch((error) => {
  if (error instanceof SyntaxError) {
    console.log('Invalid JSON in keypair, config or state')
    process.exitCode = 1

    return
  }

  console.log(error.message.replace(/https?:\/\/\S+/g, '[URL]'))
  process.exitCode = 1
})
