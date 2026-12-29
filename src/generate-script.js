import { createHash } from 'node:crypto'
import { brotliDecompressSync } from 'node:zlib'
import vm from 'node:vm'
import compileCode from './compile.js'
import { detectHeaderLayout, guessSourceLength, isBytecode, readStoredSourceLength } from './cache-format.js'

let rejectedCount = 0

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
 * @param {object} [options]
 * @param {boolean} [options.clearInput] - Overwrite the input buffer as soon as it is no longer needed.
 * @returns {module:vm.Script}
 * @throws {Error}
 */
export default function generateScript(input, filename, options) {
  const clearInput = options?.clearInput === true
  let cachedData

  if (isBytecode(input)) {
    cachedData = clearInput ? input : Buffer.from(input)
  } else {
    try {
      cachedData = brotliDecompressSync(input)
    } finally {
      if (clearInput) {
        input.fill(0)
      }
    }
  }

  try {
    if (!isBytecode(cachedData)) {
      throw new Error('Invalid bytecode buffer')
    }

    const layout = detectHeaderLayout(cachedData)
    const length = layout.extended
      ? (readStoredSourceLength(cachedData, layout) ?? guessSourceLength(cachedData))
      : cachedData.readUInt32LE(layout.sourceHashOffset)

    // V8 looks up the source and filename before reading cachedData. Reuse the key only for identical bytecode.
    const hash = createHash('sha256').update(cachedData).digest('hex')
    // Patched V8 skips diagnostic reparsing for this placeholder.
    const source = `// @no-source:${rejectedCount}:${hash}`.padEnd(length)
    const dummy = compileCode(source, false, `${filename}.dummy`)

    if (process.env.BYTENODE_DEBUG) {
      dumpHeader(filename || '<buffer>', cachedData, layout)
      dumpHeader('runtime', dummy, detectHeaderLayout(dummy))
    }

    // Match the placeholder and runtime flags, preserving the original snapshot checksum.
    dummy.copy(cachedData, layout.sourceHashOffset, layout.sourceHashOffset, layout.readOnlySnapshotChecksumOffset)
    const script = new vm.Script(source, { cachedData, filename })

    if (script.cachedDataRejected) {
      // V8 cached the empty comment on failure. A retry must bypass it.
      rejectedCount++
      throw new Error('Invalid or incompatible cached data (cachedDataRejected)')
    }

    return script
  } finally {
    cachedData.fill(0)
  }
}
