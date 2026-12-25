import test from 'node:test';
import assert from 'node:assert/strict';
import {ChapterSync, mergeText} from '../src/modules/author-ui/workbench/features/chapters/sync.ts';
import {DraftBuffer} from '../src/modules/author-ui/workbench/shared/draft-buffer.ts';
import {autoSaveDefaults, autoSavePreferences, delays} from '../src/modules/author-ui/workbench/shared/settings/autosave.ts';
import {draftKey, draftScope, changed, persistDraft, restoreDraft} from '../src/modules/author-ui/workbench/shared/drafts.ts';
import {manuscriptClipboard} from '../src/modules/author-ui/workbench/features/chapters/clipboard.ts';
import {mapSelection} from '../src/modules/author-ui/workbench/features/chapters/selection.ts';

// autosave settings
{
  function setup(t,mode) {
    t.mock.timers.enable({apis:['setTimeout']});
    let disk=null;
    const writes=[],cache=[];
    const initial={id:'a',revision:1,title:'章节',content:'原稿',deleted:false,order:1,volumeId:null,contentHash:'v1'};
    const sync=new ChapterSync({mode,delay:3000,key:'draft',initial,onSaved(){},read:async()=>initial,
      storage:{getItem:()=>disk,setItem:(_,v)=>{disk=v;cache.push(JSON.parse(v).value.content);},removeItem:()=>{disk=null;}},
      write:async value=>{writes.push(value.content);return {...value,revision:value.revision+1};}});
    t.after(()=>sync.dispose());
    const type=content=>sync.change(value=>({...value,content}));
    return {type,sync,writes,cache,read:()=>JSON.parse(disk),tick:ms=>t.mock.timers.tick(ms)};
  }

  test('autosave preferences validate persisted modes, delays and reset defaults',()=>{
    assert.deepEqual(autoSaveDefaults,{autoSaveMode:'delay',autoSaveDelayMs:1500});
    for(const autoSaveMode of ['manual','leave','delay'])for(const autoSaveDelayMs of delays){
      const p={autoSaveMode,autoSaveDelayMs};
      assert.deepEqual(autoSavePreferences(JSON.parse(JSON.stringify(p))),p);
    }
    for(const autoSaveDelayMs of ['3000',0,3500,-1,null,{}])assert.deepEqual(autoSavePreferences({autoSaveMode:'never',autoSaveDelayMs}),autoSaveDefaults);
  });

  test('twenty keystrokes produce one cache write, custom delay saves only after 3000ms',async t=>{
    const {type,sync,writes,cache,tick,read}=setup(t,'delay');
    for(let i=1;i<=20;i++)type('写'.repeat(i));
    tick(449);assert.deepEqual(cache,[]);
    tick(1);assert.deepEqual(cache,['写'.repeat(20)]);
    tick(2549);assert.deepEqual(writes,[]);
    tick(1);assert.deepEqual(writes,cache);
    await sync.flush();assert.equal(read(),null);
    type('切章');await sync.leave();assert.equal(writes.at(-1),'切章');
  });

  test('switching live to leave cancels timed submission, online does not save new edits',async t=>{
    const {type,sync,writes,tick,read}=setup(t,'delay');
    type('切换前');sync.configure('leave',1500);tick(60000);
    await sync.online();assert.deepEqual(writes,[]);
    type('离开前的末字');const leaving=sync.leave();
    assert.equal(read().value.content,'离开前的末字');
    await leaving;assert.deepEqual(writes,['离开前的末字']);
  });

  test('manual: local checkpoints survive leave and reconnect, explicit save clears pending drafts',async t=>{
    const {type,sync,writes,tick,read}=setup(t,'manual');
    type('手动');tick(60000);await sync.online();
    type('手动保存前');await sync.leave();assert.equal(read().value.content,'手动保存前');
    assert.deepEqual(writes,[]);
    type('刚输入');await sync.flush();tick(60000);assert.equal(read(),null);
    assert.deepEqual(writes,['刚输入']);
    type('新稿');sync.configure('delay',5000);tick(5000);assert.equal(writes.at(-1),'新稿');
  });

  test('local checkpoints flush on hidden, pagehide, beforeunload and disposal without stale callbacks',t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    for(const name of ['window','document']){
      const previous=Object.getOwnPropertyDescriptor(globalThis,name);
      Object.defineProperty(globalThis,name,{value:new EventTarget(),configurable:true});
      t.after(()=>previous?Object.defineProperty(globalThis,name,previous):Reflect.deleteProperty(globalThis,name));
    }
    const buffer=new DraftBuffer(),dispose=buffer.bind(),record=[];
    for(const name of ['visibilitychange','pagehide','beforeunload','unmount']){
      buffer.schedule(()=>record.push('stale'));buffer.schedule(()=>record.push(name));
      if(name==='visibilitychange'){document.visibilityState='hidden';document.dispatchEvent(new Event(name));}
      else if(name==='unmount')dispose();
      else window.dispatchEvent(new Event(name));
      assert.equal(record.at(-1),name);
    }
    t.mock.timers.tick(500);assert.equal(record.length,4);
  });
}

