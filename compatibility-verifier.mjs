/** Conservative build compatibility: parse text only; never evaluates downloaded code. */
import {parse} from './vendor/acorn.mjs';
import {createSpeciesProjection} from './verifier-species.mjs';
import {createFieldProjection} from './verifier-fields.mjs';
import {projectOrdinaryChapter} from './verifier-league.mjs';
import {getWildModel} from './engine/wild-model.mjs';
export const VERIFIER_ALGORITHM='model-api-v11';
const OFFICIAL_HOSTS=['pokecatch-online.app','pokecatch-online.pages.dev','pokecatch-online.netlify.app'];
const OMIT=new Set(['start','end','loc','range','raw','shorthand']);
const FN=new Set(['FunctionDeclaration','FunctionExpression','ArrowFunctionExpression']);
function trustedLootContext(){
  const result={noSureOwns:false,chapters:0,steps:0,lootMaps:0,ownsRules:0,sureRules:0};
  const plain=value=>value&&typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype;
  const data=(object,key)=>{const p=Object.getOwnPropertyDescriptor(object,key);if(p&&!('value'in p))throw Error('accessor');return p?.value;};
  try{
    const chapters=getWildModel().ns.STORY.CHAPTERS;if(!Array.isArray(chapters)||!chapters.length)return result;
    for(const chapter of chapters){
      if(!plain(chapter)||!Array.isArray(data(chapter,'steps')))return result;result.chapters++;
      for(const step of chapter.steps){
        if(!plain(step))return result;result.steps++;const loot=data(step,'loot');if(loot==null)continue;
        if(!plain(loot))return result;result.lootMaps++;
        for(const name of Reflect.ownKeys(loot)){
          const rule=data(loot,name);if(typeof rule==='number'&&Number.isFinite(rule))continue;
          if(!plain(rule))return result;const sure=data(rule,'sure'),owns=data(rule,'owns');
          if(sure)result.sureRules++;if(owns)result.ownsRules++;if(sure&&owns)return result;
        }
      }
    }
    result.noSureOwns=true;
  }catch{/* Unknown trusted data stays fully protected. */}
  return result;
}
function fail(code,message){throw Object.assign(new Error(message),{code});}
function children(node,visit){for(const [key,value] of Object.entries(node))if(!OMIT.has(key)){
  if(Array.isArray(value)){for(let i=0;i<value.length;i++)if(value[i]?.type)visit(value[i],key,i);}
  else if(value?.type)visit(value,key,null);
}}
function walk(node,visit,parent=null,key=null){if(!node?.type)return;visit(node,parent,key);children(node,(child,k)=>walk(child,visit,node,k));}
function scopesFor(ast,source,{validate=true,protectedNodes=null}={}){
  const enforce=node=>validate&&(!protectedNodes||protectedNodes.has(node));
  let serial=0;const nodes=new WeakMap(),parents=new WeakMap(),declarations=new WeakMap(),all=[];
  const scope=(parent,kind,owner)=>{const s={id:parent?`${parent.id}.${parent.children++}`:'0',children:0,parent,kind,owner,bindings:new Map()};serial++;all.push(s);return s;};
  const root=scope(null,'program',ast);
  const variableScope=s=>{while(s.parent&&!['function','program'].includes(s.kind))s=s.parent;return s;};
  function bind(pattern,s,kind,definition){if(!pattern)return;
    if(pattern.type==='Identifier'){let binding=s.bindings.get(pattern.name);if(!binding){binding={id:`${s.id}:${s.bindings.size}`,name:pattern.name,scope:s,kind,definition,pinned:false};s.bindings.set(pattern.name,binding);}declarations.set(pattern,binding);return;}
    if(pattern.type==='RestElement')bind(pattern.argument,s,kind,definition);
    else if(pattern.type==='AssignmentPattern')bind(pattern.left,s,kind,definition);
    else if(pattern.type==='ArrayPattern')for(const p of pattern.elements)bind(p,s,kind,definition);
    else if(pattern.type==='ObjectPattern')for(const p of pattern.properties)bind(p.type==='RestElement'?p.argument:p.value,s,kind,definition);
  }
  function visit(node,s,parent,key){if(!node?.type)return;
    if(parent)parents.set(node,parent);
    if(enforce(node)&&node.type==='WithStatement')fail('UNSUPPORTED_SYNTAX','代码包含无法静态核验的 with 作用域');
    if(node.type==='FunctionDeclaration'&&node.id){
      if(enforce(node)&&s.kind==='block'&&!(s.parent?.kind==='function'&&s.owner===s.parent.owner.body))fail('UNSUPPORTED_SCOPE','块级函数的作用域无法自动核验');
      bind(node.id,s,'function',node);
    }
    if(node.type==='ClassDeclaration'&&node.id)bind(node.id,s,'class',node);
    let local=s;
    if(FN.has(node.type)){
      local=scope(s,'function',node);
      if(node.type==='FunctionExpression'&&node.id)bind(node.id,local,'function',node);
      if(node.type!=='ArrowFunctionExpression')local.bindings.set('arguments',{id:`${local.id}:arguments`,name:'arguments',scope:local,kind:'implicit',definition:null,pinned:false});
      for(const p of node.params)bind(p,local,'parameter',p);
    }else if(node.type==='BlockStatement'||node.type==='SwitchStatement'||['ForStatement','ForInStatement','ForOfStatement'].includes(node.type))local=scope(s,'block',node);
    else if(node.type==='CatchClause'){local=scope(s,'block',node);bind(node.param,local,'catch',node);}
    else if(node.type==='ClassExpression'||node.type==='ClassDeclaration'){local=scope(s,'class',node);if(node.id)bind(node.id,local,'class',node);}
    nodes.set(node,local);
    if(node.type==='VariableDeclaration')for(const declaration of node.declarations)bind(declaration.id,node.kind==='var'?variableScope(local):local,node.kind,declaration.init);
    children(node,(child,k)=>visit(child,node.type==='SwitchStatement'&&k==='discriminant'?s:local,node,k));
  }
  visit(ast,root,null,null);
  const resolve=(name,s)=>{for(;s;s=s.parent)if(s.bindings.has(name))return s.bindings.get(name);return null;};
  const binding=node=>declarations.get(node)||resolve(node.name,nodes.get(node));
  const rawNameNodes=new WeakSet(),observedFunctions=new WeakSet();
  for(const b of root.bindings.values())b.pinned=true;
  const observe=definition=>{if(definition?.type){observedFunctions.add(definition);walk(definition,n=>rawNameNodes.add(n));}};
  function isProperty(node,parent,key){return !!parent&&((parent.type==='MemberExpression'&&key==='property'&&!parent.computed)||(['Property','MethodDefinition','PropertyDefinition'].includes(parent.type)&&key==='key'&&!parent.computed));}
  walk(ast,node=>{if(node.type==='AssignmentExpression'&&node.operator==='='&&node.left.type==='Identifier'){
    const b=binding(node.left);if(b){if(FN.has(node.right.type)||['ClassDeclaration','ClassExpression'].includes(node.right.type)){b.assignedFunction=true;(b.functionDefinitions||=[]).push(node.right);}else if(node.right.type==='Identifier')(b.assignmentAliases||=[]).push(node.right);}
  }});
  function functionBinding(node,seen=new Set()){
    if(node?.type!=='Identifier')return null;const b=binding(node);if(!b||seen.has(b))return null;seen.add(b);
    if(b.assignedFunction||b.kind==='function'||b.kind==='class'||FN.has(b.definition?.type)||['ClassDeclaration','ClassExpression'].includes(b.definition?.type))return b;
    const original=b.definition?.type==='Identifier'?functionBinding(b.definition,seen):null;if(original)return original;
    for(const alias of b.assignmentAliases||[]){const found=functionBinding(alias,seen);if(found)return found;}return null;
  }
  walk(ast,(node,parent,key)=>{
    if(!enforce(node))return;
    const nativeInspector=node.type==='Identifier'&&node.name==='Function'&&parent?.type==='MemberExpression'&&!parent.computed&&parent.object===node&&parent.property.name==='prototype'&&parents.get(parent)?.type==='MemberExpression'&&!parents.get(parent).computed&&parents.get(parent).property.name==='toString';
    if(node.type==='Identifier'&&!isProperty(node,parent,key)&&['eval','Function'].includes(node.name)&&!binding(node)&&!nativeInspector)fail('UNSUPPORTED_SYNTAX','动态执行或函数反射不在自动核验范围');
    if(node.type==='Literal'&&['eval','Function'].includes(node.value))fail('UNSUPPORTED_SYNTAX','动态执行名称不在自动核验范围');
    if(node.type==='MemberExpression'){
      const property=node.computed?(node.property.type==='Literal'?node.property.value:null):node.property.name;
      if(['eval','Function'].includes(property))fail('UNSUPPORTED_SYNTAX','动态执行接口不在自动核验范围');
      if(property==='constructor')fail('UNSUPPORTED_SYNTAX','constructor 反射不在自动核验范围');
      if(['name','toString','caller','arguments'].includes(property)){
        const b=functionBinding(node.object);if(b){b.pinned=true;if(property==='toString')for(const definition of [b.definition,...(b.functionDefinitions||[])])observe(definition);}
        if(FN.has(node.object.type)||node.object.type==='ClassExpression'){if(property==='toString')observe(node.object);else walk(node.object,n=>rawNameNodes.add(n));}
      }
    }
    if(node.type==='CallExpression'&&node.callee.type==='Identifier'&&node.callee.name==='String'&&!binding(node.callee)&&node.arguments.length===1){const value=node.arguments[0],b=functionBinding(value);if(b){b.pinned=true;for(const definition of [b.definition,...(b.functionDefinitions||[])])observe(definition);}else if(FN.has(value.type)||value.type==='ClassExpression')observe(value);}
    if(FN.has(node.type)){
      const parameterExpressions=[];for(const p of node.params)walk(p,n=>{if(n.type==='AssignmentPattern')parameterExpressions.push(n.right);if(n.type==='Property'&&n.computed)parameterExpressions.push(n.key);});
      if(!parameterExpressions.length)return;
      const vars=new Set(),parameters=new Set();const collectPattern=(p,set)=>{if(!p)return;if(p.type==='Identifier')set.add(p.name);else if(p.type==='AssignmentPattern')collectPattern(p.left,set);else if(p.type==='RestElement')collectPattern(p.argument,set);else if(p.type==='ArrayPattern')p.elements.forEach(x=>collectPattern(x,set));else if(p.type==='ObjectPattern')p.properties.forEach(x=>collectPattern(x.type==='RestElement'?x.argument:x.value,set));};
      node.params.forEach(p=>collectPattern(p,parameters));
      function bodyVars(n){if(!n?.type)return;if(n!==node.body&&FN.has(n.type))return;if(n.type==='VariableDeclaration'&&n.kind==='var')n.declarations.forEach(d=>collectPattern(d.id,vars));children(n,bodyVars);}bodyVars(node.body);
      if([...vars].some(name=>parameters.has(name)))fail('UNSUPPORTED_SCOPE','默认参数与函数内 var 重名，需人工核验');
      for(const expression of parameterExpressions)walk(expression,n=>{if(n.type==='Identifier'&&vars.has(n.name))fail('UNSUPPORTED_SCOPE','默认参数引用函数体 var，需人工核验');});
    }
  });
  return {nodes,declarations,resolve,binding,isProperty,rawNameNodes,observedFunctions,source,root,all};
}
function pureData(node){
  if(node.type==='Literal')return typeof node.value!=='object'||node.value===null;
  if(node.type==='TemplateLiteral')return node.expressions.length===0;
  if(node.type==='UnaryExpression')return ['-','+','!'].includes(node.operator)&&pureData(node.argument);
  if(node.type==='ArrayExpression')return node.elements.every(n=>n&&pureData(n));
  if(node.type==='ObjectExpression')return node.properties.every(p=>p.type==='Property'&&!p.computed&&p.kind==='init'&&!p.method&&pureData(p.value));
  return false;
}
function changelogSchema(node){
  const text=n=>n?.type==='Literal'&&typeof n.value==='string'?n.value:n?.type==='TemplateLiteral'&&!n.expressions.length?n.quasis.map(q=>q.value.cooked).join(''):null;
  function object(n,allowed,required){
    if(n?.type!=='ObjectExpression')return null;const values=new Map();
    for(const p of n.properties){const name=p.key?.type==='Identifier'?p.key.name:p.key?.value;if(p.type!=='Property'||p.computed||p.kind!=='init'||p.method||!allowed.includes(name)||values.has(name))return null;values.set(name,p.value);}
    return required.every(key=>values.has(key))?values:null;
  }
  if(node?.type!=='ArrayExpression'||node.elements.length<1||node.elements.length>2000)return false;
  return node.elements.every((entry,index)=>{
    const row=object(entry,['date','title','md','en','es','zh-Hans'],['date','title','md']);if(!row)return false;
    const date=text(row.get('date')),title=text(row.get('title')),md=text(row.get('md'));
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date||'')||!title||title.length>1000||md===null||md.length>200000||(!index&&!/v\d+(?:\.\d+)+/.test(title)))return false;
    for(const language of ['en','es','zh-Hans'])if(row.has(language)){const translated=object(row.get(language),['title','md'],['title','md']);if(!translated||!text(translated.get('title'))||text(translated.get('md'))===null)return false;}
    return true;
  });
}
const member=(node,name)=>node?.type==='MemberExpression'&&!node.computed&&node.property.name===name;
function lit(node,value){return node?.type==='Literal'&&(arguments.length<2||node.value===value);}
const number=node=>node?.type==='Literal'&&Number.isInteger(node.value)&&node.value>=0&&node.value<=4294967295;
function pureStringFold(ast,scopes){let count=0;
  function fold(node){children(node,(child,key,index)=>{const next=fold(child);if(index===null)node[key]=next;else node[key][index]=next;});
    if(node.type!=='CallExpression'||!member(node.callee,'join')||node.arguments.length!==1||!lit(node.arguments[0],'')||!node.callee.object)return node;
    const map=node.callee.object;
    if(map.type!=='CallExpression'||!member(map.callee,'map')||map.arguments.length!==1||map.callee.object.type!=='ArrayExpression')return node;
    const fn=map.arguments[0],array=map.callee.object.elements;
    if(fn.type!=='ArrowFunctionExpression'||fn.params.length!==1||fn.params[0].type!=='Identifier'||fn.body.type!=='CallExpression'||!member(fn.body.callee,'fromCharCode')||fn.body.callee.object.type!=='Identifier'||fn.body.callee.object.name!=='String'||scopes.binding(fn.body.callee.object)||fn.body.arguments.length!==1)return node;
    const expression=fn.body.arguments[0];
    if(expression.type!=='BinaryExpression'||expression.operator!=='-'||expression.left.type!=='Identifier'||expression.left.name!==fn.params[0].name||!number(expression.right)||array.length>1024||!array.every(number))return node;
    const codes=array.map(value=>value.value-expression.right.value);if(codes.some(v=>v<0||v>65535))return node;
    count++;return {type:'Literal',value:String.fromCharCode(...codes),start:node.start,end:node.end};
  }return {ast:fold(ast),count};
}
function canonical(node,scopes,markers,parent=null,key=null){
  if(Array.isArray(node))return node.map(n=>canonical(n,scopes,markers,parent,key));
  if(!node||typeof node!=='object')return node;
  if(markers.has(node))return {type:'ReviewedLiteral',role:markers.get(node)};
  if(node.type==='Identifier'){
    if(scopes.isProperty(node,parent,key))return {type:'PropertyName',name:node.name};
    const b=scopes.binding(node);return b?{type:'Binding',id:b.id,...(b.pinned?{observableName:b.name}:{}),...(scopes.rawNameNodes.has(node)?{sourceName:node.name}:{})}:{type:'Global',name:node.name};
  }
  if(node.type==='Literal'&&node.regex)return {type:'Literal',regex:node.regex};
  const out={};for(const [k,value]of Object.entries(node))if(!OMIT.has(k))out[k]=canonical(value,scopes,markers,node,k);if(scopes.observedFunctions.has(node))out.observedSource=scopes.source.slice(node.start,node.end);return out;
}
async function digest(text){const bytes=new TextEncoder().encode(text),value=await crypto.subtle.digest('SHA-256',bytes);return [...new Uint8Array(value)].map(x=>x.toString(16).padStart(2,'0')).join('');}
// Serialize directly instead of retaining a second object tree beside the AST.
function canonicalText(ast,scopes,markers){
  const chunks=[];let parts=[],length=0;const emit=value=>{parts.push(value);length+=value.length;if(length>65536){chunks.push(parts.join(''));parts=[];length=0;}};
  function write(node,parent=null,key=null){
    if(Array.isArray(node)){emit('[');node.forEach((value,i)=>{if(i)emit(',');if(value===undefined)emit('null');else write(value,parent,key);});emit(']');return;}
    if(!node||typeof node!=='object'){emit(JSON.stringify(node));return;}
    if(markers.has(node)){emit(JSON.stringify({type:'ReviewedLiteral',role:markers.get(node)}));return;}
    if(node.type==='Identifier'){
      if(scopes.isProperty(node,parent,key)){emit(JSON.stringify({type:'PropertyName',name:node.name}));return;}
      const b=scopes.binding(node);emit(JSON.stringify(b?{type:'Binding',id:b.id,...(b.pinned?{observableName:b.name}:{}),...(scopes.rawNameNodes.has(node)?{sourceName:node.name}:{})}:{type:'Global',name:node.name}));return;
    }
    if(node.type==='Literal'&&node.regex){emit(JSON.stringify({type:'Literal',regex:node.regex}));return;}
    emit('{');let comma=false;
    for(const [k,value]of Object.entries(node))if(!OMIT.has(k)&&value!==undefined){if(comma)emit(',');comma=true;emit(JSON.stringify(k)+':');write(value,node,k);}
    if(scopes.observedFunctions.has(node)){if(comma)emit(',');emit('"observedSource":'+JSON.stringify(scopes.source.slice(node.start,node.end)));}
    emit('}');
  }
  write(ast);if(parts.length)chunks.push(parts.join(''));return chunks.join('');
}

