const { app, BrowserWindow, ipcMain } = require('electron')
const { once } = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const compileCode = require('./compile.js').default

app.disableHardwareAcceleration()

/** @param {Error|string} error */
function fail(error) {
  process.stderr.write(`${error.stack || error}\n`, () => app.exit(1))
}

/**
 * @param {string} code
 * @returns {Promise<Uint8Array>}
 */
async function compileRenderer(code) {
  ipcMain.handle('tiny-bytenode-source', () => code)
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'electron-compiler-preload.cjs'),
      nodeIntegration: true,
      contextIsolation: false,
      sandbox: false
    }
  })
  window.webContents.on('preload-error', (_event, _path, error) => fail(error))
  window.webContents.on('render-process-gone', (_event, details) => fail(`Renderer exited: ${details.reason}`))
  const result = once(ipcMain, 'tiny-bytenode-compiled')
  ipcMain.once('tiny-bytenode-error', (_event, error) => fail(error))
  await window.loadURL('about:blank')
  const [, bytecode] = await result
  return bytecode
}

app
  .whenReady()
  .then(async () => {
    const directory = app.commandLine.getSwitchValue('user-data-dir')

    if (!directory) {
      throw new Error('Missing compiler directory')
    }

    const input = path.join(directory, 'input.js')
    const code = fs.readFileSync(input, 'utf8')
    fs.unlinkSync(input)

    const bytecode = process.argv.includes('--renderer') ? await compileRenderer(code) : compileCode(code)
    fs.writeFileSync(path.join(directory, 'output.jsc'), bytecode)
    app.exit(0)
  })
  .catch(fail)
