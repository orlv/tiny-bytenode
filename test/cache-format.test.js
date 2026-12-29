import assert from 'node:assert/strict'
import { it } from 'node:test'
import vm from 'node:vm'
import { readStoredSourceLength, writeSourceLength } from '../src/cache-format.js'
import compileCode from '../src/compile.js'
import generateScript from '../src/generate-script.js'
import runBytecode from '../src/run-bytecode.js'

it('stores the source length without changing the V8 payload', () => {
  for (const headerSize of [56, 60, 64]) {
    const cache = Buffer.alloc(headerSize + 16)
    cache.writeUInt32LE(16, 48)
    cache.fill(0xaa, headerSize)
    const result = writeSourceLength(cache, 12345)

    assert.equal(readStoredSourceLength(result), 12345)
    assert.equal(result.length, headerSize === 64 ? cache.length : cache.length + 8)
    assert.deepEqual(result.subarray(headerSize, cache.length), Buffer.alloc(16, 0xaa))
  }
})

it('leaves a checksummed Electron cache intact', () => {
  const cache = Buffer.alloc(56 + 16)
  cache.writeUInt32LE(16, 48)
  cache.writeUInt32LE(0x12345678, 52)
  const original = Buffer.from(cache)
  assert.deepEqual(writeSourceLength(cache, 12345), original)
})

it('runs different scripts of equal length under the same name', () => {
  for (const filename of [undefined, 'entry.jsc']) {
    assert.equal(generateScript(compileCode('40+2'), filename).runInThisContext(), 42)
    assert.equal(generateScript(compileCode('40+3'), filename).runInThisContext(), 43)
  }
})

it('keeps the original filename in errors from short scripts', () => {
  const script = generateScript(compileCode('x'), 'entry.jsc')
  assert.throws(() => script.runInNewContext(), { name: 'ReferenceError', stack: /at entry\.jsc:1:1/ })
})

it('loads long scripts with and without stored source length', () => {
  const source = '//' + 'x'.repeat(512 * 1024) + '\n40 + 2;'
  const native = new vm.Script(source).createCachedData()
  const bytecode = compileCode(source)

  assert.equal(bytecode.includes(source), native.includes(source))
  assert.ok(bytecode.length <= native.length + 8)
  assert.equal(runBytecode(native), 42)
  assert.equal(runBytecode(bytecode), 42)
})
