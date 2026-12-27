// The ordinary-chapter forecast rejects STORY.CHAPTERS[ch].league chapters.
// Only the reviewed league-route constructor is outside that input domain.
// Its body is unreachable in the admitted input domain. Keep the condition
// and alternate: league routes must not fall through to
// the ordinary wild route, and every other/unknown branch stays protected.
const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

export function projectOrdinaryChapter(fn, { scopes, paths }) {
  if (!FUNCTIONS.has(fn?.type) || fn.body?.type !== 'BlockStatement'
      || scopes.observedFunctions?.has(fn) || fn.params[0]?.type !== 'Identifier') return fn;
  const chapterIndex = scopes.binding(fn.params[0]);
  if (!chapterIndex) return fn;
  const sameBinding = (node, binding) => node?.type === 'Identifier' && scopes.binding(node) === binding;
  const member = (node, name) => node?.type === 'MemberExpression' && !node.computed && !node.optional
    && node.property?.type === 'Identifier' && node.property.name === name;
  const literal = (node, value) => node?.type === 'Literal' && node.value === value;
  const exactPath = (node, expected) => {
    const found = [...paths(node)];
    return found.length === 1 && found[0] === JSON.stringify(expected);
  };

  // The chapter must be the function's own const binding initialized from the
  // exact exported STORY table and the first parameter, not a similarly named
  // local, a reassigned alias, or an arbitrary object with a `league` field.
  const chapters = new Set();
  for (const statement of fn.body.body) {
    if (statement.type !== 'VariableDeclaration' || statement.kind !== 'const') continue;
    for (const declaration of statement.declarations) {
      const binding = declaration.id.type === 'Identifier' && scopes.binding(declaration.id);
      const init = declaration.init;
      if (binding && binding.definition === init && init?.type === 'MemberExpression' && init.computed && !init.optional
          && exactPath(init.object, ['STORY', 'CHAPTERS']) && sameBinding(init.property, chapterIndex)) chapters.add(binding);
    }
  }
  if (!chapters.size) return fn;

  const routeTest = (test, step) => test?.type === 'BinaryExpression' && test.operator === '==='
    && member(test.left, 'kind') && sameBinding(test.left.object, step) && literal(test.right, 'route');
  function loopContext(node) {
    if (node.type !== 'ForOfStatement' || node.await || node.left?.type !== 'VariableDeclaration'
        || node.left.kind !== 'const' || node.left.declarations.length !== 1 || !member(node.right, 'steps')) return null;
    const declaration = node.left.declarations[0];
    const chapter = node.right.object.type === 'Identifier' && scopes.binding(node.right.object);
    const step = declaration.id.type === 'Identifier' && scopes.binding(declaration.id);
    return !declaration.init && step && chapters.has(chapter) ? { chapter, step } : null;
  }
  function rewrite(node, context = null) {
    if (!node?.type || FUNCTIONS.has(node.type)) return node;
    const loop = loopContext(node);
    if (loop) context = loop;
    if (context && node.type === 'IfStatement' && node.test?.type === 'LogicalExpression' && node.test.operator === '&&'
        && routeTest(node.test.left, context.step) && member(node.test.right, 'league')
        && sameBinding(node.test.right.object, context.chapter)
        && node.alternate?.type === 'IfStatement' && routeTest(node.alternate.test, context.step)) {
      return { ...node, consequent: { type: 'EmptyStatement' }, alternate: rewrite(node.alternate, context) };
    }
    let out = node;
    for (const [key, value] of Object.entries(node)) {
      if (Array.isArray(value)) {
        const next = value.map(child => child?.type ? rewrite(child, context) : child);
        if (next.some((child, index) => child !== value[index])) out = { ...out, [key]: next };
      } else if (value?.type) {
        const next = rewrite(value, context);
        if (next !== value) out = { ...out, [key]: next };
      }
    }
    return out;
  }
  const body = rewrite(fn.body);
  return body === fn.body ? fn : { ...fn, body };
}
