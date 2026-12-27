// Projections of the reviewed presentation and battle-learning fields only.
// Call project after the learning/effect projections, for every selected unit
// and binding. Identifier nodes are retained so their original bindings survive.
export function createFieldProjection({ ast, scopes, paths, prop, moduleProperty }) {
  const drops = new Map(), arrayColumns = new Map(), ignoredWrites = new Set(), parents = new WeakMap();
  const cache = new WeakMap(), guarded = new Set(['src', 'source', 'color', 'xp', 'price']);
  const location = n => n?.type && Number.isInteger(n.start) && Number.isInteger(n.end) ? `${n.type}:${n.start}:${n.end}` : null;
  const name = p => p?.key?.type === 'Identifier' ? p.key.name : p?.key?.value;
  const plain = p => p?.type === 'Property' && !p.computed && !p.method && p.kind === 'init';
  const string = n => n?.type === 'Literal' && typeof n.value === 'string';
  const strings = n => n?.type === 'ArrayExpression' && n.elements.every(string);
  const numeric = n => n?.type === 'Literal' && typeof n.value === 'number' && Number.isFinite(n.value);
  const hex = n => string(n) && /^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i.test(n.value);
  const field = (n, key) => n?.type === 'ObjectExpression' ? n.properties.find(p => plain(p) && name(p) === key)?.value : null;
  function walk(n, fn, parent = null, key = null) {
    if (!n?.type) return;
    fn(n, parent, key);
    for (const [k, v] of Object.entries(n)) {
      if (Array.isArray(v)) { for (const c of v) if (c?.type) walk(c, fn, n, k); }
      else if (v?.type) walk(v, fn, n, k);
    }
  }
  function resolve(n, seen = new Set()) {
    if (n?.type !== 'Identifier') return n;
    const b = scopes.binding(n);
    if (!b || seen.has(b)) return n;
    seen.add(b);
    return resolve(b.definition, seen);
  }
  walk(ast, (n, parent) => { if (parent) parents.set(n, parent); });
  function discarded(n) {
    const parent = parents.get(n);
    if (parent?.type === 'ExpressionStatement') return true;
    return parent?.type === 'SequenceExpression' && (parent.expressions.at(-1) !== n || discarded(parent));
  }
  function mark(n, keys, predicate) {
    if (n?.type !== 'ObjectExpression') return;
    for (const p of n.properties) if (plain(p) && keys.includes(name(p)) && predicate(p.value)) {
      const id = location(p); if (id) drops.set(id, predicate);
    }
  }
  function records(n, fn) {
    n = resolve(n);
    if (n?.type === 'ObjectExpression') for (const p of n.properties) if (plain(p) && p.value.type === 'ObjectExpression') fn(p.value);
  }

  // Chapter topology and identity stay protected. Only the known display-text
  // slots in steps, gifts, rewards and individual loot rewards are omitted.
  const chapters = resolve(moduleProperty('STORY', 'CHAPTERS')?.value);
  if (chapters?.type === 'ArrayExpression') for (const chapter of chapters.elements) {
    const steps = field(chapter, 'steps');
    if (steps?.type !== 'ArrayExpression') continue;
    for (const step of steps.elements) {
      mark(step, ['text'], string);
      mark(field(step, 'gift'), ['text'], string);
      mark(field(step, 'reward'), ['text'], string);
      records(field(step, 'loot'), reward => mark(reward, ['text'], string));
    }
  }
  records(moduleProperty('CONFIG', 'EXP_CANDIES')?.value, record => mark(record, ['xp', 'price'], numeric));
  // TYPES is a whole exported data object rather than an exported API field.
  walk(ast, n => {
    if (n.type === 'AssignmentExpression' && n.operator === '=' && [...paths(n.left)].some(p => JSON.parse(p).length === 1 && JSON.parse(p)[0] === 'TYPES')) {
      records(n.right, record => mark(record, ['color'], hex));
    }
  });

  // The catalog binding is taken from the SCENES export, never guessed from
  // object shape or a variable name. Scene keys and all indoor/unknown fields
  // remain in both initial records and the later catalog assignments.
  const catalogId = moduleProperty('SCENES', 'catalog')?.value;
  const catalog = catalogId?.type === 'Identifier' ? scopes.binding(catalogId) : null;
  const isCatalog = n => n?.type === 'Identifier' && catalog && scopes.binding(n) === catalog;
  const staticMember = n => n?.type === 'MemberExpression' && (!n.computed || n.property.type === 'Literal' && ['string', 'number'].includes(typeof n.property.value));
  const catalogRecord = n => staticMember(n) && isCatalog(n.object);
  records(catalogId, record => mark(record, ['src', 'source'], string));
  walk(ast, n => {
    if (n.type !== 'AssignmentExpression' || n.operator !== '=') return;
    if (catalogRecord(n.left)) mark(n.right, ['src', 'source'], string);
    if (staticMember(n.left) && catalogRecord(n.left.object) && ['src', 'source'].includes(prop(n.left)) && string(n.right) && discarded(n)) {
      const id = location(n.left); if (id) ignoredWrites.add(id);
    }
  });

  const forms = resolve(moduleProperty('FORMS', 'LIST')?.value);
  const formField = n => string(n) || strings(n);
  const markForm = n => mark(n, ['move', 'moves'], formField);
  if (forms?.type === 'ArrayExpression') for (const entry of forms.elements) {
    if (entry?.type === 'ObjectExpression') { markForm(entry); continue; }
    const call = entry?.type === 'SpreadElement' && entry.argument;
    if (call?.type !== 'CallExpression' || call.callee.type !== 'MemberExpression' || prop(call.callee) !== 'map' || call.arguments.length !== 1) continue;
    const rows = call.callee.object, fn = call.arguments[0];
    if (rows.type !== 'ArrayExpression' || !['ArrowFunctionExpression', 'FunctionExpression'].includes(fn.type) || fn.body.type !== 'ObjectExpression') continue;
    markForm(fn.body);
    const pattern = fn.params[0];
    if (pattern?.type !== 'ArrayPattern' || !pattern.elements.length) continue;
    const column = pattern.elements.length - 1, parameter = pattern.elements[column];
    if (parameter?.type !== 'Identifier' || !rows.elements.length || !rows.elements.every(row => strings(row) && row.elements.length === pattern.elements.length)) continue;
    const binding = scopes.binding(parameter);
    const properties = fn.body.properties.filter(p => plain(p) && ['move', 'moves'].includes(name(p)) && p.value.type === 'Identifier' && scopes.binding(p.value) === binding);
    if (!properties.length) continue;
    const permitted = new Set(properties.map(p => p.value));
    let otherRead = false;
    walk(fn.body, (n, parent, key) => { if (n.type === 'Identifier' && scopes.binding(n) === binding && !scopes.isProperty(n, parent, key) && !permitted.has(n)) otherRead = true; });
    if (otherRead) continue;
    for (const p of properties) drops.set(location(p), n => n?.type === 'Identifier' && scopes.binding(n) === binding);
    // The reviewed Rotom move parameter is the last matrix column and has no
    // other consumer. Its source values and unused destructuring slot must be
    // projected together with the forwarding move property.
    arrayColumns.set(location(pattern), column);
    for (const row of rows.elements) arrayColumns.set(location(row), column);
  }

  function ignoreWriteTarget(target) { return ignoredWrites.has(location(target)); }
  function rejectNewReads(node) {
    walk(node, (n, parent) => {
      const read = n.type === 'MemberExpression' ? prop(n)
        : n.type === 'Property' && parent?.type === 'ObjectPattern' && !n.computed ? name(n) : null;
      if (!guarded.has(read)) return;
      if (n.type === 'MemberExpression' && parent?.type === 'AssignmentExpression' && parent.left === n && parent.operator === '=') return;
      throw Object.assign(new Error('受保护规则开始读取已排除的展示字段：' + read), { code: 'FIELD_SCOPE_CHANGED' });
    });
  }
  function rewrite(n) {
    if (!n?.type) return n;
    if (n.type === 'AssignmentExpression' && n.operator === '=' && ignoreWriteTarget(n.left) && string(n.right)) return null;
    if (n.type === 'Property') { const check = drops.get(location(n)); if (check && plain(n) && check(n.value)) return null; }
    if (n.type === 'Identifier' || n.type === 'Literal') return n;
    const out = { ...n };
    for (const [k, v] of Object.entries(n)) {
      if (Array.isArray(v)) out[k] = v.map(c => c?.type ? rewrite(c) : c).filter((c, i) => c !== null || v[i] === null);
      else if (v?.type) out[k] = rewrite(v);
    }
    const column = arrayColumns.get(location(n));
    if (column !== undefined && ['ArrayExpression', 'ArrayPattern'].includes(n.type)) out.elements = out.elements.filter((_, i) => i !== column);
    if (n.type === 'SequenceExpression') return out.expressions.length ? out : null;
    if (n.type === 'ExpressionStatement' && !out.expression) return null;
    return out;
  }
  function project(node) {
    if (!node?.type) return node;
    if (cache.has(node)) return cache.get(node);
    // This guard sees only selected units, after unrelated learning/effect
    // removal. UI readers elsewhere in the raw bundle do not disable the
    // allowance. Any newly selected consumption fails closed, even via an
    // unrecognized alias; the caller must re-audit that expanded rule scope.
    rejectNewReads(node);
    const out = rewrite(node);
    cache.set(node, out);
    return out;
  }
  return { project, ignoreWriteTarget };
}
