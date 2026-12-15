export default {
  meta: {
    type: 'layout',
    fixable: 'whitespace',
    schema: [],
    messages: { openingNewline: 'Start multiline object properties on a new line.' }
  },
  create({ sourceCode, report }) {
    return {
      ObjectExpression(node) {
        const [firstProperty] = node.properties
        const { start, end } = node.loc
        if (start.line === end.line || firstProperty?.loc.start.line !== start.line) {
          return
        }

        const openingBrace = sourceCode.getFirstToken(node)
        const nextToken = sourceCode.getTokenAfter(openingBrace, { includeComments: true })

        report({
          node: openingBrace,
          messageId: 'openingNewline',
          fix(fixer) {
            return fixer.replaceTextRange([openingBrace.range[1], nextToken.range[0]], '\n')
          }
        })
      }
    }
  }
}