function namespaceAndChangelog(ast,scopes){
  const apps=[],logs=[];walk(ast,node=>{if(node.type==='AssignmentExpression'&&member(node.left,'App')&&node.left.object.type==='Identifier'&&node.right.type==='ObjectExpression')apps.push(node);if(node.type==='AssignmentExpression'&&member(node.left,'CHANGELOG'))logs.push(node);});
  if(apps.length!==1||logs.length!==1)fail('UNSUPPORTED_LAYOUT','模块入口或更新记录结构不明确');
  const namespace=scopes.binding(apps[0].left.object),log=logs[0];
  if(!namespace||log.left.object.type!=='Identifier'||scopes.binding(log.left.object)!==namespace||(!log.right.__reviewedChangelog&&(!pureData(log.right)||!changelogSchema(log.right))))fail('UNSUPPORTED_LAYOUT','更新记录不符合已审结构，不能忽略');
  let appScope=scopes.nodes.get(apps[0]);while(appScope&&appScope.kind!=='function')appScope=appScope.parent;
  if(!appScope||appScope.owner.body.type!=='BlockStatement')fail('UNSUPPORTED_LAYOUT','无法定位应用作用域');
  return {app:appScope.owner,namespace,changelog:log.right};
}
function directFunctions(app){const out=[];for(const statement of app.body.body){if(statement.type==='FunctionDeclaration')out.push({name:statement.id.name,node:statement});if(statement.type==='VariableDeclaration')for(const d of statement.declarations)if(d.id.type==='Identifier'&&FN.has(d.init?.type))out.push({name:d.id.name,node:d.init});}return out;}
function one(values,label){if(values.length!==1)fail('UNSUPPORTED_HELPER','无法唯一核验'+label);return values[0];}
function hashLoop(entry,kind,scopes){
  const fn=entry.node,b=fn.body?.body;if(fn.params.length!==1||fn.params[0].type!=='Identifier'||!b)return null;
  const at=kind==='support'?1:0;
  if(b.length!==(kind==='support'?4:3)||b[at]?.type!=='VariableDeclaration'||b[at].declarations.length!==1||b[at].declarations[0].id.type!=='Identifier'||!number(b[at].declarations[0].init)||b[at+1]?.type!==(kind==='support'?'ForOfStatement':'ForStatement')||b.at(-1).type!=='ReturnStatement')return null;
  const declaration=b[at].declarations[0],calls=[];walk(b[at+1],n=>{if(n.type==='CallExpression'&&member(n.callee,'imul')&&n.callee.object.type==='Identifier'&&n.callee.object.name==='Math'&&!scopes.binding(n.callee.object))calls.push(n);});
  if(calls.length!==1||calls[0].arguments.length!==2||!number(calls[0].arguments[1]))return null;
  let targets=null,radix=null;
  if(kind==='support'){
    if(b[0].type!=='IfStatement')return null;
    const ret=b.at(-1).argument;
    if(ret.type!=='CallExpression'||!member(ret.callee,'includes')||ret.callee.object.type!=='ArrayExpression'||ret.callee.object.elements.length!==2||!ret.callee.object.elements.every(n=>lit(n)&&typeof n.value==='string')||ret.arguments.length!==1||ret.arguments[0].type!=='CallExpression'||!member(ret.arguments[0].callee,'toString')||ret.arguments[0].arguments.length!==1||!number(ret.arguments[0].arguments[0]))return null;
    targets=ret.callee.object.elements;radix=ret.arguments[0].arguments[0];if(radix.value<2||radix.value>36)return null;
  }else if(b.at(-1).argument?.type!=='Identifier'||b.at(-1).argument.name!==declaration.id.name)return null;
  return {...entry,seed:declaration.init,prime:calls[0].arguments[1],targets,radix};
}
function hostPredicate(entry,domain,scopes){
  const b=entry.node.body?.body;if(entry.node.params.length||b?.length!==2||b[0].type!=='VariableDeclaration'||b[0].declarations.length!==1||b[1].type!=='ReturnStatement')return null;
  const d=b[0].declarations[0];if(d.id.type!=='Identifier'||!member(d.init,'hostname')||d.init.object.type!=='Identifier'||d.init.object.name!=='location'||scopes.binding(d.init.object))return null;
  const ret=b[1].argument;if(ret.type!=='ConditionalExpression'||ret.test.type!=='CallExpression'||!member(ret.test.callee,'test')||ret.test.callee.object.type!=='Literal'||!ret.test.callee.object.regex||ret.test.callee.object.regex.pattern!=='^(localhost|127\\.0\\.0\\.1|\\[::1\\])$|\\.localhost$'||ret.test.callee.object.regex.flags!=='')return null;
  const leaves=[];function flatten(n){if(n.type==='LogicalExpression'&&n.operator==='||'){flatten(n.left);flatten(n.right);}else leaves.push(n);}flatten(ret.alternate);
  if(leaves.length!==3||!leaves.every(n=>n.type==='BinaryExpression'&&n.operator==='==='&&n.left.type==='CallExpression'&&n.left.callee.type==='Identifier'&&scopes.binding(n.left.callee)?.definition===domain.node&&n.left.arguments.length===1&&number(n.right)))return null;
  const host=n=>n.type==='Identifier'&&n.name===d.id.name;
  const kinds=[];
  for(const leaf of leaves){
    const join=leaf.left.arguments[0];if(host(join)){kinds.push('host');continue;}
    const slice=join?.callee?.object,split=slice?.callee?.object;
    if(join.type!=='CallExpression'||!member(join.callee,'join')||join.arguments.length!==1||!lit(join.arguments[0],'.')||slice?.type!=='CallExpression'||!member(slice.callee,'slice')||slice.arguments.length!==1||slice.arguments[0].type!=='UnaryExpression'||slice.arguments[0].operator!=='-'||!lit(slice.arguments[0].argument,3)||split?.type!=='CallExpression'||!member(split.callee,'split')||!host(split.callee.object)||split.arguments.length!==1||!lit(split.arguments[0],'.'))return null;
    kinds.push('suffix');
  }
  if(kinds.filter(k=>k==='host').length!==2||kinds.filter(k=>k==='suffix').length!==1)return null;
  return {...entry,comparisons:leaves.map(n=>n.right),kinds,alternate:ret.alternate};
}
function reviewedMarkers(ast,scopes,layout){
  const entries=directFunctions(layout.app),markers=new WeakMap();
  markers.set(layout.changelog,'pure-display-changelog');
  const support=one(entries.map(e=>hashLoop(e,'support',scopes)).filter(Boolean),'支持链接显示哈希');
  const domain=one(entries.map(e=>hashLoop(e,'domain',scopes)).filter(Boolean),'官方域名哈希');
  const predicate=one(entries.map(e=>hostPredicate(e,domain,scopes)).filter(Boolean),'官方域名判断');
  const references=new Map([[support.node,[]],[domain.node,[]],[predicate.node,[]]]);
  walk(ast,(node,parent,key)=>{if(node.type==='Identifier'&&!scopes.declarations.has(node)&&!scopes.isProperty(node,parent,key)){const refs=references.get(scopes.binding(node)?.definition);if(refs)refs.push({node,parent,key});}});
  const supportRefs=references.get(support.node),domainRefs=references.get(domain.node),predicateRefs=references.get(predicate.node);
  if(supportRefs.length!==1||supportRefs[0].parent.type!=='CallExpression'||supportRefs[0].key!=='arguments'||!member(supportRefs[0].parent.callee,'filter')||supportRefs[0].parent.arguments.length!==1||domainRefs.length!==3||domainRefs.some(r=>r.parent.type!=='CallExpression'||r.key!=='callee')||predicateRefs.length!==1||predicateRefs[0].parent.type!=='CallExpression'||predicateRefs[0].key!=='callee')fail('UNSUPPORTED_HELPER','带构建盐值的函数出现未审用途');
  const versionReads=[],changelogReads=[];let nativeInspectors=0;
  walk(ast,node=>{if(node.type==='MemberExpression'){const name=node.computed?node.property.value:node.property.name;if(name==='VERSION')versionReads.push(node);if(name==='CHANGELOG')changelogReads.push(node);if(member(node,'toString')&&member(node.object,'prototype')&&node.object.object.type==='Identifier'&&node.object.object.name==='Function'&&!scopes.binding(node.object.object))nativeInspectors++;}});
  // This immutable baseline's VERSION is display/telemetry only. A new reader,
  // migration dependency, helper alias or reflection access requires review.
  if(versionReads.length!==3||changelogReads.length!==4||nativeInspectors!==1)fail('UNSUPPORTED_METADATA_USE','版本资料或原生反射的用途超出已审范围');
  // The complete AST, including all operations and call sites, is still signed.
  // Only reviewed build-salted literal positions are abstracted; no function body is removed.
  markers.set(support.seed,'support-ui-seed');markers.set(support.prime,'support-ui-prime');
  support.targets.forEach((node,i)=>markers.set(node,'support-ui-target-'+i));markers.set(support.radix,'support-ui-radix');
  markers.set(domain.seed,'official-host-seed');markers.set(domain.prime,'official-host-prime');
  predicate.comparisons.forEach((node,i)=>markers.set(node,'official-host-expected-'+i));
  const hash=value=>{let acc=domain.seed.value;for(let i=0;i<value.length;i++)acc=(Math.imul(acc,domain.prime.value)^value.charCodeAt(i))>>>0;return acc;};
  const passes=OFFICIAL_HOSTS.map(host=>predicate.comparisons.some((expected,i)=>hash(predicate.kinds[i]==='host'?host:host.split('.').slice(-3).join('.'))===expected.value));
  if(passes.some(value=>!value))fail('OFFICIAL_HOST_CHANGED','新脚本的官方域名判断未通过');
  // These three verified pure comparisons may be shuffled by the build system.
  // Their result has been exhaustively checked for every permitted page host.
  markers.set(predicate.alternate,'official-host-pure-comparisons-pass');
  const guards=[];
  for(const entry of entries){const first=entry.node.body?.body?.[0];if(first?.type!=='IfStatement'||first.consequent.type!=='ReturnStatement'||first.consequent.argument||first.test.type!=='LogicalExpression'||first.test.operator!=='||')continue;
    const left=first.test.left,right=first.test.right;
    if(left.type!=='BinaryExpression'||left.operator!=='==='||!lit(left.right,2)||left.left.type!=='MemberExpression'||!left.left.computed||left.left.object.type!=='Identifier'||scopes.binding(left.left.object)!==layout.namespace||right.type!=='CallExpression'||right.callee.type!=='Identifier'||scopes.binding(right.callee)?.definition!==predicate.node||right.arguments.length)continue;
    const call=left.left.property;if(call.type!=='CallExpression'||!member(call.callee,'for')||call.callee.object.type!=='Identifier'||call.callee.object.name!=='Symbol'||scopes.binding(call.callee.object)||call.arguments.length!==1||!lit(call.arguments[0])||typeof call.arguments[0].value!=='string'||!/^[a-z0-9]{6}$/.test(call.arguments[0].value))continue;
    guards.push({entry,key:call.arguments[0]});
  }
  const guard=one(guards,'官方域名保护入口');markers.set(guard.key,'official-host-build-marker');
  return {markers,metadata:{reviewedHelperCount:4,officialHosts:OFFICIAL_HOSTS.slice(),officialHostPass:passes,changelogDataOnly:true}};
}
const MODEL_ROOTS=['Clock','POKEDEX','EVOLUTIONS','ENCOUNTERS','UNOWN','SPECIALS','FORMS','CONFIG','DAYTIME','WEATHER','HABITATS','STORY','Game','Mega','Adventure','MegaChapters','STATUS','TYPE_CHART','TASTES','TYPES','MOVES','BASE_EXP','LEAGUE_TEAMS','LegendZones','Roaming','Events','Fete','Fete15','Raids','MegaRaid','Tower','Underground','KALOS','SaveWire','SCENES','MEGA_GEMS','RAID_SWAPS'];
// Reviewed presentation/network endpoints are called for effects or labels, not
// for the isolated model's rules. Their references remain signed in callers.
const PRESENTATION_MODULES=new Set(['App','CatchUp','Screens','UI','Cloud','Update','I18n','_t','BadgeShine','News','Frames','TabLock','Sfx','Music','Perf','VGrid','TrainerCard','Names','Guide','Title','Options','Install','Changelog','CHANGELOG','Gifts','Sleep','EventUI','WorldBossView','TravelFx','BattleFX','CaptureFX','MegaFx','ItemFX','BerryFX','LinkFx','MegaEvolveFx','TrimFx','RaidDraw','HealFX','ShinyGlint','GiftFx','GeodeFx','RankFx','WeatherFx','PensionBerryFX','BerryBites','CoinPusher3D','CasinoPushOn','ART_STILL','SPRITE_BOUNDS','FX_MOVES','EliteFrames']);
function modelProjection(ast,scopes){
  const parents=new WeakMap(),assignments=[],declarationNodes=new Map();walk(ast,(node,parent)=>{if(parent)parents.set(node,parent);if(node.type==='Identifier'&&scopes.declarations.has(node))declarationNodes.set(scopes.declarations.get(node),node);if(node.type==='AssignmentExpression')assignments.push(node);});
  const apps=assignments.filter(node=>member(node.left,'App')&&node.left.object.type==='Identifier'&&node.right.type==='ObjectExpression');
  const namespace=scopes.binding(one(apps,'游戏模块入口').left.object);if(!namespace)fail('UNSUPPORTED_LAYOUT','无法定位游戏模块命名空间');
  const property=node=>{if(node?.type!=='MemberExpression')return null;if(!node.computed)return node.property.name;if(node.property.type==='Literal')return String(node.property.value);const value=node.property.type==='Identifier'?scopes.binding(node.property)?.definition:node.property;if(value?.type==='CallExpression'&&member(value.callee,'for')&&value.callee.object.type==='Identifier'&&value.callee.object.name==='Symbol'&&!scopes.binding(value.callee.object))return '@symbol';return null;};
  const modules=new Map();
  for(const node of assignments)if(node.left.type==='MemberExpression'&&node.left.object.type==='Identifier'&&scopes.binding(node.left.object)===namespace){const key=property(node.left);if(key){if(!modules.has(key))modules.set(key,[]);modules.get(key).push(node);}}
  const unitFor=assignment=>{let owner=scopes.nodes.get(assignment);while(owner&&owner.kind!=='function')owner=owner.parent;const call=owner&&parents.get(owner.owner);return owner&&owner!==namespace.scope&&call?.type==='CallExpression'&&call.callee===owner.owner?call:assignment;};
  const units=new Map(),selectedNodes=new WeakSet();
  function addModule(key){if(units.has(key))return;if(!modules.has(key))fail('MISSING_MODEL_MODULE','缺少预测规则模块：'+key);const candidates=modules.get(key).map(unitFor).filter(unit=>{let s=scopes.nodes.get(unit);while(s&&s.kind!=='function')s=s.parent;return s===namespace.scope;});if(candidates.length!==1)fail('AMBIGUOUS_MODEL_MODULE','预测规则模块初始化不明确：'+key);const unit=candidates[0];units.set(key,unit);walk(unit,node=>selectedNodes.add(node));}
  MODEL_ROOTS.forEach(addModule);
  // Include gameplay modules referenced by a protected module. Do not promote
  // presentation-only imports into the model or absorb App's mixed UI IIFE.
  for(let changed=true;changed;){changed=false;for(const unit of [...units.values()])walk(unit,node=>{if(node.type==='MemberExpression'&&node.object.type==='Identifier'&&scopes.binding(node.object)===namespace){const key=property(node);if(key&&modules.has(key)&&!PRESENTATION_MODULES.has(key)&&!units.has(key)){addModule(key);changed=true;}}});}
  const projection=[...units].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([name,body])=>({type:'ProtectedModelModule',name,body}));
  const aliases=new Map([[namespace,new Set(['[]'])]]);
  function paths(node){if(node?.type==='ChainExpression')return paths(node.expression);if(node?.type==='Identifier')return aliases.get(scopes.binding(node))||new Set();if(node?.type==='MemberExpression'){const key=property(node)??'?';return new Set([...paths(node.object)].map(p=>JSON.stringify([...JSON.parse(p),key])));}return new Set();}
  const aliasSources=[];walk(ast,node=>{if(node.type==='VariableDeclarator'&&node.init)aliasSources.push([node.id,node.init]);if(node.type==='AssignmentExpression'&&node.operator==='='&&node.left.type==='Identifier')aliasSources.push([node.left,node.right]);});
  function alias(pattern,base){let changed=false;if(pattern.type==='Identifier'){const b=scopes.binding(pattern);if(b){let values=aliases.get(b);if(!values)aliases.set(b,values=new Set());for(const value of base)if(!values.has(value)){values.add(value);changed=true;}}}else if(pattern.type==='ObjectPattern'){for(const p of pattern.properties)if(p.type==='Property'&&!p.computed){const key=p.key.name??p.key.value;changed=alias(p.value,new Set([...base].map(value=>JSON.stringify([...JSON.parse(value),String(key)]))))||changed;}}else if(pattern.type==='AssignmentPattern')changed=alias(pattern.left,base);return changed;}
  for(let pass=0;pass<20;pass++){let changed=false;for(const [pattern,value]of aliasSources)changed=alias(pattern,paths(value))||changed;if(!changed)break;if(pass===19)fail('UNSUPPORTED_ALIAS','规则别名关系过于复杂');}
  const isRulesPath=encoded=>{const p=JSON.parse(encoded);return p.length>0&&(p[0]==='?'||units.has(p[0]))&&p[1]!=='state'&&!(p[0]==='Game'&&['S','session'].includes(p[1]));};
  const mutators=new Set(['push','pop','shift','unshift','splice','sort','reverse','fill','copyWithin','set','add','delete','clear']);
  const initializers=[];
  function initializationFor(node){let owner=scopes.nodes.get(node);while(owner&&owner.kind!=='function')owner=owner.parent;if(owner!==namespace.scope){const call=owner&&parents.get(owner.owner);if(call?.type!=='CallExpression'||call.callee!==owner.owner)return null;let enclosing=scopes.nodes.get(call);while(enclosing&&enclosing.kind!=='function')enclosing=enclosing.parent;if(enclosing!==namespace.scope)return null;node=call;}while(parents.has(node)){const p=parents.get(node);if(p.type==='SequenceExpression'||p===namespace.scope.owner.body)break;node=p;}return node;}
  walk(ast,node=>{if(selectedNodes.has(node))return;let targets=[];
    if(node.type==='AssignmentExpression'&&node.left.type==='MemberExpression')targets=[node.left];else if((node.type==='UpdateExpression'||node.type==='UnaryExpression'&&node.operator==='delete')&&node.argument.type==='MemberExpression')targets=[node.argument];
    else if(node.type==='CallExpression'&&node.callee.type==='MemberExpression'){const name=property(node.callee);if(node.callee.object.type==='Identifier'&&node.callee.object.name==='Object'&&!scopes.binding(node.callee.object)&&['assign','defineProperty','defineProperties','setPrototypeOf'].includes(name))targets=[node.arguments[0]];else if(mutators.has(name))targets=[node.callee.object];}
    if(targets.some(target=>[...paths(target)].some(isRulesPath))){const unit=initializationFor(node);if(!unit)fail('UNREVIEWED_RULE_WRITE','预测规则在模块外被修改，需重新核验（位置 '+node.start+'）');initializers.push({type:'ProtectedRuleInitialization',body:unit});walk(unit,n=>selectedNodes.add(n));}
  });
  projection.push(...initializers);
  // Capture every lexically external definition, including the namespace proxy,
  // root helpers/tables and their own dependencies. No name-based helper lookup.
  const local=new Set(),needed=[],seen=new Set();for(const unit of projection)walk(unit,node=>{if(node.type==='Identifier'&&scopes.declarations.has(node))local.add(scopes.declarations.get(node));});
  function dependencies(node){walk(node,(id,parent,key)=>{if(id.type!=='Identifier'||scopes.isProperty(id,parent,key))return;const b=scopes.binding(id);if(!b||local.has(b)||seen.has(b))return;seen.add(b);const binding=declarationNodes.get(b);if(!binding&&b.kind!=='implicit')fail('UNSUPPORTED_DEPENDENCY','无法定位规则的外部依赖');const value=b.definition;needed.push({type:'ProtectedExternalBinding',kind:b.kind,binding:binding||id,value:value||null});if(value){walk(value,n=>selectedNodes.add(n));walk(value,n=>{if(n.type==='Identifier'&&scopes.declarations.has(n))local.add(scopes.declarations.get(n));});dependencies(value);}});}
  projection.forEach(dependencies);
  const externalAliases=new Map([...seen].filter(b=>b!==namespace).map(b=>[b,new Set([b])]));
  const externalPaths=node=>{if(node?.type==='ChainExpression')return externalPaths(node.expression);if(node?.type==='Identifier')return externalAliases.get(scopes.binding(node))||new Set();if(node?.type==='MemberExpression')return externalPaths(node.object);return new Set();};
  for(let pass=0;pass<20;pass++){let changed=false;for(const [pattern,value]of aliasSources)if(pattern.type==='Identifier'){const b=scopes.binding(pattern);if(!b)continue;for(const dependency of externalPaths(value)){let out=externalAliases.get(b);if(!out)externalAliases.set(b,out=new Set());if(!out.has(dependency)){out.add(dependency);changed=true;}}}if(!changed)break;if(pass===19)fail('UNSUPPORTED_ALIAS','外部规则依赖的别名过于复杂');}
  walk(ast,node=>{if(selectedNodes.has(node))return;let targets=[],direct=false;
    if(node.type==='AssignmentExpression'){if(node.left.type==='Identifier'){const b=scopes.binding(node.left);direct=b===namespace||seen.has(b);}else if(node.left.type==='MemberExpression')targets=[node.left];}
    else if((node.type==='UpdateExpression'||node.type==='UnaryExpression'&&node.operator==='delete')&&node.argument.type==='MemberExpression')targets=[node.argument];
    else if(node.type==='CallExpression'&&node.callee.type==='MemberExpression'){const name=property(node.callee);if(node.callee.object.type==='Identifier'&&node.callee.object.name==='Object'&&!scopes.binding(node.callee.object)&&['assign','defineProperty','defineProperties','setPrototypeOf'].includes(name))targets=[node.arguments[0]];else if(mutators.has(name))targets=[node.callee.object];}
    if(direct||targets.some(target=>externalPaths(target).size)){const unit=initializationFor(node);if(!unit)fail('UNREVIEWED_DEPENDENCY_WRITE','规则的外部依赖被未审代码修改（位置 '+node.start+'）');const entry={type:'ProtectedDependencyInitialization',body:unit};projection.push(entry);walk(unit,n=>selectedNodes.add(n));dependencies(entry);}
  });
  projection.push(...needed);
  const protectedAst={type:'ProtectedModelProjection',modules:projection};
  let next=0;const ids=new Map();walk(protectedAst,(node,parent,key)=>{if(node.type==='Identifier'&&!scopes.isProperty(node,parent,key)){const b=scopes.binding(node);if(b){if(!ids.has(b))ids.set(b,'binding-'+next++);b.id=ids.get(b);}}});
  return {ast:protectedAst,selectedNodes,moduleNames:[...units.keys()].sort(),initializerCount:initializers.length,externalBindingCount:needed.length,bindingCount:ids.size};
}
const API_ROOTS={Game:['S','DEX','fixedRoll','nextWild','shinyRate','buff','buffMult','capFor','familyOf','tierIndex','tierOf','makeMon'],Adventure:['buildChapter','setChapter','catchProb','catchCtx','tryCapture'],STORY:['regionOf','chaptersOf','routeBand','levelAt','regionUnlocked','lowTide','CHAPTERS','REGIONS','MEW_CHANCE','TOWNS'],FORMS:['baseOf','vivillonHere','femaleHere'],DAYTIME:['phase','season','indexAt','indoorNode'],WEATHER:['current'],Roaming:['free']};
const ENCOUNTER_HOOK_SHAPES=['9d2afcab38c34ca5cdeeb02aa1da6205ca2d981a07b39de6bec67033ba78aa3a','a0ed026dffc36065749a8bed2c8519be99587c7adea055385ce94bc060bfcd0d','1f6334d448034eeed4c95390c3ba62a28825ce2a257fff516a3479a9eda847c7','328c0c9e728395575bc7384f2a80932b72ea325a95b3e17c61b85fbe5087eee4','dc643c6cab77ce914bb4c758fed061ead820bfa7d305642e641f2e596cf1d424','6d5d695b518ea6f224d268e675c3fc9a4d74556e0a383e9a255f7e7f3bea37a3','cd2dd55e6eb1221a0213f1a0cf5b750c55db7c6db646900dceccdb30b24a4939'];
function hookShape(n,parent=null,key=null,ids=new Map()){if(Array.isArray(n))return n.map(v=>hookShape(v,parent,key,ids));if(!n||typeof n!=='object')return n;if(n.type==='Identifier'){const property=parent&&((parent.type==='MemberExpression'&&key==='property'&&!parent.computed)||(['Property','MethodDefinition','PropertyDefinition'].includes(parent.type)&&key==='key'&&!parent.computed&&!parent.shorthand));if(property)return{type:'PropertyName',name:n.name};if(!ids.has(n.name))ids.set(n.name,ids.size);return{type:'Identifier',id:ids.get(n.name)};}const out={};for(const[k,v]of Object.entries(n))if(!['start','end','loc','raw'].includes(k))out[k]=hookShape(v,n,k,ids);return out;}
/** Reviewed verifier fragment. Copies structural wrappers, reuses identifier
 * nodes so the verifier's original lexical-binding table stays authoritative.
 * This is an AST projection only; it is never executed as game code.
 */
