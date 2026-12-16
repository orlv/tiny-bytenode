// Port of bytenode/bytenode@93d0068 (lib/cache-format.js).
// Offsets in V8 SerializedCodeData, in bytes.
const MAGIC = Buffer.from([0xde, 0xc0])
const MIN_HEADER_SIZE = 24
const WORD_SIZE = ['x64', 'arm64', 'ppc64', 's390x', 'mips64el', 'riscv64', 'loong64'].includes(process.arch) ? 8 : 4
const SHA256_PAYLOAD_OFFSET = 48
const SHA256_HEADER_SIZE = 56
const TRUSTED_LENGTH_OFFSET = 52
const PADDING_OFFSET = 60
const TRAILER_MAGIC = Buffer.from('BTSL')
const TRAILER_SIZE = 8
const END_POSITION_MARKER = Buffer.from('456000000000ffffffff', 'hex')
const FALLBACK_LENGTH_CAP = 64 * 1024 * 1024

/**
 * @param {Buffer} buffer
 * @returns {boolean}
 */
export function isBytecode(buffer) {
  return (
    Buffer.isBuffer(buffer) && buffer.length >= 4 && buffer.readUInt16LE(0) !== 0 && buffer.subarray(2, 4).equals(MAGIC)
  )
}

/**
 * @param {number} size
 * @returns {number}
 */
function align(size) {
  return Math.ceil(size / WORD_SIZE) * WORD_SIZE
}

/**
 * @param {Buffer} buffer
 * @returns {boolean}
 */
function hasTrailer(buffer) {
  return buffer.length >= TRAILER_SIZE && buffer.subarray(-TRAILER_SIZE, -4).equals(TRAILER_MAGIC)
}

/**
 * Electron 45 backported SHA-256 to V8 15.6. Inspect the declared payload
 * size because the V8 version alone cannot identify the header layout.
 *
 * @param {Buffer} buffer
 * @param {string} [version]
 * @returns {object}
 */
export function detectHeaderLayout(buffer, version = process.versions.node) {
  if (!Buffer.isBuffer(buffer) || buffer.length < MIN_HEADER_SIZE) {
    throw new Error('Invalid bytecode buffer: header is incomplete.')
  }

  const size = buffer.length - (hasTrailer(buffer) ? TRAILER_SIZE : 0)

  if (size >= SHA256_HEADER_SIZE) {
    const payloadLength = buffer.readUInt32LE(SHA256_PAYLOAD_OFFSET)
    const headerSize = size - payloadLength
    const trusted = headerSize === align(PADDING_OFFSET) && buffer.readUInt32LE(TRUSTED_LENGTH_OFFSET) <= payloadLength

    if (trusted || headerSize === SHA256_HEADER_SIZE) {
      return {
        layout: trusted ? 'v8-sha256-trusted' : 'v8-sha256',
        extended: true,
        headerSize,
        sourceHashOffset: 8,
        sourceHashSize: 32,
        flagHashOffset: 40,
        readOnlySnapshotChecksumOffset: 44,
        payloadLengthOffset: SHA256_PAYLOAD_OFFSET,
        trustedPayloadLengthOffset: trusted ? TRUSTED_LENGTH_OFFSET : null,
        checksumOffset: trusted ? 56 : 52,
        sourceLengthOffset: headerSize > PADDING_OFFSET ? PADDING_OFFSET : null
      }
    }
  }

  const [major, minor] = version.split('.').map(Number)
  const shifted = major === 8 && (minor === 8 || minor === 9)
  const sourceHashOffset = shifted ? 12 : 8
  return {
    layout: shifted ? 'v8.8/v8.9' : major >= 12 ? 'node>=12' : 'node 9/10/11',
    extended: false,
    headerSize: align(sourceHashOffset + 20),
    sourceHashOffset,
    sourceHashSize: 4,
    flagHashOffset: sourceHashOffset + 4,
    readOnlySnapshotChecksumOffset: sourceHashOffset + 8,
    payloadLengthOffset: sourceHashOffset + 12,
    trustedPayloadLengthOffset: null,
    checksumOffset: sourceHashOffset + 16,
    sourceLengthOffset: null
  }
}

