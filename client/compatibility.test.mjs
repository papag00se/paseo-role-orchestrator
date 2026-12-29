import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

// Exercise the real client entry and forms without a native renderer. Host primitives
// are distinct from ordinary RN primitives, so modal keyboard/scroll integration is observable.
const moduleUrl = (source) => `data:text/javascript,${encodeURIComponent(source)}`;
const mocks = {
  react: moduleUrl(`export const useMemo=f=>f(); export const useEffect=()=>{};
    export const useState=v=>[v?.name==='blankRole' && globalThis.roleTestDraft || (typeof v==='function'?v():v),()=>{}];`),
  'react/jsx-runtime': moduleUrl(`export const Fragment='Fragment';
    export const jsx=(type,props)=>({type,props}); export const jsxs=jsx;`),
  'react-native': moduleUrl(`export const ActivityIndicator='ActivityIndicator', Pressable='Pressable',
    ScrollView='NativeScrollView', TextInput='NativeTextInput', Text='Text', View='View';
    export const StyleSheet={create:x=>x};`),
  '@getpaseo/plugin/client': moduleUrl(`export const usePaseo=()=>globalThis.roleTestPaseo??({}); export const useRpc=()=>async()=>({});
    export const useWorkspace=()=>null; export const useAgent=()=>null;`),
  '@getpaseo/plugin/client/react-native': moduleUrl(`export const Icon='Icon', TextInput='HostTextInput',
    ScrollView='HostScrollView'; export const Modal=Object.assign(()=>{}, {Content:'ModalContent'});
    export const useToast=()=>({error(){},show(){}});`),
  '@tanstack/react-query': moduleUrl(`export const useQuery=options=>globalThis.roleTestQuery?.(options)??({isLoading:false});
    export const useMutation=()=>({mutate(){}}); export const useQueryClient=()=>({invalidateQueries(){}});`),
};
registerHooks({
  resolve(specifier, context, next) {
    if (mocks[specifier]) return {url:mocks[specifier],shortCircuit:true};
    try { return next(specifier,context); }
    catch (error) {
      if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
        for (const extension of ['.ts','.tsx']) {
          try { return next(specifier+extension,context); } catch {}
        }
      }
      throw error;
    }
  },
  load(url, context, next) {
    if (url.endsWith('.tsx')) return {format:'module', shortCircuit:true, source:ts.transpileModule(
      readFileSync(new URL(url),'utf8'), {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX}}
    ).outputText};
    return next(url,context);
  },
});
const {default:contribute} = await import('../index.client.tsx');
const {RoleCatalogSurface,RoleWorkspacePanel,RoleAgentPanel} = await import('./main.tsx');
const {LoopStateRow} = await import('./loop-state-row.tsx');
function nodes(tree) {
  if (!tree || typeof tree!=='object') return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree,...nodes(tree.props?.children)];
}

test('current client entry preserves settings, contextual panels and settings action', () => {
  const settings=[], panels=[], commands=[], slash=[], renderers=[];
  const cleanup=contribute({addSettingsScreen:x=>settings.push(x),addWorkspacePanel:x=>panels.push(x),addCommandCenterItem:x=>commands.push(x),addSlashCommand:x=>slash.push(x),addTimelineRenderer:x=>renderers.push(x)});
  assert.deepEqual(settings.map(x=>x.id),['roles','completion-judge']);
  assert.equal(settings[0].Component,RoleCatalogSurface);
  assert.deepEqual(panels.map(x=>[x.id,x.context]),[['roles-workspace','workspace'],['roles-agent','agent']]);
  assert.equal(panels[0].Component,RoleWorkspacePanel);
  assert.equal(panels[1].Component,RoleAgentPanel);
  let opened;
  commands[0].onSelect({openSettings:id=>opened=id});
  assert.equal(opened,'roles');
  cleanup();
  assert.deepEqual(slash.map(x=>[x.name,x.context]),[['roles-pause-agent-loop','agent'],['roles-resume-agent-loop','agent']]);
  const calls=[];
  for (const command of slash) command.onSubmit({agent:{id:'a1'},args:'',rpc:async(contract,input)=>{calls.push([contract.name,input]);return {};}});
  assert.deepEqual(calls,[['roles.set-agent-loop-paused',{agentId:'a1',paused:true}],['roles.set-agent-loop-paused',{agentId:'a1',paused:false}]]);
  assert.deepEqual(renderers.map(x=>[x.kind,x.version]),[['loop-state',1]]);
  const theme={colors:{foregroundMuted:'m'}}, layout={compact:false};
  assert.equal(nodes(LoopStateRow({item:{data:{text:'Paused'}},theme,layout})).at(-1).props.children,'Paused');
});

