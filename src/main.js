import {
  createDefaultAuthorizationCache,
  createDefaultChainSelector,
  createDefaultWalletNotFoundHandler,
  registerMwa
} from '@solana-mobile/wallet-standard-mobile'
import { CLUSTERS, createWalletClient } from './cluster.js'
import { $, button, setStatus, store, stored } from './dom.js'
import { errorText } from './errors.js'
import { dashboard } from './dashboard.js'
import { FORK, createApi, heliusUrl } from '../shared/api.js'
import { Connection } from '@solana/web3.js'

const NO_HELIUS = 'Add a Helius API key in Settings below.'
const NO_WALLETS = 'Open this page with a Wallet Standard provider to connect.'
const cluster = 'mainnet'
const heliusKey = stored('heliusKey')
const fork =
  ['127.0.0.1', 'localhost'].includes(location.hostname) && stored('dlmmFork') === '1'

const app = {
  cluster,
  client: null,
  api: createApi(fork),
  noHelius: NO_HELIUS,
  connected: () => app.client?.wallet.getState().connected ?? null,
  walletListeners: [],
  showTab: () => {}
}

const renderWallet = () => {
  const { wallets } = app.client.wallet.getState()
  const current = app.connected()

  const connect = (wallet) =>
    app.client.wallet
      .connect(wallet)
      .catch((error) => setStatus('#wallet-status', errorText(error), 'error'))

  const buttons = current
    ? [button('Disconnect', () => app.client.wallet.disconnect())]
    : wallets.map((wallet) => button(`Connect ${ wallet.name }`, () => connect(wallet)))

  const disconnected = wallets.length ? '' : NO_WALLETS
  const status = current
    ? `Connected: ${ current.wallet.name }, ${ current.account.address }`
    : disconnected

  $('#wallets').replaceChildren(...buttons)
  setStatus('#wallet-status', status)
  app.walletListeners.forEach((listener) => {
    listener()
  })
}

const setupTabs = () => {
  const tabs = [...document.querySelectorAll('[data-tab]')]

  app.showTab = (name) => {
    tabs.forEach((tab) => {
      const selected = tab.dataset.tab === name

      tab.setAttribute('aria-selected', String(selected))
      $(`#tab-${ tab.dataset.tab }`).hidden = !selected
    })

    store('tab', name)
  }

  tabs.forEach((tab) => {
    tab.addEventListener('click', () => app.showTab(tab.dataset.tab))
  })

  const saved = stored('tab')
  const known = tabs.some((tab) => tab.dataset.tab === saved)

  app.showTab(known ? saved : 'pools')
}

const setupSettings = () => {
  const saved = stored('heliusKey')
  const fallback = 'No Helius key saved.'

  const save = (value) => {
    if (!store('heliusKey', value)) {
      return setStatus('#helius-current', 'Could not save the key in this browser.', 'error')
    }

    location.reload()
  }

  $('#helius-form').addEventListener('submit', (event) => {
    event.preventDefault()

    const value = $('#helius-key').value.trim()

    if (value) save(value)
  })

  $('#helius-reset').addEventListener('click', () => save(null))
  setStatus('#helius-current', saved ? 'Using your saved key.' : fallback)
}

const start = async () => {
  registerMwa({
    appIdentity: { name: 'Tachyon DLMM', uri: location.origin, icon: 'icon.svg' },
    authorizationCache: createDefaultAuthorizationCache(),
    chains: Object.values(CLUSTERS).map(({ chain }) => chain),
    chainSelector: createDefaultChainSelector(),
    onWalletNotFound: createDefaultWalletNotFoundHandler()
  })

  setupSettings()
  setupTabs()

  if (heliusKey || fork) {
    const url = fork ? FORK : heliusUrl(heliusKey)

    app.connection = new Connection(url, 'confirmed')
    app.client = await createWalletClient(cluster, url)
  }

  dashboard(app)

  if (!app.client) {
    setStatus('#wallet-status', NO_HELIUS)
    $('#settings').open = true

    return
  }

  app.client.wallet.subscribe(renderWallet)
  renderWallet()
}

start().catch((error) => setStatus('#wallet-status', errorText(error), 'error'))
