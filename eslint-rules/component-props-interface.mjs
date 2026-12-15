import ts from 'typescript'

function isComponent(node) {
  if (node.id?.type === 'Identifier' && /^[A-Z]/.test(node.id.name)) {
    return true
  }

  let expression = node
  while (expression.parent?.type === 'CallExpression' && expression.parent.arguments[0] === expression) {
    const callee = expression.parent.callee
    const wrapper = callee.type === 'MemberExpression' && !callee.computed ? callee.property : callee
    if (wrapper.type !== 'Identifier' || !['memo', 'forwardRef'].includes(wrapper.name)) {
      break
    }

    expression = expression.parent
  }

  const declaration = expression.parent
  return declaration?.type === 'VariableDeclarator'
    && declaration.id.type === 'Identifier'
    && /^[A-Z]/.test(declaration.id.name)
}

export default {
  meta: {
    type: 'suggestion',
    schema: [],
    messages: { useInterface: 'Declare component props with a named TypeScript interface.' },
  },
  create(context) {
    const { program, esTreeNodeToTSNodeMap, getTypeAtLocation } = context.sourceCode.parserServices
    const checker = program.getTypeChecker()

    function checkProps(node) {
      const [props] = node.params
      if (!props || !isComponent(node)) {
        return
      }

      const annotation = (props.typeAnnotation ?? props.left?.typeAnnotation)?.typeAnnotation
      let symbol
      if (annotation?.type === 'TSTypeReference') {
        symbol = checker.getSymbolAtLocation(esTreeNodeToTSNodeMap.get(annotation.typeName))
        if (symbol?.flags & ts.SymbolFlags.Alias) {
          symbol = checker.getAliasedSymbol(symbol)
        }
      } else if (!annotation) {
        const type = getTypeAtLocation(props)
        symbol = type.aliasSymbol ?? type.getSymbol()
      }

      if (!(symbol?.flags & ts.SymbolFlags.Interface)) {
        context.report({
          node: annotation ?? props,
          messageId: 'useInterface'
        })
      }
    }

    return {
      FunctionDeclaration: checkProps,
      FunctionExpression: checkProps,
      ArrowFunctionExpression: checkProps,
    }
  },
}
