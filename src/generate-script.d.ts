import type { Buffer } from 'node:buffer'
import type { Script } from 'node:vm'

export default function generateScript(input: Buffer, filename?: string, options?: { clearInput?: boolean }): Script
