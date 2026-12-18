import { Buffer } from 'buffer'

globalThis.Buffer = Buffer
import('./main.js').catch((error) => {
  document.querySelector('#status').textContent = error.message
})
