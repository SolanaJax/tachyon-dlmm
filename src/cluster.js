import { HELIUS } from '../shared/api.js'
import { createClient } from '@solana/kit'
import { solanaRpc } from '@solana/kit-plugin-rpc'
import { walletSigner } from '@solana/kit-plugin-wallet'
import { MICRO_LAMPORTS_PER_CU } from '../config.js'

export const CLUSTERS = {
  mainnet: {
    label: 'Mainnet',
    chain: 'solana:mainnet',
    helius: HELIUS,
    explorer: ''
  }
}

export const explorerUrl = (cluster, path) => {
  return `https://explorer.solana.com/${ path }${ CLUSTERS[cluster].explorer }`
}

export const createWalletClient = (cluster, rpcUrl) => createClient()
  .use(walletSigner({ chain: CLUSTERS[cluster].chain }))
  .use(solanaRpc({
    rpcUrl,
    transactionConfig: { version: 0, microLamportsPerComputeUnit: MICRO_LAMPORTS_PER_CU }
  }))
