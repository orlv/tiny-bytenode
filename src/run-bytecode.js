import generateScript from './generate-script.js'

/**
 * Runs v8 bytecode buffer and returns the result.
 *
 * @param {Buffer} bytecodeBuffer - The buffer object that was created using compileCode function.
 * @param {object} [options]
 * @param {boolean} [options.clearInput] - Overwrite the input buffer before execution, even if loading fails.
 * @returns {object|undefined} - The result of the very last statement executed in the script.
 */
export default function runBytecode(bytecodeBuffer, options) {
  if (!Buffer.isBuffer(bytecodeBuffer)) {
    throw new Error('bytecodeBuffer must be a buffer object.')
  }

  const script = generateScript(bytecodeBuffer, undefined, options)

  return script.runInThisContext()
}