function wildEntryProjection(fn, { scopes, paths, walk, fail }) {
  const reject = message => fail('UNSUPPORTED_WILD_ENTRY', message);
  if (fn?.body?.type !== 'BlockStatement') reject('野遇入口不是已审函数体');
  const branchIsWild = statement => {
    const test = statement?.test;
    if (statement?.type !== 'IfStatement' || test?.type !== 'BinaryExpression' || !['===', '=='].includes(test.operator)) return false;
    const member = node => node?.type === 'MemberExpression' && !node.computed && node.property.name === 'type';
    const wild = node => node?.type === 'Literal' && node.value === 'wild';
    return member(test.left) && wild(test.right) || member(test.right) && wild(test.left);
  };
  const candidates = [];
  fn.body.body.forEach((statement, index) => {
    for (let branch = statement; branch?.type === 'IfStatement'; branch = branch.alternate) {
      if (branchIsWild(branch)) candidates.push({ index, branch });
    }
  });
  if (candidates.length !== 1) reject('无法唯一定位普通野遇分支');
  const { index, branch } = candidates[0];
  if (branch.consequent.type !== 'BlockStatement') reject('野遇分支结构变化');
  const isWildRoll = node => node.type === 'CallExpression' && node.arguments[0]?.type === 'Literal' && node.arguments[0].value === 'wild'
    && [...paths(node.callee)].some(encoded => { const path = JSON.parse(encoded); return path.length === 2 && path[0] === 'Game' && path[1] === 'fixedRoll'; });
  const rolls = [];
  walk(branch.consequent, node => { if (isWildRoll(node)) rolls.push(node); });
  if (rolls.length !== 1) reject('闪光野遇骰消费者结构变化');
  const roll = rolls[0], body = branch.consequent.body;
  let statementIndex = -1, declarationIndex = -1;
  body.forEach((statement, i) => {
    if (statement.type !== 'VariableDeclaration') return;
    statement.declarations.forEach((declaration, j) => {
      let found = false; walk(declaration.init, node => { if (node === roll) found = true; });
      if (found) { statementIndex = i; declarationIndex = j; }
    });
  });
  if (statementIndex < 0 || declarationIndex < 0) reject('闪光结果不在已审声明边界');
  // Keep the actual chance expression, comparison, fixed-roll index and all
  // preceding wildsp consumers. The next declarator constructs battle HP.
  const chance = body[statementIndex].declarations[declarationIndex];
  if (chance.id.type !== 'Identifier') reject('闪光结果绑定结构变化');
  const terminates = node => node?.type === 'ReturnStatement'
    || node?.type === 'BlockStatement' && terminates(node.body.at(-1))
    || node?.type === 'IfStatement' && node.alternate && terminates(node.consequent) && terminates(node.alternate);
  const guardOnly = statement => statement.type === 'IfStatement' && !statement.alternate && terminates(statement.consequent)
    ? { ...statement, consequent: { type: 'BlockStatement', body: [{ type: 'ReturnStatement', argument: null }] } } : statement;
  const outsideNormalChapter = statement => {
    if(statement?.type!=='IfStatement'||statement.alternate||!terminates(statement.consequent)||
        statement.test?.type!=='LogicalExpression'||statement.test.operator!=='&&')return false;
    const input=[...paths(statement.test.left)].map(encoded=>JSON.parse(encoded));
    // The isolated forecast context sets event/zone/league/tower=null; entry
    // rejects either active mode. Only their short-circuited prelude guards
    // are outside this ordinary numbered-wild forecast, not normal chapter
    // trainer nodes, species, capture rates, or any wild-counter expression.
    if(input.length!==1||input[0][0]!=='Game'||input[0][1]!=='S'||input[0][2]!=='adv')return false;
    return input[0].length===4&&['event','zone','league','tower'].includes(input[0][3])||
      input[0].length===5&&input[0][3]==='event'&&['raid','fete'].includes(input[0][4])&&statement.test.left.type==='ChainExpression'&&
      statement.test.left.expression?.type==='MemberExpression'&&statement.test.left.expression.optional===true;
  };
  const outsideNullWildMode = statement => {
    // Positive AND terms stop at zone?.field because the ordinary forecast
    // fixes adv.zone=null. Only inert input reads may precede that term;
    // later mode-specific calls, thresholds and output text are unreachable.
    if(statement?.type!=='IfStatement'||statement.alternate||!terminates(statement.consequent))return false;
    const terms=[];const flatten=node=>{if(node?.type==='LogicalExpression'&&node.operator==='&&'){flatten(node.left);flatten(node.right);}else terms.push(node);};flatten(statement.test);
    if(terms.length<2)return false;
    const exactZone=node=>{const found=[...paths(node)];return found.length===1&&found[0]===JSON.stringify(['Game','S','adv','zone']);};
    const pureInputRead=node=>{
      if(node?.type==='Literal')return !node.regex;
      if(node?.type==='Identifier'){const input=[...paths(node)].map(encoded=>JSON.parse(encoded));return input.length===1&&input[0][0]==='Game'&&input[0][1]==='S'&&input[0][2]==='adv';}
      if(node?.type==='ChainExpression')return pureInputRead(node.expression);
      if(node?.type==='MemberExpression'){
        const base=[...paths(node.object)].map(encoded=>JSON.parse(encoded));
        const nullMode=base.length===1&&base[0].length===4&&base[0][0]==='Game'&&base[0][1]==='S'&&base[0][2]==='adv'&&['event','zone','league','tower'].includes(base[0][3]);
        // A bare access through a null mode would throw before the guard.
        if(nullMode&&!node.optional)return false;
        return !node.computed&&pureInputRead(node.object);
      }
      if(node?.type==='UnaryExpression')return ['!','typeof','+','-','~'].includes(node.operator)&&pureInputRead(node.argument);
      if(node?.type==='BinaryExpression')return ['===','==','!==','!=','<','>','<=','>='].includes(node.operator)&&pureInputRead(node.left)&&pureInputRead(node.right);
      return false;
    };
    for(const term of terms){
      if(term?.type==='ChainExpression'){
        // Walk only the access spine; no computed keys or calls can run
        // before the optional property on the known-null zone.
        for(let part=term.expression;part?.type==='MemberExpression'&&!part.computed;part=part.object){
          if(part.optional&&exactZone(part.object)&&pureInputRead(part.object))return true;
        }
      }
      if(!pureInputRead(term))return false;
    }
    return false;
  };
  const wildStatements = body.slice(0, statementIndex).filter(statement=>!outsideNullWildMode(statement)).map(guardOnly);
  wildStatements.push({ ...body[statementIndex], declarations: body[statementIndex].declarations.slice(0, declarationIndex + 2) });
  const projectedWild = { ...branch, alternate: null, consequent: { ...branch.consequent, body: wildStatements } };
  let prefix = fn.body.body.slice(0, index).filter(statement=>!outsideNormalChapter(statement)).map(guardOnly);
  // Remove only unused side-effect-free prelude declarations (the battle-edge
  // display value and event output array). Never prune calls/RNG assignments.
  const references = new Set();
  for (const statement of [...prefix, projectedWild]) walk(statement, (node, parent, key) => {
    if (node.type === 'Identifier' && !scopes.declarations.has(node) && !scopes.isProperty(node, parent, key)) {
      const binding = scopes.binding(node); if (binding) references.add(binding);
    }
  });
  const safeUnused = declaration => {
    if (declaration.id.type !== 'Identifier' || references.has(scopes.binding(declaration.id))) return false;
    let effect = false;
    walk(declaration.init, node => { if (['CallExpression', 'NewExpression', 'AssignmentExpression', 'UpdateExpression', 'AwaitExpression', 'YieldExpression', 'TaggedTemplateExpression'].includes(node.type)) effect = true; });
    return !effect;
  };
  prefix = prefix.flatMap(statement => {
    if (statement.type !== 'VariableDeclaration') return [statement];
    const declarations = statement.declarations.filter(declaration => !safeUnused(declaration));
    return declarations.length ? [{ ...statement, declarations }] : [];
  });
  return { ...fn, body: { ...fn.body, body: [...prefix, projectedWild] } };
}

