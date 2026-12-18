import { createRequire } from 'node:module'

// The SDK's ESM build imports an Anchor directory that Node cannot resolve.
export const sdk = createRequire(import.meta.url)('@meteora-ag/dlmm')
export const DLMM = sdk
