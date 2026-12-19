// Read-only projections of species data: battle learning tables are outside
// encounter/capture planning. Original identifier nodes keep their bindings.
export function createSpeciesProjection({ ast, scopes, paths, prop, moduleProperty }) {
  const learning = new Set(['learn', 'learnAll']);
  const mutations = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin', 'set', 'add', 'delete', 'clear']);
  const species = new Set(), records = new WeakSet(), declarations = [], loops = [], callbacks = [], experienceCopies = new WeakSet();
  const rootId = moduleProperty('Game', 'DEX')?.value;
  if (rootId?.type === 'Identifier') species.add(scopes.binding(rootId));
  const field = node => node?.key?.name ?? node?.key?.value;
  function walk(node, fn, parent = null, key = null) {
    if (!node?.type) return;
    fn(node, parent, key);
    for (const [name, value] of Object.entries(node)) {
      if (Array.isArray(value)) { for (const child of value) if (child?.type) walk(child, fn, node, name); }
      else if (value?.type) walk(value, fn, node, name);
    }
  }
  function directSpecies(node) {
    if (node?.type === 'Identifier' && species.has(scopes.binding(node))) return true;
    if (node?.type === 'MemberExpression' || node?.type === 'Identifier') {
      for (const encoded of paths(node)) {
        const path = JSON.parse(encoded);
        if (path[0] === 'POKEDEX' || path[0] === 'Game' && path[1] === 'DEX') return true;
      }
    }
    return false;
  }
  function containsSpecies(node) {
    let found = false;
    walk(node, n => { if (!found && directSpecies(n)) found = true; });
    return found;
  }
  function readonlyMember(node) {
    return node?.type === 'Identifier' || node?.type === 'Literal'
      || node?.type === 'MemberExpression' && readonlyMember(node.object) && (!node.computed || readonlyMember(node.property));
  }
  walk(ast, node => {
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && node.init) declarations.push(node);
    if (node.type === 'ForOfStatement') loops.push(node);
    if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression') callbacks.push(node);
    if (node.type === 'AssignmentExpression' && node.operator === '=' && node.left.type === 'MemberExpression'
      && [...paths(node.left)].some(encoded => JSON.parse(encoded)[0] === 'BASE_EXP')
      && (node.right.type === 'Literal' && typeof node.right.value === 'number'
        || node.right.type === 'MemberExpression' && readonlyMember(node.right)
        && [...paths(node.right)].some(encoded => JSON.parse(encoded)[0] === 'BASE_EXP'))) experienceCopies.add(node.left);
  });
  for (let pass = 0; pass < 12; pass++) {
    let changed = false;
    const mark = id => { const binding = id?.type === 'Identifier' && scopes.binding(id); if (binding && !species.has(binding)) { species.add(binding); changed = true; } };
    for (const node of declarations) if (containsSpecies(node.init)) { mark(node.id); if (node.init.type === 'ObjectExpression') records.add(node.init); }
    for (const loop of loops) if (containsSpecies(loop.right)) {
      if (loop.left.type === 'VariableDeclaration') for (const d of loop.left.declarations) mark(d.id);
      else mark(loop.left);
    }
    for (const call of callbacks) if (containsSpecies(call.callee.object)) {
      for (const callback of call.arguments) if (['FunctionExpression', 'ArrowFunctionExpression'].includes(callback.type)) mark(callback.params[0]);
    }
    if (!changed) break;
  }
  function ignoreWriteTarget(target) {
    if (experienceCopies.has(target)) return true;
    for (let node = target; node?.type === 'MemberExpression'; node = node.object) {
      if (learning.has(prop(node)) && containsSpecies(node.object)) return true;
    }
    return false;
  }
  const isMoves = target => [...paths(target)].some(encoded => JSON.parse(encoded)[0] === 'MOVES');
  function learningPreparation(node) {
    let hasLearning = false, otherWrite = false;
    walk(node, n => {
      let target;
      if (n.type === 'AssignmentExpression') target = n.left;
      else if (n.type === 'UpdateExpression' || n.type === 'UnaryExpression' && n.operator === 'delete') target = n.argument;
      else if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && mutations.has(prop(n.callee))) target = n.callee.object;
      if (n.type === 'CallExpression' && n.callee.type === 'Identifier') otherWrite = true;
      if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && !mutations.has(prop(n.callee))) {
        const name = prop(n.callee), objectNative = n.callee.object.type === 'Identifier' && n.callee.object.name === 'Object' && !scopes.binding(n.callee.object);
        const nativeRead = objectNative && ['values', 'keys', 'entries'].includes(name);
        const defineTemporary = objectNative && name === 'defineProperty' && n.arguments[0]?.type === 'ObjectExpression';
        if (!nativeRead && !defineTemporary && !['filter', 'map', 'flatMap', 'flat', 'concat', 'slice', 'includes', 'indexOf'].includes(name)) otherWrite = true;
      }
      if (!target) return;
      if (ignoreWriteTarget(target)) hasLearning = true;
      else if (!isMoves(target)) otherWrite = true;
    });
    return hasLearning && !otherWrite;
  }
  function pure(node) {
    if (!node) return true;
    if (['Identifier', 'Literal', 'ThisExpression'].includes(node.type)) return true;
    if (node.type === 'MemberExpression') return pure(node.object) && (!node.computed || pure(node.property));
    if (['ArrowFunctionExpression', 'FunctionExpression'].includes(node.type)) return pure(node.body);
    if (node.type === 'BlockStatement') return node.body.every(s => s.type === 'ReturnStatement' && pure(s.argument));
    if (node.type === 'CallExpression') {
      if (node.callee.type !== 'MemberExpression') return false;
      const name = prop(node.callee);
      const nativeObject = node.callee.object.type === 'Identifier' && node.callee.object.name === 'Object' && !scopes.binding(node.callee.object);
      return (nativeObject && ['values', 'keys', 'entries'].includes(name) || ['filter', 'map', 'flatMap', 'flat', 'concat', 'slice', 'includes', 'indexOf'].includes(name))
        && pure(node.callee.object) && node.arguments.every(pure);
    }
    if (['AssignmentExpression', 'UpdateExpression', 'AwaitExpression', 'YieldExpression', 'NewExpression'].includes(node.type) || node.type === 'UnaryExpression' && node.operator === 'delete') return false;
    let result = true;
    for (const [name, value] of Object.entries(node)) {
      if (['start', 'end', 'loc', 'raw'].includes(name)) continue;
      if (Array.isArray(value)) { if (!value.every(child => !child?.type || pure(child))) result = false; }
      else if (value?.type && !pure(value)) result = false;
    }
    return result;
  }
  function projectData(node) {
    if (node?.type !== 'ArrayExpression') return node;
    return { ...node, elements: node.elements.map(record => record?.type === 'ObjectExpression'
      ? { ...record, properties: record.properties.filter(p => !(p.type === 'Property' && !p.computed && learning.has(field(p)))) } : record) };
  }
  const cache = new WeakMap();
  function rewrite(node) {
    if (!node?.type) return node;
    if (node.type === 'AssignmentExpression' && ignoreWriteTarget(node.left) || node.type === 'UpdateExpression' && ignoreWriteTarget(node.argument)
      || node.type === 'UnaryExpression' && node.operator === 'delete' && ignoreWriteTarget(node.argument)
      || node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && mutations.has(prop(node.callee)) && ignoreWriteTarget(node.callee.object)) return null;
    if (node.type === 'IfStatement' && learningPreparation(node)) return null;
    if (node.type === 'ExpressionStatement') { const expression = rewrite(node.expression); return expression ? { ...node, expression } : null; }
    if (node.type === 'LogicalExpression') {
      const right = rewrite(node.right);
      if (!right) return pure(node.left) ? null : node.left;
    }
    if (node.type === 'SequenceExpression') {
      const expressions = node.expressions.map(rewrite).filter(Boolean);
      return expressions.length ? { ...node, expressions } : null;
    }
    const out = { ...node };
    for (const [name, value] of Object.entries(node)) {
      if (Array.isArray(value)) out[name] = value.map(child => child?.type ? rewrite(child) : child).filter((child, index) => child !== null || value[index] === null);
      else if (value?.type) out[name] = rewrite(value);
    }
    if (node.type === 'Identifier' || node.type === 'Literal') return node;
    if (node.type === 'ObjectExpression' && records.has(node)) out.properties = out.properties.filter(p => !(p.type === 'Property' && !p.computed && learning.has(field(p))));
    if (node.type === 'ForOfStatement' && (!out.body || out.body.type === 'BlockStatement' && !out.body.body.length)) return pure(out.right) ? null : { ...out, body: { type: 'EmptyStatement' } };
    if (node.type === 'IfStatement' && !out.consequent) return out.alternate ? { ...out, consequent: { type: 'EmptyStatement' } } : pure(out.test) ? null : { type: 'ExpressionStatement', expression: out.test };
    return out;
  }
  function dropUnused(node) {
    const used = new Set();
    walk(node, (n, parent, key) => { if (n.type === 'Identifier' && !scopes.declarations.has(n) && !scopes.isProperty(n, parent, key)) used.add(scopes.binding(n)); });
    let changed = false;
    function trim(n) {
      if (!n?.type) return n;
      if (n.type === 'VariableDeclaration' && n.kind !== 'var') {
        const declarations = n.declarations.filter(d => d.id.type !== 'Identifier' || used.has(scopes.binding(d.id)) || !pure(d.init));
        if (declarations.length !== n.declarations.length) changed = true;
        if (!declarations.length) return null;
        n = { ...n, declarations };
      }
      const out = { ...n };
      for (const [key, value] of Object.entries(n)) {
        if (Array.isArray(value)) out[key] = value.map(x => x?.type ? trim(x) : x).filter((x, index) => x !== null || value[index] === null);
        else if (value?.type) out[key] = trim(value);
      }
      return n.type === 'Identifier' || n.type === 'Literal' ? n : out;
    }
    return { node: trim(node), changed };
  }
  function project(node) {
    if (!node?.type) return node;
    if (cache.has(node)) return cache.get(node);
    let out = rewrite(node);
    for (let i = 0; out && i < 5; i++) { const next = dropUnused(out); out = next.node; if (!next.changed) break; }
    cache.set(node, out);
    return out;
  }
  return { project, projectData, ignoreWriteTarget };
}
