import compileFile from '../src/compile-file.js'
import path from 'node:path'
import webpack from 'webpack'
import fs from 'node:fs'
import { arrowEdits } from '../src/transform.js'

const TMP_LOADER_NAME = '-jsc-loader'
const LOADER_TMP_DIR = '_jsc-loaders'

/**
 * @param {string} code
 * @returns {object}
 */
function parse(code) {
  const parser = webpack.javascript.syntax?.parser

  if (!parser?.parseProgram || !parser.takeParsedTree) {
    throw new Error('Arrow conversion requires the Webpack JavaScript parser. Use Webpack 5.113 or newer.')
  }

  const program = parser.parseProgram(code, 0, {
    sourceType: 'auto',
    allowReturnOutsideFunction: true,
    preserveParens: true
  })
  return parser.takeParsedTree().estreeObject(program, {}, code)
}

export default class TinyBytenodeWebpackPlugin {
  name = 'TinyBytenodeWebpackPlugin'

  /**
   * @param {object} [params]
   * @param {boolean} [params.compileAsModule]
   * @param {boolean} [params.compileForElectron]
   * @param {boolean} [params.compileForElectronMain]
   * @param {boolean} [params.compileForElectronRenderer]
   * @param {string} [params.electronPath]
   * @param {boolean} [params.keepSource]
   * @param {boolean} [params.sourcemap]
   * @param {boolean|'async'} [params.transformArrowFunctions]
   * @param {boolean} [params.generateLoader]
   * @param {boolean} [params.excludeFromHTML]
   */
  constructor({
    compileAsModule = true,
    compileForElectron,
    compileForElectronMain = false,
    compileForElectronRenderer = false,
    electronPath,
    keepSource = false,
    sourcemap = false,
    transformArrowFunctions = 'async',
    generateLoader = true,
    excludeFromHTML = true
  } = {}) {
    this.compileAsModule = compileAsModule
    this.compileForElectron = compileForElectron
    this.compileForElectronMain = compileForElectronMain
    this.compileForElectronRenderer = compileForElectronRenderer
    this.electronPath = electronPath
    this.keepSource = keepSource
    this.sourcemap = sourcemap
    this.generateLoader = generateLoader
    this.excludeFromHTML = excludeFromHTML
    this.tmpDirs = new Set()

    this.transformArrowFunctions = transformArrowFunctions
  }

