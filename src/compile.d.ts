import type { Buffer } from 'node:buffer'

export default function compileCode(javascriptCode: string, compress?: boolean, filename?: string): Buffer