/** Keep the final identity/shiny constructor, excluding battle HP and notices. */
function wildMonsterProjection(fn, { scopes, paths, walk, fail }) {
  const reject = message => fail('UNSUPPORTED_WILD_MONSTER', message);
  const statements = fn?.body?.body;
  if (statements?.length !== 2 || statements[0].type !== 'VariableDeclaration' || statements[0].declarations.length !== 1
      || statements[1].type !== 'ReturnStatement' || statements[1].argument?.type !== 'SequenceExpression') reject('野遇个体构造结构变化');
  const declaration = statements[0].declarations[0], call = declaration.init;
  const api = (node, wanted) => [...paths(node)].some(encoded => JSON.stringify(JSON.parse(encoded)) === JSON.stringify(wanted));
  if (declaration.id.type !== 'Identifier' || call?.type !== 'CallExpression' || !api(call.callee, ['Game','makeMon'])) reject('野遇个体构造入口变化');
  const monster = scopes.binding(declaration.id);
  const pureRead = node => {
    let effect = false;
    walk(node, n => {
      if (n.type === 'CallExpression') {
        const input = [...paths(n)].some(encoded => { const path = JSON.parse(encoded); return path[0] === 'Game' && path[1] === 'S' || path[0] === 'Adventure' && path[1] === 'state'; });
        if (!input) effect = true;
      } else if (['NewExpression','AssignmentExpression','UpdateExpression','AwaitExpression','YieldExpression','TaggedTemplateExpression'].includes(n.type)) effect = true;
    });
    return !effect;
  };
  const metadataWrite = node => {
    if (node?.type !== 'AssignmentExpression' || node.operator !== '=' || node.left.type !== 'MemberExpression') return false;
    const target = node.left;
    if (!target.computed && ['foe','hp','veiled'].includes(target.property.name) && target.object.type === 'Identifier' && scopes.binding(target.object) === monster) return true;
    return [...paths(target)].some(encoded => { const path = JSON.parse(encoded); return path[0] === 'Game' && path[1] === 'S' && ['seen','seenShiny'].includes(path[2]); });
  };
  const isMonster = node => node?.type === 'Identifier' && scopes.binding(node) === monster;
  function strip(node) {
    if (metadataWrite(node) || node?.type === 'CallExpression' && api(node.callee, ['Events','markMet']) && node.arguments.every(pureRead)) return null;
    if (node?.type === 'SequenceExpression') {
      const expressions = node.expressions.map(strip).filter(Boolean);
      return expressions.length > 1 ? {...node,expressions} : expressions[0] || null;
    }
    if (node?.type === 'LogicalExpression') {
      const right = strip(node.right);
      return right ? {...node,right} : pureRead(node.left) ? null : node.left;
    }
    if (node?.type === 'ConditionalExpression') {
      const consequent = strip(node.consequent), alternate = strip(node.alternate);
      if (!consequent || !alternate) reject('野遇个体条件返回结构变化');
      if (isMonster(consequent) && isMonster(alternate) && pureRead(node.test)) return consequent;
      return {...node,consequent,alternate};
    }
    return node;
  }
  const returnsMonster = node => isMonster(node)
    || node?.type === 'SequenceExpression' && returnsMonster(node.expressions.at(-1))
    || node?.type === 'ConditionalExpression' && returnsMonster(node.consequent) && returnsMonster(node.alternate);
  const argument = strip(statements[1].argument);
  if (!returnsMonster(argument)) reject('野遇个体返回身份变化');
  return {...fn,body:{...fn.body,body:[statements[0],{...statements[1],argument}]}};
}

