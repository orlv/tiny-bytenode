import { brotliDecompressSync } from 'node:zlib'
import vm from 'node:vm'
import compileCode from './compile.js'
import {
  detectHeaderLayout,
  guessSourceLength,
  isBytecode,
  patchRuntimeHeader,
  readStoredSourceLength
} from './cache-format.js'

let dummyCounter = 0

/**
 * @param {Buffer} buffer
 * @param {ReturnType<typeof detectHeaderLayout>} layout
 * @returns {string}
 */
function createDummyCode(buffer, layout) {
  if (layout.extended) {
    const length = readStoredSourceLength(buffer, layout) ?? guessSourceLength(buffer)
    return ';'.repeat(length)
  }

  const length = buffer.readUInt32LE(layout.sourceHashOffset)
  return length > 1 ? '"' + '\u200b'.repeat(length - 2) + '"' : ''
}

/**
 * @param {string} label
 * @param {Buffer} buffer
 * @param {ReturnType<typeof detectHeaderLayout>} layout
 */
function dumpHeader(label, buffer, layout) {
  const hashEnd = layout.sourceHashOffset + layout.sourceHashSize
  console.error(`[bytenode] ${label} (${layout.layout})`, {
    versionHash: buffer.readUInt32LE(4),
    sourceHash: buffer.toString('hex', layout.sourceHashOffset, hashEnd),
    flagHash: buffer.readUInt32LE(layout.flagHashOffset),
    roChecksum: buffer.readUInt32LE(layout.readOnlySnapshotChecksumOffset),
    payloadLength: buffer.readUInt32LE(layout.payloadLengthOffset),
    trustedLength:
      layout.trustedPayloadLengthOffset === null ? null : buffer.readUInt32LE(layout.trustedPayloadLengthOffset),
    checksum: buffer.readUInt32LE(layout.checksumOffset),
    sourceLength: readStoredSourceLength(buffer, layout)
  })
}

/**
 * @param {Buffer} input
 * @param {string} [filename]
 * @returns {module:vm.Script}
 * @throws {Error}
 */
export default function generateScript(input, filename) {
  const cachedData = isBytecode(input) ? input : brotliDecompressSync(input)

  if (!isBytecode(cachedData)) {
    throw new Error('Invalid bytecode buffer')
  }

  const layout = detectHeaderLayout(cachedData)
  const source = createDummyCode(cachedData, layout)
  // V8 looks up source and filename before it considers cachedData. Compile
  // the exact placeholder under a separate name to avoid returning the dummy.
  const dummy = layout.extended
    ? compileCode(source, false, `bytenode-runtime-dummy-${process.pid}-${++dummyCounter}`)
    : compileCode('"ಠ_ಠ"')

  if (process.env.BYTENODE_DEBUG) {
    dumpHeader(filename || '<buffer>', cachedData, layout)
    dumpHeader('runtime', dummy, detectHeaderLayout(dummy))
  }

  patchRuntimeHeader(cachedData, dummy, layout)
  const script = new vm.Script(source, { cachedData, filename })

  if (script.cachedDataRejected) {
    throw new Error('Invalid or incompatible cached data (cachedDataRejected)')
  }

  return script
}
