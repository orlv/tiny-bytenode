const { ipcRenderer } = require('electron')
const compileCode = require('./compile.js').default

ipcRenderer
  .invoke('tiny-bytenode-source')
  .then((code) => {
    ipcRenderer.send('tiny-bytenode-compiled', compileCode(code))
  })
  .catch((error) => {
    ipcRenderer.send('tiny-bytenode-error', error.stack || String(error))
  })