/** Recognize the reviewed split read-registry / write-proxy layout by bindings. */
function reviewedNamespaceLayout(namespace,scopes){
  const proxy=namespace.definition,key=p=>p?.key?.name??p?.key?.value;
  const property=(object,name)=>object?.type==='ObjectExpression'?object.properties.find(p=>p.type==='Property'&&!p.computed&&key(p)===name):null;
  const getter=property(proxy?.arguments?.[1],'get')?.value,first=getter?.body?.body?.[0];
  // The legacy namespace has inline descriptor access. The split layout has
  // an own-key predicate followed by a read from its separate plain registry.
  if(first?.type!=='IfStatement'||first.test?.type!=='CallExpression'||first.test.callee.type!=='Identifier'||first.consequent?.type!=='ReturnStatement'||first.consequent.argument?.type!=='MemberExpression'||!first.consequent.argument.computed)return null;
  const reject=(stage='registry')=>fail('UNSUPPORTED_NAMESPACE_LAYOUT','模块读写命名空间不符合已审结构：'+stage);
  const backing=scopes.binding(first.consequent.argument.object),slots=backing?.definition;
  if(slots?.type!=='ObjectExpression'||!slots.properties.length)reject();
  const slotNames=[];
  for(const p of slots.properties){const name=key(p);if(p.type!=='Property'||p.computed||p.method||p.kind!=='init'||typeof name!=='string'||name==='__proto__'||slotNames.includes(name)||p.value?.type!=='UnaryExpression'||p.value.operator!=='void'||!lit(p.value.argument,0))reject();slotNames.push(name);}
  if(!['Game','Adventure','App','CONFIG','STORY'].every(name=>slotNames.includes(name)))reject();
  const reference=parse(`(function(){var registry,own=function(a){return Object.prototype.hasOwnProperty.call(registry,a)},setters,setter=function(a,i){if(Object.isFrozen(registry))return void console.warn("Poke'Catch: "+a+" is locked");registry[a]=i,setters[a](i)},seal=function(){Object.isFrozen(registry)||(${JSON.stringify(slotNames)}.forEach(function(a){lock(registry[a])}),Object.freeze(registry))},lock,timers,host,cache;return new Proxy(Object.create(null),{get:function(a,i){if(own(i))return registry[i];if(i==="__seal")return seal;if(Object.prototype.hasOwnProperty.call(timers,i))return timers[i];var r=host[i];return typeof r!="function"?r:(cache.has(r)||cache.set(r,r.bind(host)),cache.get(r))},set:function(a,i,r){return own(i)?setter(i,r):host[i]=r,!0},has:function(a,i){return own(i)||i in host},deleteProperty:function(a,i){return own(i)?setter(i,void 0):delete host[i],!0}})})()`,{ecmaVersion:'latest',sourceType:'script'});
  const referenceScopes=scopesFor(reference,'',{validate:false}),wrapper=reference.body[0].expression.callee,definitions=new Map(wrapper.body.body[0].declarations.map(d=>[d.id.name,d])),bindings=new Map(),reverse=new Map(),warningLiterals=new WeakSet(),equivalentTypeComparisons=new WeakSet();
  walk(definitions.get('setter').init,n=>{if(n.type==='CallExpression'&&member(n.callee,'warn')&&n.callee.object.type==='Identifier'&&n.callee.object.name==='console'&&!referenceScopes.binding(n.callee.object))for(const argument of n.arguments)walk(argument,value=>{if(lit(value)&&typeof value.value==='string')warningLiterals.add(value);});});
  function match(expected,actual,parent=null,at=null){
    if(expected===null||typeof expected!=='object')return expected===actual;
    if(Array.isArray(expected))return Array.isArray(actual)&&expected.length===actual.length&&expected.every((n,i)=>match(n,actual[i],parent,at));
    if(!actual||typeof actual!=='object'||Array.isArray(actual)||expected.type!==actual.type)return false;
    if(warningLiterals.has(expected))return actual.type==='Literal'&&typeof actual.value==='string';
    // typeof always returns a string, so these two inequality operators have
    // identical meaning here. Keep the exact operand/callee structure.
    if(expected.type==='BinaryExpression'&&expected.operator==='!='&&expected.left?.type==='UnaryExpression'&&expected.left.operator==='typeof'&&lit(expected.right,'function')&&['!=','!=='].includes(actual.operator)){equivalentTypeComparisons.add(actual);actual={...actual,operator:'!='};}
    if(expected.type==='Identifier'){
      if(referenceScopes.isProperty(expected,parent,at))return expected.name===actual.name;
      const from=referenceScopes.binding(expected),to=scopes.binding(actual);
      if(!from)return !to&&expected.name===actual.name;if(!to)return false;
      if(bindings.has(from))return bindings.get(from)===to;if(reverse.has(to))return false;
      bindings.set(from,to);reverse.set(to,from);return true;
    }
    const keys=Object.keys(expected).filter(k=>!OMIT.has(k));
    if(keys.length!==Object.keys(actual).filter(k=>!OMIT.has(k)).length)return false;
    return keys.every(k=>match(expected[k],actual[k],expected,k));
  }
  const role=name=>bindings.get(referenceScopes.binding(definitions.get(name).id));
  if(!match(wrapper.body.body[1].argument,proxy)||role('registry')!==backing)reject('proxy');
  if(!match(definitions.get('own').init,role('own')?.definition))reject('own-key');
  if(!match(definitions.get('setter').init,role('setter')?.definition))reject('setter');
  if(!match(definitions.get('seal').init,role('seal')?.definition))reject('seal');
  const functionScope=b=>{let s=b?.scope;while(s&&s.kind!=='function'&&s.kind!=='program')s=s.parent;return s;};
  if([backing,role('own'),role('setter'),role('seal'),role('setters')].some(b=>!b||functionScope(b)!==functionScope(namespace)))reject('scope');
  const setters=role('setters'),map=setters.definition,storage=new Set();
  if(map?.type!=='ObjectExpression'||map.properties.length!==slotNames.length)reject('setter-map');
  const mapNames=new Set();
  for(const p of map.properties){const name=key(p),fn=p.value,parameter=fn?.params?.[0],statement=fn?.body?.body?.[0],write=statement?.expression;
    if(p.type!=='Property'||p.computed||p.kind!=='init'||!slotNames.includes(name)||mapNames.has(name)||fn?.type!=='FunctionExpression'||fn.async||fn.generator||fn.params.length!==1||parameter.type!=='Identifier'||fn.body.body.length!==1||statement.type!=='ExpressionStatement'||write?.type!=='AssignmentExpression'||write.operator!=='='||write.left.type!=='Identifier'||write.right.type!=='Identifier'||scopes.binding(write.right)!==scopes.binding(parameter))reject('setter-map-row');
    const target=scopes.binding(write.left);if(!target||target.kind!=='var'||target.definition||functionScope(target)!==functionScope(namespace)||storage.has(target))reject('setter-storage');storage.add(target);mapNames.add(name);
  }
  const actualWarningLiterals=new WeakSet();
  walk(role('setter').definition,n=>{if(n.type==='CallExpression'&&member(n.callee,'warn')&&n.callee.object.type==='Identifier'&&n.callee.object.name==='console'&&!scopes.binding(n.callee.object))for(const argument of n.arguments)walk(argument,value=>{if(lit(value)&&typeof value.value==='string')actualWarningLiterals.add(value);});});
  return{backing,setters,setter:role('setter'),seal:role('seal'),slotNames,actualWarningLiterals,equivalentTypeComparisons};
}

