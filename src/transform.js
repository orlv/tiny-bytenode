/**
 * Replace arrows in the final bundle, leaving strings, comments and other functions intact.
 * @param {string} code
 * @param {boolean|'async'} mode
 * @param {(code:string) => object} parse
 * @returns {Array<[number, number, string]>}
 */
export function arrowEdits(code, mode, parse) {
  const out = []

  if (!mode || !code.includes('=>') || (mode === 'async' && !code.includes('async'))) {
    return out
  }

  let prefix = '__capture'

  while (code.includes(prefix)) {
    prefix += '_'
  }

  /**
   * @param {object} node
   * @param {Map<string,string>|null} scope
   * @param {object|null} parent
   * @param {object} [outer]
   */
  function visit(node, scope, parent, outer = node) {
    if (node.type === 'ParenthesizedExpression') {
      visit(node.expression, scope, parent, outer)
      return
    }

    if (node.type === 'ArrowFunctionExpression' && (node.async || mode === true)) {
      const captures = scope ?? new Map()
      const { params, body, expression } = node
      const first = params[0]?.start ?? body.start
      const last = params.at(-1)?.end ?? first
      const open = [node.start, first, node.async ? '(async function(' : '(function(']
      out.push(open)
      visit(params, captures, node)
      out.push([last, body.start, expression ? '){return (' : ')'])
      visit(body, captures, node)
      let close = expression ? ')})' : ')'

      // Read lexical values lazily, even for an arrow created before super().
      if (!scope && captures.size) {
        open[2] = `((${[...captures.values()].join(',')})=>${open[2]}`
        close += `)(${[...captures.keys()].join(',')})`
      }

      out.push([node.end, node.end, close])
      return
    }

    if (scope) {
      const called = parent.type === 'CallExpression' && parent.callee === outer
      const property = !parent.computed && (parent.key === outer || parent.property === outer)
      const args = node.type === 'Identifier' && node.name === 'arguments' && !property
      const target = node.type === 'MetaProperty' && node.meta.name === 'new'
      const member = node.type === 'MemberExpression' && node.object.type === 'Super'

      if (node.type === 'ThisExpression' || args || target || member || node.type === 'Super') {
        let getter = args ? '()=>arguments' : target ? '()=>new.target' : '()=>this'

        if (member) {
          if (
            (parent.left === outer &&
              ['AssignmentExpression', 'ForInStatement', 'ForOfStatement'].includes(parent.type)) ||
            parent.type === 'UpdateExpression'
          ) {
            throw new Error('Cannot transform an arrow assigning to super. Lower the class before compiling bytecode.')
          }

          getter = 'k=>super[k]'

          if (called || parent.tag === outer) {
            getter = 'k=>{const f=super[k];return typeof f==="function"?Function.prototype.bind.call(f,this):f}'
          }
        } else if (node.type === 'Super') {
          getter = '(...a)=>super(...a)'
        }

        if (!scope.has(getter)) {
          scope.set(getter, prefix + scope.size)
        }

        const read = scope.get(getter)

        if (member && node.computed) {
          out.push([node.start, node.property.start, `(${read}(`])
          visit(node.property, scope, node)
          out.push([node.property.end, node.end, '))'])
        } else {
          const key = member ? JSON.stringify(node.property.name) : ''
          const value = node.type === 'Super' ? read : `(${read}(${key}))`
          out.push([node.start, node.end, args && parent.shorthand ? 'arguments:' + value : value])
        }

        return
      }

      if (called && node.type === 'Identifier' && node.name === 'eval' && !parent.optional) {
        throw new Error('Cannot preserve direct eval inside an arrow when compiling bytecode.')
      }
    }

    const ownScope =
      node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'StaticBlock'

    for (const child of Object.values(node)) {
      if (child && typeof child === 'object') {
        const field = node.type === 'PropertyDefinition' && node.value === child
        visit(child, ownScope || field ? null : scope, node)
      }
    }
  }

  visit(parse(code), null, null)
  return out
}