test('role editor loads options even when the app exposes only a compact provider snapshot', async () => {
  const model = {id:'catalog/terra',label:'Terra',thinkingOptions:[{id:'high',label:'High'}]};
  globalThis.roleTestPaseo = {providers:{
    snapshot: async () => ({entries:[],compactSnapshot:{entries:[['pi']]}}),
    listAvailable: async () => ({providers:[{provider:'pi',available:true},{provider:'codex',available:true},{provider:'missing',available:false}]}),
    listModels: async provider => ({models:provider==='pi' ? [model,{id:'hidden',isSelectable:false}] : []}),
    listModes: async provider => ({modes:provider==='codex' ? [{id:'auto',label:'Default Permissions'}] : []}),
  }};
  const pending = new Map();
  const data = new Map();
  globalThis.roleTestQuery = ({queryKey,queryFn,enabled}) => {
    if (!['providers','models','modes'].includes(queryKey[2]) || enabled===false) return;
    assert.equal(queryKey[1],'the-host');
    const key = JSON.stringify(queryKey);
    if (data.has(key)) return {data:data.get(key),isSuccess:true};
    pending.set(key,queryFn);
    return {isLoading:true};
  };
  try {
    const theme={colors:new Proxy({}, {get:(_,key)=>String(key)})};
    const catalog=RoleCatalogSurface({theme,host:{id:'the-host'},layout:{compact:false}});
    const editor=nodes(catalog).find(x=>typeof x.type==='function' && x.props?.onSave);
    const render = () => nodes(editor.type({...editor.props,open:true}));
    const load = async () => {
      render();
      for (const [key,query] of pending) data.set(key,await query());
      pending.clear();
      return render();
    };
    const options = (form,label) => form.find(x=>x.props.label===label)?.props.options.map(x=>x.id);
    const initial = await load();
    assert.deepEqual(options(initial,'Provider'),['pi','codex']);
    assert.equal(data.size,1,'no model or mode lookup before choosing a provider');
    globalThis.roleTestDraft = {provider:'pi',model:model.id,compaction:{triggerTokens:null,contextWindowTokens:null},periodicPrompt:{},delegation:{allowedRoleIds:[],childContexts:{}}};
    const pi = await load();
    assert.deepEqual(options(pi,'Model'),[model.id]);
    assert.deepEqual(options(pi,'Reasoning level'),['high']);
    assert.equal(options(pi,'Provider mode'),undefined);
    assert.ok(pi.some(x=>x.props.children==='This provider has no operating or permission modes.'));
    globalThis.roleTestDraft = {...globalThis.roleTestDraft,provider:'codex',model:''};
    assert.deepEqual(options(await load(),'Provider mode'),['auto']);
  } finally {
    delete globalThis.roleTestPaseo;
    delete globalThis.roleTestQuery;
    delete globalThis.roleTestDraft;
  }
});

test('role editor uses one host scroll owner and sheet-aware inputs in wide and compact layouts', () => {
  const theme={colors:new Proxy({}, {get:(_,key)=>String(key)})};
  for (const compact of [false,true]) {
    const catalog=RoleCatalogSurface({theme,host:{id:'host'},layout:{compact,platform:'web'}});
    const editor=nodes(catalog).find(x=>typeof x.type==='function' && x.props?.onSave);
    assert.ok(editor,'catalog still mounts the role editor');
    const form=nodes(editor.type({...editor.props,open:true}));
    assert.equal(form.filter(x=>x.type==='ModalContent').length,1);
    assert.equal(form.filter(x=>['HostScrollView','NativeScrollView'].includes(x.type)).length,0,'Modal.Content owns vertical scrolling');
    assert.equal(form.filter(x=>x.type==='HostTextInput').length,6,'name, description, role prompt, compaction trigger, periodic minutes and periodic prompt use sheet-aware inputs');
    assert.equal(form.filter(x=>x.type==='NativeTextInput').length,0);
    assert.ok(form.filter(x=>x.type==='Text').every(x=>x.props.style),'text remains theme styled');
  }
});