async function apiProjection(ast,scopes){
  const parents=new WeakMap(),declarations=new Map(),assignments=[],aliasSources=[];walk(ast,(node,parent)=>{if(parent)parents.set(node,parent);if(node.type==='Identifier'&&scopes.declarations.has(node))declarations.set(scopes.declarations.get(node),node);if(node.type==='AssignmentExpression')assignments.push(node);if(node.type==='VariableDeclarator'&&node.init)aliasSources.push([node.id,node.init]);if(node.type==='AssignmentExpression'&&node.operator==='='&&node.left.type==='Identifier')aliasSources.push([node.left,node.right]);});
  const app=one(assignments.filter(n=>member(n.left,'App')&&n.left.object.type==='Identifier'&&n.right.type==='ObjectExpression'),'游戏模块入口'),namespace=scopes.binding(app.left.object);if(!namespace)fail('UNSUPPORTED_LAYOUT','游戏模块入口无法绑定');
  const prop=n=>{if(n?.type!=='MemberExpression')return null;if(!n.computed)return n.property.name;if(n.property.type==='Literal')return String(n.property.value);const v=n.property.type==='Identifier'?scopes.binding(n.property)?.definition:n.property;if(v?.type==='CallExpression'&&member(v.callee,'for')&&v.callee.object.name==='Symbol'&&!scopes.binding(v.callee.object))return '@symbol';return '?';};
  const key=p=>p?.key?.name??String(p?.key?.value);
  const owner=node=>{let s=scopes.nodes.get(node);while(s&&s.kind!=='function')s=s.parent;return s;};
  const unitFor=n=>{const s=owner(n),p=s&&parents.get(s.owner);return s!==namespace.scope&&p?.type==='CallExpression'&&p.callee===s.owner?p:n;};
  const modules=new Map();for(const n of assignments)if(n.left.type==='MemberExpression'&&n.left.object.type==='Identifier'&&scopes.binding(n.left.object)===namespace&&prop(n.left)!=='?'){const unit=unitFor(n);if(owner(unit)!==namespace.scope)continue;const name=prop(n.left);if(modules.has(name))continue;let value=n.right,fn=null;if(value.type==='CallExpression'&&FN.has(value.callee.type)){fn=value.callee;const returns=fn.body.body.filter(s=>s.type==='ReturnStatement');value=returns.at(-1)?.argument||value;}else if(unit!==n)fn=owner(n).owner;modules.set(name,{name,assignment:n,value,fn});}
  const namespaceLayout=reviewedNamespaceLayout(namespace,scopes),aliases=new Map([[namespace,new Set(['[]'])]]);
  if(namespaceLayout)aliases.set(namespaceLayout.backing,new Set(['[]']));
  const getterNodes=new WeakSet();
  function paths(n,depth=0){if(depth>16)return new Set();if(n?.type==='ChainExpression')return paths(n.expression,depth+1);if(n?.type==='Identifier')return aliases.get(scopes.binding(n))||new Set();if(n?.type==='MemberExpression')return new Set([...paths(n.object,depth+1)].map(p=>JSON.stringify([...JSON.parse(p),prop(n)])));if(n?.type==='LogicalExpression'&&n.right.type==='ObjectExpression'&&!n.right.properties.length)return paths(n.left,depth+1);if(n?.type==='CallExpression'&&n.arguments.length===0&&n.callee.type==='Identifier'){const fn=scopes.binding(n.callee)?.definition;if(FN.has(fn?.type)&&fn.params.length===0){const value=fn.body.type==='BlockStatement'&&fn.body.body.length===1&&fn.body.body[0].type==='ReturnStatement'?fn.body.body[0].argument:fn.body;const result=paths(value,depth+1);if(result.size)walk(fn.body,node=>getterNodes.add(node));return result;}}return new Set();}
  function bindAlias(pattern,base){let changed=false;if(pattern.type==='Identifier'){const b=scopes.binding(pattern);if(b){let out=aliases.get(b);if(!out)aliases.set(b,out=new Set());for(const p of base)if(!out.has(p)){out.add(p);changed=true;}}}else if(pattern.type==='ObjectPattern'){for(const p of pattern.properties)if(p.type==='Property'&&!p.computed)changed=bindAlias(p.value,new Set([...base].map(x=>JSON.stringify([...JSON.parse(x),key(p)]))))||changed;}else if(pattern.type==='AssignmentPattern')changed=bindAlias(pattern.left,base);return changed;}
  for(let pass=0;pass<20;pass++){let changed=false;for(const [pattern,value]of aliasSources)changed=bindAlias(pattern,paths(value))||changed;if(!changed)break;if(pass===19)fail('UNSUPPORTED_ALIAS','规则别名关系过于复杂');}
  const wholeData=new Set(['POKEDEX','EVOLUTIONS','ENCOUNTERS','HABITATS','TYPES','TYPE_CHART','MOVES','BASE_EXP','SPECIALS','UNOWN','KALOS','MEGA_GEMS','LEAGUE_TEAMS','RAID_SWAPS','STATUS','TASTES']);
  const inputPaths=p=>p[0]==='Game'&&['S','session'].includes(p[1])||p[1]==='state';
  const entries=[],selectedNodes=new WeakSet(),local=new Set(),needed=new Set(),stateCells=new Set(),selectedApis=new Map(),selectedData=new Set(),selectedModules=new Set(),pending=[],seenNodes=new WeakSet();
  const propertyAt=(object,name)=>{while(object?.type==='SequenceExpression')object=object.expressions.at(-1);if(object?.type!=='ObjectExpression')return null;const found=object.properties.filter(p=>p.type==='Property'&&!p.computed&&key(p)===String(name));if(found.length===2&&found.some(p=>p.kind==='get')&&found.some(p=>p.kind==='set'))return found.find(p=>p.kind==='get');if(found.length>1)fail('UNSUPPORTED_API','规则导出键重复');return found[0]||null;};
  const moduleProperty=(name,field)=>propertyAt(modules.get(name)?.value,field);
  const snapshotRoots=new Set(),stateGetter=moduleProperty('Game','S');if(stateGetter?.kind==='get')walk(stateGetter.value,n=>{if(n.type==='ReturnStatement'&&n.argument?.type==='Identifier'){const b=scopes.binding(n.argument);if(b){stateCells.add(b);snapshotRoots.add(b);}}});
  const setter=moduleProperty('Game','setClock');if(setter)walk(setter.value,n=>{if(n.type==='AssignmentExpression'&&n.left.type==='Identifier'){const b=scopes.binding(n.left);if(b)stateCells.add(b);}});
  const functionProjections=new Map(),speciesProjection=createSpeciesProjection({ast,scopes,paths,prop,moduleProperty}),fieldProjection=createFieldProjection({ast,scopes,paths,prop,moduleProperty}),lootContext=trustedLootContext();
  function leaguePaymentMetadataProjection(node){
    // lpay is a league trainer's repeat-payment tag, not encounter content.
    // Omit only the reviewed pure tag constructor and its forwarding field;
    // keep all other trainer data and any unfamiliar/side-effecting value.
    const literal=(n,value)=>n?.type==='Literal'&&n.value===value;
    const enabled=n=>literal(n,true)||n?.type==='UnaryExpression'&&n.operator==='!'&&literal(n.argument,0);
    return cloneRewrite(node,n=>{
      if(n.type!=='ObjectExpression')return n;
      const payment=propertyAt(n,'lpay');
      if(!payment||payment.kind!=='init'||payment.method)return n;
      const value=payment.value;
      const route=literal(propertyAt(n,'type')?.value,'trainer')&&enabled(propertyAt(n,'league')?.value)&&
        ['areas','classes','lv','size','sprite'].every(field=>propertyAt(n,field))&&
        value?.type==='TemplateLiteral'&&value.expressions.length===2&&value.quasis.length===3&&
        value.quasis.every((q,i)=>q.value.cooked===(i===1?':':''))&&
        value.expressions.every(expression=>expression.type==='Identifier'&&scopes.binding(expression)?.kind==='parameter');
      const league=propertyAt(n,'league')?.value;
      const battle=literal(propertyAt(n,'kind')?.value,'trainer')&&
        ['enemies','trainer','sprite','edge','power'].every(field=>propertyAt(n,field))&&
        value?.type==='MemberExpression'&&!value.computed&&value.property.name==='lpay'&&value.object.type==='Identifier'&&
        league?.type==='MemberExpression'&&!league.computed&&league.property.name==='league'&&league.object.type==='Identifier'&&
        !!scopes.binding(value.object)&&scopes.binding(value.object)===scopes.binding(league.object);
      return route||battle?{...n,properties:n.properties.filter(p=>p!==payment)}:n;
    });
  }
  function addUnit(type,label,node){const original=node;if(!original||seenNodes.has(original))return;node=fieldProjection.project(leaguePaymentMetadataProjection(speciesProjection.project(functionProjections.get(original)||original)));seenNodes.add(original);if(!node||seenNodes.has(node))return;seenNodes.add(node);entries.push({type,label,body:node});walk(node,n=>{selectedNodes.add(n);if(n.type==='Identifier'&&scopes.declarations.has(n))local.add(scopes.declarations.get(n));});pending.push(node);}
  function addData(name){if(selectedData.has(name))return;const m=modules.get(name);if(!m)fail('MISSING_MODEL_MODULE','缺少规则表：'+name);selectedData.add(name);selectedModules.add(name);addUnit('ProtectedRuleData',name,name==='POKEDEX'?speciesProjection.projectData(m.assignment.right):m.assignment.right);}
  function regionRuleProjection(node){
    if(node?.type!=='Property'||node.value?.type!=='ArrayExpression')return node;
    // Only direct REGION record palette literals are presentation data. Keep
    // every gameplay field and any dynamic/unrecognised palette expression.
    // Clone the projection wrappers; original AST nodes remain intact for
    // scope binding and dependency/write analysis.
    const elements=node.value.elements.map(record=>record?.type==='ObjectExpression'?{...record,properties:record.properties.filter(p=>!(p.type==='Property'&&!p.computed&&!p.method&&p.kind==='init'&&['color','home'].includes(key(p))&&p.value?.type==='Literal'&&typeof p.value.value==='string'&&/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(p.value.value)))}:record);
    return{...node,value:{...node.value,elements}};
  }
  function apiCall(node,name,field){return node?.type==='CallExpression'&&[...paths(node.callee)].some(path=>{const p=JSON.parse(path);return p[0]===name&&p[1]===field;});}
  function containsCall(node,name,field){let found=false;walk(node,n=>{if(apiCall(n,name,field))found=true;});return found;}
  function apiFunction(name,field){const value=moduleProperty(name,field)?.value;return value?.type==='Identifier'?scopes.binding(value)?.definition:value;}
  function cloneRewrite(node,rewrite){
    if(!node?.type)return node;const changed=rewrite(node);if(changed!==node)return changed;
    let out=node;for(const[k,v]of Object.entries(node)){
      if(Array.isArray(v)){const next=v.map(n=>n?.type?cloneRewrite(n,rewrite):n);if(next.some((n,i)=>n!==v[i]))out={...out,[k]:next};}
      else if(v?.type){const next=cloneRewrite(v,rewrite);if(next!==v)out={...out,[k]:next};}
    }return out;
  }
  function ordinaryZoneZeroProjection(fn){
    if(!FN.has(fn?.type)||fn.body?.type!=='BlockStatement'||scopes.observedFunctions.has(fn)||fn.params.length!==1||fn.params[0].type!=='Identifier')return fn;
    // This is the reviewed ordinary-context boundary of the legend-pity
    // helper, not a general evaluator or a module-name exclusion.
    const statements=fn.body.body,zoneStatement=statements[0],guard=statements[1];
    if(zoneStatement?.type!=='VariableDeclaration'||zoneStatement.kind!=='const'||zoneStatement.declarations.length!==3)return fn;
    const [config,zone,dex]=zoneStatement.declarations;
    if([config,zone,dex].some(d=>d.id.type!=='Identifier'||!d.init))return fn;
    const exactPath=(node,wanted)=>{const found=[...paths(node)];return found.length===1&&found[0]===JSON.stringify(wanted);};
    const same=(node,id)=>node?.type==='Identifier'&&scopes.binding(node)===scopes.binding(id);
    const field=moduleProperty('CONFIG','LEGEND_PITY');
    if(!exactPath(config.init,['CONFIG','LEGEND_PITY'])||field?.kind!=='init'||field.method||!pureData(field.value))return fn;
    if(zone.init.type!=='MemberExpression'||zone.init.computed||zone.init.property.name!=='zone'||!exactPath(zone.init.object,['Game','S','adv']))return fn;
    const getter=zone.init.object;
    if(getter.type==='CallExpression'&&(getter.arguments.length||getter.callee.type!=='Identifier'))return fn;
    // Only the normal JSON snapshot's monster id is read before the guard.
    const id=dex.init.property;
    if(dex.init.type!=='MemberExpression'||!dex.init.computed||!exactPath(dex.init.object,['Game','DEX'])||
        id?.type!=='MemberExpression'||id.computed||id.property.name!=='id'||!same(id.object,fn.params[0]))return fn;
    const consequent=guard?.consequent;
    const zero=consequent?.type==='BlockStatement'&&consequent.body.length===1?consequent.body[0]:consequent;
    if(guard?.type!=='IfStatement'||guard.alternate||zero?.type!=='ReturnStatement'||zero.argument?.type!=='Literal'||zero.argument.value!==0)return fn;
    const terms=[];const flatten=n=>{if(n?.type==='LogicalExpression'&&n.operator==='||'){flatten(n.left);flatten(n.right);}else terms.push(n);};flatten(guard.test);
    const negates=(node,id)=>node?.type==='UnaryExpression'&&node.operator==='!'&&same(node.argument,id);
    if(!negates(terms[0],config.id)||!negates(terms[1],zone.id))return fn;
    // In the forecast's zone=null context the first guard returns zero.
    // Keep the pure snapshot read; omit unused pure reads and the unreachable
    // challenge calculation, never ordinary capture arithmetic.
    return{...fn,body:{...fn.body,body:[{...zoneStatement,declarations:[zone]},zero]}};
  }
  function captureRuleProjection(fn){
    if(!FN.has(fn?.type)||fn.body?.type!=='BlockStatement'||scopes.observedFunctions.has(fn))return fn;
    const body=fn.body.body;let resultBinding=null,successBinding=null,resultStatement=-1,hasDice=false;
    body.forEach((statement,index)=>walk(statement,n=>{
      if(n.type==='Literal'&&n.value==='wildcatch')hasDice=true;
      if(n.type==='VariableDeclarator'&&n.id.type==='Identifier'&&n.init?.type==='ObjectExpression'&&['success','prob','shakes'].every(k=>propertyAt(n.init,k))){resultBinding=scopes.binding(n.id);resultStatement=index;const success=propertyAt(n.init,'success').value;if(success.type==='Identifier')successBinding=scopes.binding(success);}
    }));
    if(!hasDice||!resultBinding)return fn;
    const projected=body.map((statement,index)=>{
      if(statement.type!=='IfStatement'||statement.alternate||statement.consequent?.type!=='BlockStatement'||!containsCall(statement.consequent,'Game','receive'))return statement;
      const statements=statement.consequent.body;
      // A duplicate is already a certain capture; registering its candy/XP is
      // an output effect, not part of the decision or capture dice.
      if(statements.length===2&&statements[0].type==='VariableDeclaration'&&statements[0].declarations.length===1&&apiCall(statements[0].declarations[0].init,'Game','receive')&&statements[1].type==='ReturnStatement'){
        const argument=statements[1].argument,last=argument?.type==='SequenceExpression'?argument.expressions.at(-1):argument;
        const success=last?.type==='ObjectExpression'&&propertyAt(last,'success')?.value;
        const definitelyCaught=success?.type==='Literal'&&success.value===true||success?.type==='UnaryExpression'&&success.operator==='!'&&success.argument.type==='Literal'&&success.argument.value===0;
        if(last?.type==='ObjectExpression'&&definitelyCaught&&propertyAt(last,'prob')?.value?.value===1){
          const result={...last,properties:last.properties.filter(p=>key(p)!=='candy')};
          const oldBinding=scopes.binding(statements[0].declarations[0].id);let usesOutput=false;walk(result,n=>{if(n.type==='Identifier'&&scopes.binding(n)===oldBinding)usesOutput=true;});
          if(!usesOutput)return{...statement,consequent:{...statement.consequent,body:[{...statements[1],argument:result}]}};
        }
        return statement;
      }
      // Only the success branch after constructing the dice result is an
      // output boundary; earlier branches may still alter the probability.
      if(index<=resultStatement||statement.test.type!=='Identifier'||scopes.binding(statement.test)!==successBinding)return statement;
      // Preserve any future code that can rewrite the capture result itself.
      let changesOutcome=false;walk(statement.consequent,(n,parent)=>{
        if(n.type==='Identifier'&&scopes.binding(n)===resultBinding){
          if(parent?.type!=='MemberExpression'||parent.object!==n||!['isNew','candy','inTeam','where','ch'].includes(prop(parent)))changesOutcome=true;
        }
        if(n.type==='ReturnStatement'||n.type==='ThrowStatement')changesOutcome=true;
      });
      return changesOutcome?statement:{...statement,consequent:{type:'PostCaptureRegistrationEffects'}};
    });
    const context=apiFunction('Adventure','catchCtx');let kernelStart=-1;
    body.forEach((statement,index)=>{if(statement.type==='VariableDeclaration')walk(statement,n=>{if(n.type==='CallExpression'&&n.callee.type==='Identifier'&&scopes.binding(n.callee)?.definition===context)kernelStart=index;});});
    if(kernelStart<0||kernelStart>resultStatement)fail('UNSUPPORTED_CAPTURE_KERNEL','无法定位捕捉概率与固定骰边界');
    // Whether a captured duplicate is kept is not used by the planner. Protect
    // the probability, dice and result, independently of inventory admission.
    return{...fn,body:{...fn.body,body:projected.slice(kernelStart)}};
  }
  function chapterEntryProjection(fn){
    const ensure=apiFunction('Adventure','ensure');
    if(!FN.has(fn?.type)||!ensure||scopes.observedFunctions.has(fn))return fn;
    const outputCall=n=>apiCall(n,'Game','healTeam')||apiCall(n,'Game','save');
    return cloneRewrite(fn,n=>{
      if(n.type==='CallExpression'&&n.callee.type==='Identifier'&&scopes.binding(n.callee)?.definition===ensure&&n.arguments.length===0)return{type:'InputAdventureState'};
      if(n.type==='SequenceExpression'&&n.expressions.some(outputCall))return{...n,expressions:n.expressions.filter(x=>!outputCall(x)).map(x=>cloneRewrite(x,y=>y))};
      return n;
    });
  }
  function monsterIdentityProjection(fn){
    if(!FN.has(fn?.type)||fn.body?.type!=='BlockStatement'||scopes.observedFunctions.has(fn))return fn;
    const returns=fn.body.body.filter(n=>n.type==='ReturnStatement');if(returns.length!==1)return fn;
    const result=returns[0],object=result.argument;
    if(object?.type!=='ObjectExpression'||object.properties.some(p=>p.type!=='Property'||p.computed||!['uid','id','level','xp','caughtAt','shiny'].includes(key(p)))||!['id','level','shiny'].every(k=>propertyAt(object,k)))return fn;
    return{...fn,body:{...fn.body,body:fn.body.body.map(n=>n===result?{...result,argument:{...object,properties:object.properties.filter(p=>['id','level','shiny'].includes(key(p)))}}:n)}};
  }
  function ownedMonInputProjection(fn){
    if(!FN.has(fn?.type)||scopes.observedFunctions.has(fn)||fn.params.length!==1||fn.params[0].type!=='Identifier')return fn;
    // Temporary tower/candy/borrowed monsters are snapshot inputs, not owned
    // inventory. Peel only their exact UID dispatch branches; keep the normal
    // mons.find lookup and raid ally fallback, including any unknown branch.
    const uid=scopes.binding(fn.params[0]),branches={'t:':['Tower','runMon'],'c:':['CandyRun','runMon'],'f:':['FriendLend','mon']};
    const sameUid=n=>n?.type==='Identifier'&&uid&&scopes.binding(n)===uid;
    let body=fn.body,changed=false,prefixStatement=null,prefixReturn=null,prefixBinding=null;
    if(body?.type==='BlockStatement'&&body.body.length===2){
      const statement=body.body[0],declaration=statement?.type==='VariableDeclaration'&&statement.kind==='const'&&statement.declarations.length===1?statement.declarations[0]:null,initial=declaration?.init,test=initial?.test,type=test?.left,index=test?.right;
      const uidIndex=(node,value)=>node?.type==='MemberExpression'&&node.computed&&!node.optional&&sameUid(node.object)&&lit(node.property,value);
      if(declaration?.id.type==='Identifier'&&initial?.type==='ConditionalExpression'&&test?.type==='LogicalExpression'&&test.operator==='&&'&&type?.type==='BinaryExpression'&&['==','==='].includes(type.operator)&&type.left?.type==='UnaryExpression'&&type.left.operator==='typeof'&&sameUid(type.left.argument)&&lit(type.right,'string')&&index?.type==='BinaryExpression'&&index.operator==='==='&&uidIndex(index.left,1)&&lit(index.right,':')&&uidIndex(initial.consequent,0)&&lit(initial.alternate,'')&&body.body[1].type==='ReturnStatement'){
        prefixStatement=statement;prefixReturn=body.body[1];prefixBinding=scopes.binding(declaration.id);body=prefixReturn.argument;
      }
    }
    // The cached owned lookup remains protected in the normal fallback. Only
    // a borrowed UID's reviewed sandbox preference is an external snapshot.
    let fallback=body;while(fallback?.type==='ConditionalExpression')fallback=fallback.alternate;
    const lookup=fallback?.type==='LogicalExpression'&&fallback.operator==='||'?fallback.left:null;
    const lookupBinding=lookup?.type==='CallExpression'&&!lookup.optional&&lookup.callee.type==='Identifier'&&
      lookup.arguments.length===1&&sameUid(lookup.arguments[0])?scopes.binding(lookup.callee):null;
    const isFalse=node=>lit(node,false)||node?.type==='UnaryExpression'&&node.operator==='!'&&lit(node.argument,1);
    const same=(node,id)=>node?.type==='Identifier'&&id?.type==='Identifier'&&!!scopes.binding(node)&&scopes.binding(node)===scopes.binding(id);
    const assigned=(node,id)=>node?.type==='AssignmentExpression'&&node.operator==='='&&same(node.left,id);
    function sandboxFlag(node){
      if(node?.type!=='Identifier')return false;
      const flag=scopes.binding(node),reader=apiFunction('Game','inSandbox'),sandbox=apiFunction('Game','sandbox');
      if(!flag||flag.kind!=='let'||!isFalse(flag.definition)||!FN.has(reader?.type)||reader.params.length||reader.body?.type!=='Identifier'||
          scopes.binding(reader.body)!==flag||!FN.has(sandbox?.type)||sandbox.async||sandbox.generator||sandbox.params.length!==2||
          sandbox.params.some(p=>p.type!=='Identifier')||sandbox.body?.type!=='BlockStatement'||sandbox.body.body.length!==4)return false;
      const [guard,priorStatement,entry,attempt]=sandbox.body.body,prior=priorStatement?.declarations?.[0],enter=entry?.expression?.expressions;
      if(guard?.type!=='IfStatement'||guard.alternate||guard.test.type!=='Identifier'||guard.consequent.type!=='ThrowStatement'||
          priorStatement?.type!=='VariableDeclaration'||priorStatement.kind!=='const'||priorStatement.declarations.length!==1||
          prior.id.type!=='Identifier'||prior.init?.type!=='Identifier'||!snapshotRoots.has(scopes.binding(prior.init))||
          entry?.type!=='ExpressionStatement'||entry.expression.type!=='SequenceExpression'||enter.length!==4||
          !assigned(enter[0],prior.init)||!same(enter[0].right,sandbox.params[0])||!assigned(enter[1],guard.test)||
          !(lit(enter[1].right,true)||enter[1].right?.type==='UnaryExpression'&&enter[1].right.operator==='!'&&lit(enter[1].right.argument,0))||
          !assigned(enter[2],node)||enter[2].right?.type!=='BinaryExpression'||enter[2].right.operator!=='!=='||
          !same(enter[2].right.left,sandbox.params[0])||!same(enter[2].right.right,prior.id)||enter[3]?.left?.type!=='Identifier'||
          !assigned(enter[3],enter[3].left)||!same(enter[3].right,prior.id)||attempt?.type!=='TryStatement'||attempt.handler)return false;
      const returns=attempt.block.body,restore=attempt.finalizer?.body,leave=restore?.[0]?.expression?.expressions,reset=leave?.[1]?.right;
      if(returns.length!==1||returns[0].type!=='ReturnStatement'||returns[0].argument?.type!=='CallExpression'||returns[0].argument.optional||
          !same(returns[0].argument.callee,sandbox.params[1])||returns[0].argument.arguments.length||restore?.length!==1||
          restore[0].type!=='ExpressionStatement'||restore[0].expression.type!=='SequenceExpression'||leave?.length!==3||
          !assigned(leave[0],prior.init)||!same(leave[0].right,prior.id)||!assigned(leave[1],guard.test)||
          !assigned(reset,node)||!isFalse(reset.right)||!assigned(leave[2],enter[3].left)||!lit(leave[2].right,null))return false;
      // An unfamiliar writer must keep the whole dispatch protected.
      const targetsFlag=target=>{
        if(target?.type==='Identifier')return scopes.binding(target)===flag;
        if(target?.type==='RestElement')return targetsFlag(target.argument);
        if(target?.type==='AssignmentPattern')return targetsFlag(target.left);
        if(target?.type==='ArrayPattern')return target.elements.some(targetsFlag);
        if(target?.type==='ObjectPattern')return target.properties.some(p=>targetsFlag(p.type==='RestElement'?p.argument:p.value));
        if(target?.type==='VariableDeclaration')return target.declarations.some(d=>targetsFlag(d.id));
        return false;
      };
      let writes=0,unknown=false;walk(ast,n=>{if(n.type==='AssignmentExpression'&&targetsFlag(n.left)){writes++;if(n!==enter[2]&&n!==reset)unknown=true;}
        else if(n.type==='UpdateExpression'&&targetsFlag(n.argument)||['ForInStatement','ForOfStatement'].includes(n.type)&&targetsFlag(n.left))unknown=true;});
      return !unknown&&writes===2;
    }
    while(body?.type==='ConditionalExpression'){
      const test=body.test,method=test?.callee,coerce=method?.object;
      let tag=null;
      if(prefixBinding&&test?.type==='BinaryExpression'&&test.operator==='==='&&test.left.type==='Identifier'&&scopes.binding(test.left)===prefixBinding&&test.right.type==='Literal'&&typeof test.right.value==='string'&&test.right.value.length===1)tag=test.right.value+':';
      else if(test?.type!=='CallExpression'||test.arguments.length!==1||method?.type!=='MemberExpression'||method.computed||method.property.name!=='startsWith'||
          coerce?.type!=='CallExpression'||coerce.callee.type!=='Identifier'||coerce.callee.name!=='String'||scopes.binding(coerce.callee)||
          coerce.arguments.length!==1||!sameUid(coerce.arguments[0])||test.arguments[0]?.type!=='Literal')break;
      else tag=test.arguments[0].value;
      let consequence=body.consequent;
      if(tag==='f:'&&lookupBinding&&consequence?.type==='LogicalExpression'&&consequence.operator==='||'){
        const preference=consequence.left,cached=preference?.right;
        if(preference?.type==='LogicalExpression'&&preference.operator==='&&'&&sandboxFlag(preference.left)&&
            cached?.type==='CallExpression'&&!cached.optional&&cached.callee.type==='Identifier'&&scopes.binding(cached.callee)===lookupBinding&&
            cached.arguments.length===1&&sameUid(cached.arguments[0]))consequence=consequence.right;
      }
      const target=branches[tag],call=consequence.type==='ChainExpression'?consequence.expression:consequence;
      const callees=call?.type==='CallExpression'?[...paths(call.callee)].map(encoded=>JSON.parse(encoded)):[];
      if(!target||callees.length!==1||callees[0].length!==2||callees[0][0]!==target[0]||callees[0][1]!==target[1]||
          call.arguments.length!==1||!sameUid(call.arguments[0]))break;
      body=body.alternate;changed=true;
    }
    const projected=cloneRewrite(body,n=>{
      if(n.type!=='CallExpression'||n.arguments.length!==1||!sameUid(n.arguments[0]))return n;
      const targets=[...paths(n.callee)].map(encoded=>JSON.parse(encoded));
      return targets.length===1&&targets[0].length===2&&targets[0][0]==='Raids'&&targets[0][1]==='allyMon'
        ?{type:'InputRaidAllySnapshot',arguments:n.arguments}:n;
    });
    if(!changed&&projected===body)return fn;
    if(prefixStatement){let used=false;walk(projected,n=>{if(n.type==='Identifier'&&scopes.binding(n)===prefixBinding)used=true;});return{...fn,body:{...fn.body,body:[...(used?[prefixStatement]:[]),{...prefixReturn,argument:projected}]}};}
    return{...fn,body:projected};
  }
  function normalTeamModeRead(node){
    if(node?.type==='ChainExpression')node=node.expression;
    if(node?.type!=='MemberExpression')return false;
    const names=[];let root=node;
    while(root?.type==='MemberExpression'&&!root.computed){names.unshift(root.property.name);root=root.object;}
    if(root?.type!=='Identifier')return false;
    if(root?.type==='Identifier'&&snapshotRoots.has(scopes.binding(root)))return names.length===2&&names[0]==='adv'&&['event','tower','zone','league'].includes(names[1]);
    const input=[...paths(node)].map(encoded=>JSON.parse(encoded));
    return input.length===1&&input[0].length===4&&input[0][0]==='Game'&&input[0][1]==='S'&&input[0][2]==='adv'&&['event','tower','zone','league'].includes(input[0][3]);
  }
  function normalTeamFalsy(node){
    if(normalTeamModeRead(node))return true;
    if(node?.type==='LogicalExpression')return node.operator==='&&'?normalTeamFalsy(node.left):node.operator==='||'&&normalTeamFalsy(node.left)&&normalTeamFalsy(node.right);
    if(node?.type!=='ChainExpression')return false;
    // Follow only the access spine. Optional access AFTER a known-null mode
    // short-circuits the whole chain; optional access to adv itself does not.
    for(let part=node.expression;part;){
      if(part.type==='MemberExpression'){if(part.optional&&normalTeamModeRead(part.object))return true;part=part.object;}
      else if(part.type==='CallExpression')part=part.callee;else break;
    }
    return false;
  }
  function normalTeamInputProjection(fn){
    if(!FN.has(fn?.type)||scopes.observedFunctions.has(fn))return fn;
    const reduce=node=>node.type==='ConditionalExpression'&&normalTeamFalsy(node.test)?cloneRewrite(node.alternate,reduce):node;
    return cloneRewrite(fn,reduce);
  }
  function sureLootInputProjection(fn){
    if(!lootContext.noSureOwns||!FN.has(fn?.type)||scopes.observedFunctions.has(fn)||fn.params.length!==4||fn.params.some(p=>p.type!=='Identifier'))return fn;
    const rule=scopes.binding(fn.params[3]),field=n=>n?.type==='MemberExpression'&&!n.computed&&n.property.name==='owns'&&
      n.object.type==='Identifier'&&scopes.binding(n.object)===rule;
    const root=fn.body;
    if(root?.type!=='LogicalExpression'||root.operator!=='||'||root.left?.type!=='BinaryExpression'||
        !['==','==='].includes(root.left.operator)||root.left.left?.type!=='UnaryExpression'||root.left.left.operator!=='typeof'||
        root.left.left.argument.type!=='Identifier'||scopes.binding(root.left.left.argument)!==rule||root.left.right?.value!=='number')return fn;
    const body=cloneRewrite(root,n=>{
      if(n.type!=='LogicalExpression'||n.operator!=='||'||n.left?.type!=='UnaryExpression'||n.left.operator!=='!'||!field(n.left.argument))return n;
      const call=n.right,member=call?.callee,callback=call?.arguments?.[0];
      if(call?.type!=='CallExpression'||call.arguments.length!==1||member?.type!=='MemberExpression'||member.computed||member.property.name!=='every'||
          !field(member.object)||callback?.type!=='ArrowFunctionExpression'||callback.params.length!==1||callback.params[0].type!=='Identifier')return n;
      const test=callback.body,targets=test?.type==='CallExpression'?[...paths(test.callee)].map(encoded=>JSON.parse(encoded)):[];
      return targets.length===1&&targets[0].length===2&&targets[0][0]==='Game'&&targets[0][1]==='owns'&&test.arguments.length===1&&
        test.arguments[0].type==='Identifier'&&scopes.binding(test.arguments[0])===scopes.binding(callback.params[0])
        ?{type:'Literal',value:true}:n;
    });
    return body===root?fn:{...fn,body};
  }
  function raidAppearanceProjection(table){
    if(table?.type!=='ArrayExpression')return table;
    const elements=table.elements.map(row=>{
      if(row?.type!=='ObjectExpression'||!['key','mega','reg','chapter','at'].every(field=>propertyAt(row,field)))return row;
      // Weather conditions are optional for trainer raids. These literal
      // fields tune boss combat only. Appearance identity,
      // location, weather and every unrecognised expression remain protected.
      return{...row,properties:row.properties.filter(p=>!(p.type==='Property'&&!p.computed&&!p.method&&p.kind==='init'&&
        ['power','hp'].includes(key(p))&&p.value?.type==='Literal'&&typeof p.value.value==='number'&&Number.isFinite(p.value.value)))};
    });
    return{...table,elements};
  }
  function addApi(path){if(!path.length||PRESENTATION_MODULES.has(path[0])||inputPaths(path)||path[0]==='Game'&&['load','save','setClock'].includes(path[1]))return;const name=path[0];if(!modules.has(name))return;if(wholeData.has(name)){addData(name);return;}if(path.length<2)return;
    let wanted=path.slice(0,2),node=moduleProperty(name,wanted[1]);if(!node){const id=JSON.stringify(wanted);if(!selectedApis.has(id)){selectedApis.set(id,wanted);selectedModules.add(name);addUnit('AbsentRuleApi',wanted.join('.'),{type:'AbsentApi',module:name,field:wanted[1]});}return;}
    if(name==='CONFIG'){wanted=[name];let value=modules.get(name)?.value;for(const part of path.slice(1)){if(part==='?')break;const field=propertyAt(value,part);if(!field)fail('MISSING_CONFIG_FIELD','缺少预测参数：'+path.join('.'));wanted.push(part);node=field;value=field.value;if(value.type!=='ObjectExpression')break;}}
    const id=JSON.stringify(wanted);if(selectedApis.has(id))return;selectedApis.set(id,wanted);selectedModules.add(name);addUnit('ProtectedRuleApi',wanted.join('.'),name==='STORY'&&wanted[1]==='REGIONS'?regionRuleProjection(node):node);
  }
  function addBinding(b,id){if(!b||local.has(b)||needed.has(b))return;needed.add(b);const binding=declarations.get(b)||id;
    if(stateCells.has(b)){entries.push({type:'InputStateCell',binding});return;}
    if(b===namespaceLayout?.backing){entries.push({type:'RuleNamespaceAlias',binding,path:[]});return;}
    const alias=aliases.get(b);if(b!==namespace&&alias?.size===1){const path=JSON.parse([...alias][0]);if(path.length){entries.push({type:'RuleModuleAlias',binding,path});return;}}
    let definition=functionProjections.get(b.definition)||b.definition;
    if(b===namespace&&namespaceLayout)definition=cloneRewrite(definition,n=>namespaceLayout.equivalentTypeComparisons.has(n)?{...n,operator:'!='}:n);
    if(b===namespaceLayout?.setter)definition=cloneRewrite(definition,n=>namespaceLayout.actualWarningLiterals.has(n)?{...n,value:'[namespace-lock-warning]'}:n);
    let value=fieldProjection.project(leaguePaymentMetadataProjection(speciesProjection.project(definition)));
    if(b===namespaceLayout?.setters)value={...value,properties:value.properties.filter(p=>selectedModules.has(key(p)))};
    if(b===namespaceLayout?.seal)value=cloneRewrite(value,n=>n.type==='ArrayExpression'&&n.elements.length===namespaceLayout.slotNames.length&&n.elements.every((v,i)=>lit(v,namespaceLayout.slotNames[i]))?{...n,elements:n.elements.filter(v=>selectedModules.has(v.value))}:n);
    if(value?.type==='ObjectExpression'&&propertyAt(value,'Game')?.kind==='get'&&propertyAt(value,'App')?.kind==='get')value={...value,properties:value.properties.filter(p=>selectedModules.has(key(p)))};
    entries.push({type:'ProtectedRuleBinding',kind:b.kind,binding,value:value||null});if(value){walk(value,n=>{selectedNodes.add(n);if(n.type==='Identifier'&&scopes.declarations.has(n))local.add(scopes.declarations.get(n));});pending.push(value);}
  }
  function analyze(node){walk(node,(n,parent,k)=>{
    if(n.type==='MemberExpression'&&!getterNodes.has(n)&&!(parent?.type==='MemberExpression'&&parent.object===n)&&!(parent?.type==='VariableDeclarator'&&parent.init===n&&paths(n).size)){for(const encoded of paths(n))addApi(JSON.parse(encoded));}
    if(n.type==='Identifier'&&!scopes.isProperty(n,parent,k)){const b=scopes.binding(n);if(b===namespace)return;addBinding(b,n);const alias=aliases.get(b);if(alias?.size===1&&!scopes.declarations.has(n)&&!(parent?.type==='MemberExpression'&&parent.object===n)&&!(parent?.type==='VariableDeclarator'&&parent.init===n)){const path=JSON.parse([...alias][0]);if(path.length>1)addApi(path);}}
  });}
  for(const [field,project]of [['tryCapture',captureRuleProjection],['setChapter',chapterEntryProjection]]){const fn=apiFunction('Adventure',field);if(fn)functionProjections.set(fn,project(fn));}
  {const fn=apiFunction('Adventure','buildChapter');if(fn)functionProjections.set(fn,projectOrdinaryChapter(fn,{scopes,paths}));}
  {const probability=apiFunction('Adventure','catchProb');if(probability)walk(probability,node=>{
    if(node.type!=='CallExpression'||node.callee.type!=='Identifier'||owner(node)?.owner!==probability)return;
    const helper=scopes.binding(node.callee)?.definition,projected=ordinaryZoneZeroProjection(helper);
    if(projected!==helper)functionProjections.set(helper,projected);
  });}
  {const fn=apiFunction('Game','makeMon');if(fn)functionProjections.set(fn,monsterIdentityProjection(fn));}
  {const fn=apiFunction('Game','getMon');if(fn)functionProjections.set(fn,ownedMonInputProjection(fn));}
  {const fn=apiFunction('Game','activeTeam');if(fn){
    functionProjections.set(fn,normalTeamInputProjection(fn));
    walk(fn,node=>{if(node.type!=='CallExpression'||node.arguments.length||node.callee.type!=='Identifier')return;
      const helper=scopes.binding(node.callee)?.definition;
      if(FN.has(helper?.type)&&!helper.params.length&&helper.body?.type==='ConditionalExpression'&&normalTeamFalsy(helper.body.test))functionProjections.set(helper,normalTeamInputProjection(helper));
    });
  }}
  {const property=moduleProperty('MegaChapters','RAIDS'),value=property?.value?.type==='Identifier'?scopes.binding(property.value)?.definition:property?.value;
    if(value)functionProjections.set(value,raidAppearanceProjection(value));}
  {const fn=apiFunction('Adventure','ensure');if(!FN.has(fn?.type))fail('MODEL_ABI_CHANGED','页面存档状态入口类型变化：Adventure.ensure');functionProjections.set(fn,{type:'InputSnapshotNormalizer',module:'Adventure',field:'ensure',arity:fn.params.length});}
  {
    // The planner supplies the current time. Keep the callable ABI and every
    // consumer's time rules, while excluding the page clock's synchronization.
    const property=moduleProperty('Clock','now'),fn=apiFunction('Clock','now');
    if(property?.kind!=='init'||!FN.has(fn?.type)||fn.async||fn.generator||fn.params.length!==0)
      fail('MODEL_ABI_CHANGED','外部时间输入接口类型变化：Clock.now');
    functionProjections.set(fn,{type:'InputClockAccessor',module:'Clock',field:'now',arity:0});
  }
  for(const [name,fields]of Object.entries(API_ROOTS))for(const field of fields)addApi([name,field]);
  if(stateGetter)addUnit('InputStateAccessor','Game.S',stateGetter);
  for(const [name,field]of [['Game','load'],['Game','save'],['Adventure','setChapter']]){const p=moduleProperty(name,field),value=p?.value?.type==='Identifier'?scopes.binding(p.value)?.definition:p?.value;if(!p||!FN.has(value?.type))fail('MODEL_ABI_CHANGED','页面采集接口类型变化：'+name+'.'+field);entries.push({type:'RequiredPageAbi',path:[name,field],valueType:'function'});}
  for(const path of [['CONFIG','SAVE_KEY'],['CONFIG','CAPTURE_MAX'],['CONFIG','CAPTURE_BONUS'],['CONFIG','LEGENDARY_CAPTURE_RATE'],['CONFIG','HORDE','REGION'],['CONFIG','HORDE','ONLY']])addApi(path);
  addData('EVOLUTIONS');
  const adventure=modules.get('Adventure')?.fn;if(!adventure)fail('UNSUPPORTED_LAYOUT','无法定位野遇私有规则');
  const privateFns=directFunctions(adventure);
  for(const row of privateFns){const projected=sureLootInputProjection(row.node);if(projected!==row.node)functionProjections.set(row.node,projected);}
  const shapeRows=await Promise.all(privateFns.map(async row=>({...row,hash:await digest(JSON.stringify(hookShape(row.node)))})));
  for(let i=0;i<ENCOUNTER_HOOK_SHAPES.length;i++){const row=one(shapeRows.filter(row=>row.hash===ENCOUNTER_HOOK_SHAPES[i]),'野遇私有规则 '+i);addUnit('ProtectedEncounterHook','hook-'+i,row.node);}
  for(const row of privateFns){let dice=false;walk(row.node,n=>{if(n.type==='CallExpression'&&member(n.callee,'fixedRoll')&&['wild','wildsp','wildcatch'].includes(n.arguments[0]?.value))dice=true;});if(dice){
    let constructor=null;walk(row.node,n=>{if(n.type!=='VariableDeclaration')return;for(let i=0;i<n.declarations.length;i++){let wild=false;walk(n.declarations[i].init,x=>{if(x.type==='CallExpression'&&member(x.callee,'fixedRoll')&&x.arguments[0]?.value==='wild')wild=true;});if(wild){const call=n.declarations[i+1]?.init;if(call?.type==='CallExpression'&&call.callee.type==='Identifier')constructor=scopes.binding(call.callee)?.definition;}}});
    if(!constructor)fail('UNSUPPORTED_WILD_MONSTER','闪光结果与个体构造连接变化');
    functionProjections.set(constructor,wildMonsterProjection(constructor,{scopes,paths,walk,fail}));
    functionProjections.set(row.node,wildEntryProjection(row.node,{scopes,paths,walk,fail}));addUnit('ProtectedWildDiceConsumer','wild-dice-'+entries.filter(e=>e.type==='ProtectedWildDiceConsumer').length,row.node);
  }}
  for(let i=0;i<pending.length;i++)analyze(pending[i]);
  // Every selected API is resolved through the same reviewed namespace proxy;
  // only descriptors for reached modules are kept, so new UI exports are inert.
  addBinding(namespace,app.left.object);for(let i=0;i<pending.length;i++)analyze(pending[i]);
  const mutations=new Set(['push','pop','shift','unshift','splice','sort','reverse','fill','copyWithin','set','add','delete','clear']);
  function overlaps(encoded){const path=JSON.parse(encoded);if(inputPaths(path))return false;if(path[0]==='?')return true;if(selectedData.has(path[0]))return true;return [...selectedApis.values()].some(api=>api.every((part,i)=>path[i]===part||path[i]==='?'||i>=path.length)||path.every((part,i)=>api[i]===part||part==='?'));}
  function baseBinding(n){while(n?.type==='MemberExpression'||n?.type==='ChainExpression')n=n.type==='ChainExpression'?n.expression:n.object;return n?.type==='Identifier'?scopes.binding(n):null;}
  function writerUnit(n){let p=n;for(;;){const parent=parents.get(p);if(!parent||parent===namespace.scope.owner.body||parent.type==='SequenceExpression')return p;if(parent.type==='BlockStatement'&&FN.has(parents.get(parent)?.type)){const fn=parents.get(parent),outer=parents.get(fn);return outer?.type==='CallExpression'&&outer.callee===fn?p:fn;}if(FN.has(parent.type))return parent;p=parent;}}
  let initializerCount=0;
  for(let pass=0;pass<6;pass++){let added=false;walk(ast,node=>{if(selectedNodes.has(node))return;let targets=[],direct=false;
    if(node.type==='AssignmentExpression'){if(node.left.type==='Identifier'){const b=scopes.binding(node.left);direct=(b===namespace||needed.has(b))&&!stateCells.has(b);}else if(node.left.type==='MemberExpression'){if([...modules.values()].some(m=>m.assignment===node))return;targets=[node.left];}}
    else if((node.type==='UpdateExpression'||node.type==='UnaryExpression'&&node.operator==='delete')&&node.argument.type==='MemberExpression')targets=[node.argument];
    else if(node.type==='CallExpression'&&node.callee.type==='MemberExpression'){const name=prop(node.callee);if(node.callee.object.type==='Identifier'&&node.callee.object.name==='Object'&&!scopes.binding(node.callee.object)&&['assign','defineProperty','defineProperties','setPrototypeOf'].includes(name))targets=[node.arguments[0]];else if(mutations.has(name))targets=[node.callee.object];}
    targets=targets.filter(target=>!speciesProjection.ignoreWriteTarget(target)&&!fieldProjection.ignoreWriteTarget(target));
    const relevant=direct||targets.some(target=>[...paths(target)].some(overlaps)||(needed.has(baseBinding(target))&&!stateCells.has(baseBinding(target))&&!aliases.get(baseBinding(target))?.size));
    if(relevant){const unit=writerUnit(node);if(!seenNodes.has(unit)){addUnit('ProtectedRuleWrite','write-'+initializerCount++,unit);added=true;}}
  });for(let i=0;i<pending.length;i++)analyze(pending[i]);if(!added)break;if(pass===5)fail('UNSUPPORTED_RULE_WRITES','规则初始化依赖无法收敛');}
  const projection={type:'ProtectedApiProjection',entries};let next=0;const ids=new Map();walk(projection,(n,parent,k)=>{if(n.type==='Identifier'&&!scopes.isProperty(n,parent,k)){const b=scopes.binding(n);if(b){if(!ids.has(b))ids.set(b,'binding-'+next++);b.id=ids.get(b);}}});
  return{ast:projection,selectedNodes,moduleNames:[...selectedModules].sort(),apiPaths:[...selectedApis.values()].map(p=>p.join('.')).sort(),initializerCount,externalBindingCount:needed.size,bindingCount:ids.size,lootContext};
}
export async function buildCompatibilityProof(source,{onCanonical}={}){
  if(typeof source!=='string'||source.length<100||source.length>8*1024*1024)fail('SOURCE_SIZE','游戏脚本大小不在可核验范围');
  let ast;try{ast=parse(source,{ecmaVersion:'latest',sourceType:'script'});}catch{fail('PARSE_FAILED','游戏脚本无法解析，未适配');}
  let scopes=scopesFor(ast,source,{validate:false});
  const folded=pureStringFold(ast,scopes);ast=folded.ast;scopes=scopesFor(ast,source,{validate:false});
  let projection=await apiProjection(ast,scopes);
  scopes=scopesFor(ast,source,{protectedNodes:projection.selectedNodes});
  projection=await apiProjection(ast,scopes);
  const normalized=canonicalText(projection.ast,scopes,new WeakMap());
  if(onCanonical)onCanonical(normalized);
  return {schemaVersion:1,algorithm:VERIFIER_ALGORITHM,sourceHash:await digest(source),canonicalHash:await digest(normalized),allowances:{ruleSet:'prediction-api-dependency-closure-v11',normalChapterLoot:projection.lootContext},metadata:{protectedModules:projection.moduleNames,protectedApis:projection.apiPaths,initializerCount:projection.initializerCount,externalBindingCount:projection.externalBindingCount,bindingCount:projection.bindingCount,decodedConstantStrings:folded.count}};
}
export async function verifyCompatibilitySource(source,baseline,{expectedSourceId}={}){
  try{
    if(baseline?.schemaVersion!==1||baseline.algorithm!==VERIFIER_ALGORITHM||!/^([a-f0-9]{64})$/.test(baseline.canonicalHash||''))fail('INVALID_BASELINE','本地核验基线无效');
    const proof=await buildCompatibilityProof(source);
    if(expectedSourceId&&expectedSourceId!==`app.${proof.sourceHash.slice(0,10)}.js`)return {ok:false,code:'SOURCE_HASH_MISMATCH',message:'脚本内容与当前构建名不匹配',...proof};
    const ok=proof.canonicalHash===baseline.canonicalHash;
    return {ok,code:ok?'COMPATIBLE':'LOGIC_CHANGED',message:ok?'预测规则与依赖核验通过':'预测规则或依赖发生变化，已停止自动适配',...proof};
  }catch(error){return {ok:false,code:error.code||'VERIFY_FAILED',message:error.message||'构建检测未通过',algorithm:VERIFIER_ALGORITHM};}
}
