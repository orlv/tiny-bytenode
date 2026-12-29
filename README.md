# @orlv/tiny-bytenode

JavaScript to V8 bytecode, with Vite/Webpack plugins and TypeScript types.

The compiler and loader follow [Bytenode 2.3.0](https://github.com/bytenode/bytenode/tree/7acad7abc8b46ee38373c7a8a9866a17f342fd8c).

```sh
pnpm add -D @orlv/tiny-bytenode
```

```js
import TinyBytenodeVitePlugin from '@orlv/tiny-bytenode/vite-plugin/index.js'

export default {
  plugins: [
    TinyBytenodeVitePlugin({
      compileAsModule: true, // CommonJS wrapper.
      compileForElectronMain: false, // Electron main process.
      compileForElectronRenderer: false, // Electron renderer/preload.
      compileForElectron: false, // Legacy Node mode; use Main/Renderer for app builds.
      electronPath: '', // Executable path; empty uses the installed electron package.
      keepSource: false, // Keep original JavaScript.
      sourcemap: false, // Generate JavaScript source maps.
      transformArrowFunctions: 'async', // Convert async arrows only. Use true for all or false for none.
      generateLoader: true, // Generate a CommonJS loader.
      excludeFromHTML: true // Remove script tags when generateLoader is false.
    })
  ]
}
```

By default, compilation uses Node.js. For Electron, enable **one** flag:

- `compileForElectronMain` — main process.
- `compileForElectronRenderer` — renderer/preload.

`compileForElectron` selects the legacy `ELECTRON_RUN_AS_NODE` mode, retained for compatibility with existing build configurations.

Tests default to Electron 45.7.0. For custom builds, set `electronPath` to the exact executable you ship. Rebuild all `.jsc` files after changing the Electron build, platform or architecture. On headless Linux, run the build with `xvfb-run -a`.

For renderer page scripts, also set `compileAsModule: false` and `generateLoader: false`, then run the bytecode from your preload loader. For a CommonJS preload, keep `compileAsModule: true`.

The Vite and Webpack plugins convert async arrows by default. Some V8 versions try to reparse them while reporting a TypeError, which can crash the process without the original source. Direct calls to `compileFile()` and `compileCode()` do not transform the source.

- The plugins use the bundler's parser (tested with Vite 8.4 and Webpack 5.113). Classes and ordinary arrows stay intact by default. Set `transformArrowFunctions: true` to convert synchronous source arrows as well. The converter may generate synchronous helpers for lexical references.
- The converter reports unsupported direct `eval` and assignments to `super` inside converted arrows at build time. Lower those constructs in your build pipeline first.
- With a runtime patched to skip diagnostic reparsing for the loader's `// @no-source:` placeholder, set `transformArrowFunctions: false` to preserve all arrows. This requires both the patch and the matching loader.

The `.jsc` loader clears its buffers before execution. `runBytecode(buffer)` preserves the caller's buffer for reuse. Pass `runBytecode(buffer, { clearInput: true })` for a single-use buffer. It is overwritten with zeros before execution, including on load failure. This does not unload code already compiled by V8.

Webpack: use `new TinyBytenodeWebpackPlugin(options)` from `@orlv/tiny-bytenode/webpack-plugin/index.js`. It uses the same options and detects `compileForElectron` from Webpack's target when omitted.

Vite handles TypeScript. `compileFile()` accepts JavaScript and uses `electronMain` / `electronRenderer` for the same modes.

Tests: `pnpm test` and `pnpm test:electron`. Set `ELECTRON_PATH` to test another Electron executable.

### Links

- [Bytenode](https://github.com/bytenode/bytenode)
- [Bytenode Webpack Plugin](https://github.com/herberttn/bytenode-webpack-plugin)