// chapter sync
{
  const initial={id:'one',revision:1,contentHash:'h1',deleted:false,title:'第一章',content:'甲段。\n\n乙段。',volumeId:null,order:0};

  const cache=()=>{const map=new Map();return{getItem:k=>map.get(k)||null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};};

  function setup(t,custom={}){
   let server={...initial},writes=[];
   const sync=new ChapterSync({key:'chapter',initial:server,storage:cache(),read:async()=>server,write:async(value,base,id)=>{writes.push({value,base,id});if(base.revision!==server.revision)throw Object.assign(new Error('conflict'),{code:'CONFLICT'});server={...value,revision:server.revision+1,contentHash:'h'+(server.revision+1)};return server;},onSaved:()=>{},delay:60000,...custom});
   t.after(()=>sync.dispose());return{sync,writes,get:()=>server,set:v=>server=v};
  }

  test('same-ID chapters in two libraries keep separate queues and drafts; legacy drafts recover in only their original library',t=>{
   const storage=cache(),entity='book:chapter:one',session='same-session';
   const legacy={base:initial,value:{...initial,content:'旧作品库尚未保存的正文'}};
   storage.setItem(draftKey(session,entity),JSON.stringify(legacy));
   const keyA=draftKey(draftScope('D:/library-a',session),entity),keyB=draftKey(draftScope('D:/library-b',session),entity);
   const a=setup(t,{key:keyA,storage}),b=setup(t,{key:keyB,storage});
   assert.equal(a.sync.state.value.content,legacy.value.content);
   assert.equal(b.sync.state.value.content,initial.content);
   b.sync.change(v=>({...v,content:'第二个库独立的草稿'}));
   assert.equal(a.sync.state.value.content,legacy.value.content);
   b.sync.drafts.flush();
   assert.equal(JSON.parse(storage.getItem(keyB)).value.content,'第二个库独立的草稿');
   const reopened=setup(t,{key:keyA,storage});
   assert.equal(reopened.sync.state.value.content,legacy.value.content);
   assert.equal(storage.getItem(draftKey(session,entity)),JSON.stringify(legacy));
  });

  test('safe disjoint edits merge; overlapping edits and competing insertions stop',()=>{
   assert.equal(mergeText('甲段。\n\n乙段。','甲段改。\n\n乙段。','甲段。\n\n乙段改。'),'甲段改。\n\n乙段改。');
   assert.equal(mergeText('甲','作者甲','AI甲'),null);
   assert.equal(mergeText('甲段','乙段','丙段'),null);
  });

  test('saving never replaces keystrokes entered during an in-flight request',async t=>{
   let release;const gate=new Promise(resolve=>release=resolve);
   const {sync}=setup(t,{write:async value=>{await gate;return {...value,revision:2};}});
   sync.change(v=>({...v,content:'第一批输入'}));const saving=sync.flush();sync.change(v=>({...v,content:'第一批输入，继续输入'}));release();await saving;
   assert.equal(sync.state.base.content,'第一批输入');assert.equal(sync.state.value.content,'第一批输入，继续输入');assert.equal(sync.dirty,true);
  });

  test('an in-flight conflict waits for final IME input before merging and saving',async t=>{
   let release;const gate=new Promise(resolve=>release=resolve),writes=[];
   const remote={...initial,revision:2,content:'甲段。\n\n乙段新。'};
   const {sync}=setup(t,{read:async()=>remote,write:async(value,base)=>{writes.push(value.content);if(base.revision===1){await gate;throw Object.assign(new Error('conflict'),{code:'CONFLICT'});}return {...value,revision:3};}});
   sync.change(v=>({...v,content:'甲段改。\n\n乙段。'}));const saving=sync.flush();
   sync.composition(true);sync.change(v=>({...v,content:'甲段改写zhong。\n\n乙段。'}));release();await saving;
   assert.equal(sync.state.base.revision,1);assert.equal(sync.state.value.content,'甲段改写zhong。\n\n乙段。');assert.equal(writes.length,1);
   sync.change(v=>({...v,content:'甲段改写中文。\n\n乙段。'}));sync.composition(false);await sync.flush();
   assert.equal(sync.state.value.content,'甲段改写中文。\n\n乙段新。');assert.equal(sync.state.base.revision,3);
   assert.deepEqual(writes,['甲段改。\n\n乙段。','甲段改写中文。\n\n乙段新。']);
  });

  test('remote deletion never destroys an unsaved local draft',async t=>{
   const s=setup(t);s.sync.change(v=>({...v,content:'还在写'}));s.set({...initial,revision:2,deleted:true});await s.sync.flush();assert.equal(s.sync.state.phase,'conflict');assert.equal(s.sync.state.value.content,'还在写');
  });
}

// client drafts
{
  const storage = () => {
    const data = new Map();
    return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) };
  };

  test('draft survives reopening with its original CAS base, even after server changes', () => {
    const cache = storage(), key = draftKey('session-a', 'book:chapter:one');
    const base = { revision: 1, contentHash: 'one', content: '原文' };
    persistDraft(cache, key, { base, value: { ...base, content: '未保存的合并内容' } });
    const restored = restoreDraft(cache, key, { revision: 2, content: '其他会话的新正文' });
    assert.equal(restored.base.revision, 1);
    assert.equal(restored.value.content, '未保存的合并内容');
    assert.equal(changed(restored), true);
  });
}

// manuscript clipboard
{
  test('copied text cannot become executable HTML in the destination', () => {
    const text='<img src=x onerror="alert(1)"><script>bad()</script>';
    const result=manuscriptClipboard(text);
    assert.equal(result.plain,text);
    assert.ok(!result.html.includes('<img'));
    assert.ok(!result.html.includes('<script'));
  });
}

// manuscript selection
{
  test('a selection stays attached to its prose when preceding text is inserted or removed', () => {
    const before = '她收起信。\n\n门外有人敲门。', prefix = '雨停了。\n\n';
    const selection = {start: before.indexOf('门外'), end: before.length, direction: 'backward'};
    const moved = mapSelection(before, prefix + before, selection);
    assert.deepEqual(moved, {...selection, start: selection.start + prefix.length, end: selection.end + prefix.length});
    assert.equal((prefix + before).slice(moved.start, moved.end), before.slice(selection.start, selection.end));
    assert.deepEqual(mapSelection(prefix + before, before, moved), selection);
  });
}
