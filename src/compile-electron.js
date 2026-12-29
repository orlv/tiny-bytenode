import path from 'node:path'
import os from 'node:os'
import { brotliCompressSync } from 'node:zlib'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)

/**
 * Compiles in Electron's Node mode, main process, or renderer/preload process.
 * Always use the same Electron executable as the application.
 *
 * @param {string} code
 * @param {object} [options]
 * @param {string} [options.electronPath]
 * @param {boolean} [options.electronMain]
 * @param {boolean} [options.electronRenderer]
 * @param {boolean} [options.compress]
 * @returns {Promise<Buffer>}
 */
export default async function compileElectronCode(
  code,
  { electronPath, electronMain = false, electronRenderer = false, compress = false } = {}
) {
  if (electronMain && electronRenderer) {
    throw new Error('electronMain and electronRenderer are mutually exclusive.')
  }

  const executable = electronPath ? path.resolve(electronPath) : require('electron')

  if (!fs.existsSync(executable)) {
    throw new Error(`Electron not found at '${executable}'`)
  }

  // On Windows GUI Electron can close stdin or alter binary stdout.
  const browser = electronMain || electronRenderer
  const compiler = fileURLToPath(new URL(browser ? './electron-compiler.cjs' : './cli.js', import.meta.url))
  const directory = browser ? fs.mkdtempSync(path.resolve(os.tmpdir(), 'tiny-bytenode-')) : null
  const env = { ...process.env }
  const args = []

  try {
    if (directory) {
      delete env.ELECTRON_RUN_AS_NODE
      fs.writeFileSync(path.join(directory, 'input.js'), code, { mode: 0o600 })
      args.push('--no-sandbox', `--user-data-dir=${directory}`, compiler)

      if (electronRenderer) {
        args.push('--renderer')
      }
    } else {
      env.ELECTRON_RUN_AS_NODE = '1'
      args.push(compiler, '--compile', '--no-module')
    }

    const stdout = await new Promise((resolve, reject) => {
      const child = execFile(executable, args, { env, encoding: 'buffer', maxBuffer: Infinity }, (error, output) => {
        if (error) {
          reject(error)
        } else {
          resolve(output)
        }
      })

      if (!directory && child.stdin) {
        child.stdin.on('error', reject)
        child.stdin.end(code)
      }
    })
    const bytecode = directory ? fs.readFileSync(path.join(directory, 'output.jsc')) : stdout

    if (!bytecode.length) {
      throw new Error('Electron bytecode compilation returned no data.')
    }

    return compress ? brotliCompressSync(bytecode) : bytecode
  } finally {
    if (directory) {
      fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}