  apply(compiler) {
    compiler.options.devtool = this.sourcemap ? compiler.options.devtool || 'source-map' : false

    const entryMap = {}

    // Convert externals to array
    if (!Array.isArray(compiler.options.externals)) {
      if (!compiler.options.externals) {
        compiler.options.externals = []
      } else if (typeof compiler.options.externals === 'string') {
        compiler.options.externals = [{ [compiler.options.externals]: compiler.options.externals }]
      } else if (['object', 'function'].includes(typeof compiler.options.externals)) {
        compiler.options.externals = [compiler.options.externals]
      }
    }

    compiler.options.externals.push(({ context, request }, callback) => {
      if (/\.jsc/.test(request)) {
        return callback(null, `commonjs ${request}`)
      }

      callback()
    })

    if (this.generateLoader) {
      compiler.hooks.entryOption.tap(this.name, (context, entry) => {
        const entries = Object.keys(entry)

        for (const entryName of entries) {
          const jscFileName = `./${entryName}.jsc`
          const loaderEntryName = `${entryName}${TMP_LOADER_NAME}`
          const loaderFileName = `${loaderEntryName}.cjs` // rename file later

          const tmpDir = path.resolve(compiler.outputPath, LOADER_TMP_DIR)
          fs.mkdirSync(path.dirname(tmpDir), { recursive: true })
          this.tmpDirs.add(tmpDir)

          const loaderFilePath = path.resolve(tmpDir, loaderFileName)
          new webpack.EntryPlugin(context, loaderFilePath, loaderEntryName).apply(compiler)

          const code = [
            `const fs = require('node:fs')`,
            `const path = require('node:path')`,
            `require('@orlv/tiny-bytenode/src/loader.js')`,
            `require('${jscFileName}')`,
            ''
          ].join('\n')

          const entryInfo = (entryMap[entryName] = {
            jscFileName,
            loader: false,
            loaderOutPath: '',
            assetOutPath: '',
            compiled: false
          })
          entryMap[loaderEntryName] = { loader: true, entryInfo }

          fs.mkdirSync(path.dirname(loaderFilePath), { recursive: true })
          fs.writeFileSync(loaderFilePath, code, 'utf8')

          if (this.excludeFromHTML) {
            const htmlPlugin = compiler.options.plugins.find((p) => p.constructor?.name === 'HtmlWebpackPlugin')

            if (htmlPlugin) {
              if (!htmlPlugin.options.excludeChunks) {
                htmlPlugin.options.excludeChunks = []
              }

              htmlPlugin.options.excludeChunks.push(loaderEntryName)
            }
          }
        }
      })
    }

    if (this.transformArrowFunctions) {
      compiler.hooks.compilation.tap(this.name, (compilation) => {
        compilation.hooks.processAssets.tap(
          {
            name: this.name,
            // Minifiers can introduce new arrows. Transform before source maps are emitted.
            stage: webpack.Compilation.PROCESS_ASSETS_STAGE_OPTIMIZE_SIZE + 1
          },
          (assets) => {
            for (const [pathname, source] of Object.entries(assets)) {
              if (!/\.[cm]?js$/.test(pathname)) {
                continue
              }

              const edits = arrowEdits(source.buffer().toString(), this.transformArrowFunctions, parse)

              if (!edits.length) {
                continue
              }

              const asset = new webpack.sources.ReplaceSource(source)

              for (const [start, end, text] of edits) {
                asset.replace(start, end - 1, text)
              }

              compilation.updateAsset(pathname, asset)
            }
          }
        )
      })
    }

    compiler.hooks.afterEmit.tapPromise(this.name, async (compilation) => {
      const output = compiler.options.output.path

      for (const tmpPath of this.tmpDirs.values()) {
        try {
          await fs.promises.rm(tmpPath, { recursive: true })
        } catch {
          //
        }
      }

      const electron =
        this.compileForElectron ||
        (typeof this.compileForElectron !== 'boolean' && compiler.options.target.includes('electron'))

      const fileToEntry = {}

      for (const [entryName, entrypoint] of compilation.entrypoints.entries()) {
        const entry = entryMap[entryName]

        if (!entry) {
          continue
        }

        for (const chunk of entrypoint.chunks) {
          for (const filename of chunk.files) {
            if (/\.[mc]?js$/.test(filename)) {
              fileToEntry[filename] = entry
            }
          }
        }
      }

      const files = Object.keys(compilation.assets).filter((filename) => /\.[mc]?js$/.test(filename))

      for (const filename of files) {
        const entry = fileToEntry[filename]

        if (!entry) {
          throw new Error(`Unknown file '${filename}'`)
        }

        const assetOutPath = path.resolve(output, filename)

        if (entry.loader) {
          entry.entryInfo.loaderOutPath = assetOutPath

          // Rename loader
          if (this.generateLoader && entry.entryInfo.assetOutPath) {
            await fs.promises.rename(assetOutPath, entry.entryInfo.assetOutPath)
          }
        } else {
          if (this.electronPath && !fs.existsSync(this.electronPath)) {
            throw new Error('Electron not found.')
          }

          const res = await compileFile({
            filename: assetOutPath,
            output: path.resolve(output, entry.jscFileName),
            compileAsModule: this.compileAsModule,
            electron,
            electronMain: this.compileForElectronMain,
            electronRenderer: this.compileForElectronRenderer,
            electronPath: this.electronPath
          })

          if (res) {
            entry.compiled = true
            entry.assetOutPath = assetOutPath
            const stat = fs.statSync(res)

            console.log(`JSC module '${res}' compiled. Size: ${stat.size} bytes.`)

            if (this.keepSource) {
              const extname = path.extname(assetOutPath)
              await fs.promises.rename(assetOutPath, assetOutPath.replace(new RegExp(`(\\${extname})$`), '.orig$1'))
            } else {
              await fs.promises.rm(assetOutPath)
            }

            // Rename loader
            if (this.generateLoader && entry.loaderOutPath) {
              await fs.promises.rename(entry.loaderOutPath, assetOutPath)
            }
          }
        }
      }
    })
  }
}