/**
 * @param {Buffer} buffer
 * @param {ReturnType<typeof detectHeaderLayout>} [layout]
 * @returns {number|null}
 */
export function readStoredSourceLength(buffer, layout = detectHeaderLayout(buffer)) {
  if (hasTrailer(buffer)) {
    return buffer.readUInt32LE(buffer.length - 4)
  }

  if (layout.sourceLengthOffset === null) {
    return null
  }

  const stored = buffer.readUInt32LE(layout.sourceLengthOffset)
  return stored === 0 ? null : stored - 1
}

/**
 * @param {Buffer} buffer
 * @param {number} length
 * @param {ReturnType<typeof detectHeaderLayout>} [layout]
 * @returns {Buffer}
 */
export function writeSourceLength(buffer, length, layout = detectHeaderLayout(buffer)) {
  if (!layout.extended || !Number.isInteger(length) || length < 0 || length > 0xfffffffe) {
    return buffer
  }

  // Zero padding identifies older caches without a stored length.
  if (layout.sourceLengthOffset !== null) {
    buffer.writeUInt32LE(length + 1, layout.sourceLengthOffset)
    return buffer
  }

  // Electron 45 has no padding. Only append bytes when V8 skips payload checksums.
  if (buffer.readUInt32LE(layout.checksumOffset) !== 0 || hasTrailer(buffer)) {
    return buffer
  }

  const trailer = Buffer.alloc(TRAILER_SIZE)
  TRAILER_MAGIC.copy(trailer)
  trailer.writeUInt32LE(length, TRAILER_MAGIC.length)
  return Buffer.concat([buffer, trailer])
}

/**
 * Older SHA-256 caches have no stored length. Look for serialized end
 * positions, first in UncompiledData and then after zero start positions.
 *
 * @param {Buffer} buffer
 * @returns {number}
 */
export function guessSourceLength(buffer) {
  let best = 0
  let index = buffer.indexOf(END_POSITION_MARKER)

  while (index !== -1) {
    if (index >= 4) {
      const value = buffer.readUInt32LE(index - 4)

      if (value > best && value <= FALLBACK_LENGTH_CAP) {
        best = value
      }
    }

    index = buffer.indexOf(END_POSITION_MARKER, index + 1)
  }

  const positions = new Set()

  for (let offset = 0; offset + 8 <= buffer.length; offset++) {
    if (buffer.readUInt32LE(offset) !== 0) {
      continue
    }

    const value = buffer.readUInt32LE(offset + 4)

    if (value > 0 && value <= FALLBACK_LENGTH_CAP) {
      positions.add(value)
    }
  }

  for (const value of positions) {
    if (value > best && positions.has(value - 2)) {
      best = value
    }
  }

  return best || Math.min(buffer.length, FALLBACK_LENGTH_CAP)
}

/**
 * @param {Buffer} buffer
 * @param {Buffer} dummy
 * @param {string} [version]
 * @returns {object}
 */
export function patchRuntimeHeader(buffer, dummy, version = process.versions.node) {
  const layout = detectHeaderLayout(buffer, version)
  const end = layout.readOnlySnapshotChecksumOffset

  if (!Buffer.isBuffer(dummy) || dummy.length < (layout.extended ? end : MIN_HEADER_SIZE)) {
    throw new Error('Invalid bytecode buffer: header is incomplete.')
  }

  // Modern V8 needs the runtime flags and, on SHA-256 layouts, the dummy
  // source hash. Preserve the target snapshot checksum on Node 12+.
  const ranges = [[layout.extended ? layout.sourceHashOffset : layout.flagHashOffset, end]]

  if (!layout.extended && Number.parseInt(version, 10) < 12) {
    ranges.push([end, end + 4])
  }

  for (const [start, stop] of ranges) {
    dummy.copy(buffer, start, start, stop)
  }

  return { layout: layout.layout, extended: layout.extended, ranges, header: layout }
}
