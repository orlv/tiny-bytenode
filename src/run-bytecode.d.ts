import type { Buffer } from 'node:buffer'

export default function runBytecode(bytecodeBuffer: Buffer, options?: { clearInput?: boolean }): unknown
