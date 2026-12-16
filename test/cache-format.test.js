import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import vm from 'node:vm'
import compileCode from '../src/compile.js'
import runBytecode from '../src/run-bytecode.js'
import {
  detectHeaderLayout,
  readStoredSourceLength,
  writeSourceLength,
  guessSourceLength,
  patchRuntimeHeader
} from '../src/cache-format.js'

const is64Bit = ['x64', 'arm64', 'ppc64', 's390x', 'mips64el', 'riscv64', 'loong64'].includes(process.arch)
const headerSizes = { legacy: is64Bit ? 32 : 28, sha256: 56, trusted: is64Bit ? 64 : 60 }

/**
 * @param {'legacy'|'sha256'|'trusted'} kind
 * @returns {Buffer}
 */
function createCache(kind) {
  const payloadLength = 128
  const buffer = Buffer.alloc(headerSizes[kind] + payloadLength)
  buffer.writeUInt32LE(payloadLength, kind === 'legacy' ? 20 : 48)
  return buffer
}

describe('V8 code-cache header formats', () => {
  it('detects the legacy 32-bit source hash layout', () => {
    const buffer = createCache('legacy')
    const layout = detectHeaderLayout(buffer, '26.14.0')

    assert.equal(layout.extended, false)
    assert.equal(layout.headerSize, headerSizes.legacy)
    assert.equal(layout.sourceHashOffset, 8)
    assert.equal(layout.flagHashOffset, 12)
    assert.equal(layout.payloadLengthOffset, 20)
    assert.equal(readStoredSourceLength(buffer, layout), null)
  })

  it('detects the older V8 8.8/8.9 offset shift', () => {
    const buffer = createCache('legacy')
    const layout = detectHeaderLayout(buffer, '8.9.0')

    assert.equal(layout.extended, false)
    assert.equal(layout.sourceHashOffset, 12)
    assert.equal(layout.flagHashOffset, 16)
    assert.equal(layout.payloadLengthOffset, 24)
  })

  for (const kind of ['sha256', 'trusted']) {
    it(`detects the ${kind} cache layout`, () => {
      const layout = detectHeaderLayout(createCache(kind))
      const trusted = kind === 'trusted'

      assert.equal(layout.layout, trusted ? 'v8-sha256-trusted' : 'v8-sha256')
      assert.equal(layout.extended, true)
      assert.equal(layout.headerSize, headerSizes[kind])
      assert.equal(layout.sourceHashOffset, 8)
      assert.equal(layout.sourceHashSize, 32)
      assert.equal(layout.flagHashOffset, 40)
      assert.equal(layout.payloadLengthOffset, 48)
      assert.equal(layout.trustedPayloadLengthOffset, trusted ? 52 : null)
      assert.equal(layout.checksumOffset, trusted ? 56 : 52)
    })
  }

  it('stores the source length in header padding when it exists', (t) => {
    const buffer = createCache('trusted')
    const layout = detectHeaderLayout(buffer)

    if (layout.sourceLengthOffset === null) {
      return t.skip('No header padding on this architecture')
    }

    const result = writeSourceLength(buffer, 12345)

    assert.strictEqual(result, buffer)
    assert.equal(result.readUInt32LE(layout.sourceLengthOffset), 12346)
    assert.equal(readStoredSourceLength(result, layout), 12345)
  })

  it('stores the source length in a trailer when the header has no padding', () => {
    const buffer = createCache('sha256')
    const layout = detectHeaderLayout(buffer)

    assert.equal(layout.sourceLengthOffset, null)

    const result = writeSourceLength(buffer, 12345)

    assert.notStrictEqual(result, buffer)
    assert.equal(result.length, buffer.length + 8)
    assert.equal(result.subarray(-8, -4).toString('ascii'), 'BTSL')
    assert.equal(result.readUInt32LE(result.length - 4), 12345)

    const detected = detectHeaderLayout(result)
    assert.equal(detected.layout, 'v8-sha256')
    assert.equal(detected.headerSize, headerSizes.sha256)
    assert.equal(readStoredSourceLength(result, detected), 12345)
  })

  it('does not add a trailer when the payload checksum is enforced', () => {
    const buffer = createCache('sha256')
    buffer.writeUInt32LE(0x12345678, 52)
    const layout = detectHeaderLayout(buffer)

    const result = writeSourceLength(buffer, 12345)

    assert.strictEqual(result, buffer)
    assert.equal(readStoredSourceLength(result, layout), null)
  })

  for (const [kind, version, start, end] of [
    ['sha256', '26.14.0', 8, 44],
    ['trusted', '28.0.0', 8, 44],
    ['legacy', '26.14.0', 12, 16],
    ['legacy', '10.0.0', 12, 20],
    ['legacy', '8.9.0', 16, 24]
  ]) {
    it(`patches only the runtime fields of a ${kind} cache on Node ${version}`, () => {
      const target = createCache(kind)
      const expected = Buffer.from(target).fill(0xaa, start, end)
      const dummy = Buffer.alloc(target.length, 0xaa)

      patchRuntimeHeader(target, dummy, detectHeaderLayout(target, version))

      assert.deepEqual(target, expected)
    })
  }

  it('falls back to a serialized end position when no length is stored', () => {
    const buffer = Buffer.alloc(256)
    buffer.writeUInt32LE(1234, 100)
    Buffer.from('456000000000ffffffff', 'hex').copy(buffer, 104)

    assert.equal(guessSourceLength(buffer), 1234)
  })
})

it('preserves native V8 source retention for long scripts', () => {
  const source = '//' + 'x'.repeat(512 * 1024) + '\n40 + 2;'
  const bytecode = compileCode(source)
  // Some V8 builds include the source. Only the eight-byte trailer can add to the cache size.
  const native = new vm.Script(source).createCachedData()
  assert.equal(bytecode.includes(source), native.includes(source))
  assert.ok(bytecode.length <= native.length + 8)
  assert.equal(runBytecode(bytecode), 42)
})

it('loads a native SHA-256 cache with no stored source length', (t) => {
  const bytecode = new vm.Script('//' + 'x'.repeat(256 * 1024) + '\n40 + 2;').createCachedData()

  if (!detectHeaderLayout(bytecode).extended) {
    return t.skip('This V8 stores a 32-bit source hash')
  }

  assert.equal(readStoredSourceLength(bytecode), null)
  assert.equal(runBytecode(bytecode), 42)
})
