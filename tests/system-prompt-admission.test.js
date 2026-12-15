import test from 'node:test';
import assert from 'node:assert/strict';
import {Context} from '@deepseek-ai/cordis';
import Projections from '@deepseek-ai/dsh-session-projection';
import {createLiveSession, MemorySessionDataService} from '@deepseek-ai/dsh-agent-loop-testkit';
import Sessions from '@deepseek-ai/dsh-session-store';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import {registerPrompt} from '../src/modules/access/guidance/prompt.ts';

test('DSH admits, replaces and retires the writing instructions in real session events', async t => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(MemorySessionDataService);
  await ctx.plugin(Projections);
  await ctx.plugin(Sessions);
  await ctx.plugin(SystemPrompt, {includeHarnessIdentity: false, includeRuntimeContext: false});
  let enabled = true;
  let content = '第一本书的创作要求';
  const store = {dispatch(action) {
    if (action === 'guidance.get') return {enabled};
    if (action === 'binding.get') return {novelId: 'book'};
    if (action === 'preset.read') return {enabled: true, content};
    throw Error(action);
  }};
  registerPrompt(ctx, {store});
  const session = await createLiveSession(ctx, {id: 'writing-admission'});
  async function admit() {
    const assembly = await ctx.systemPrompt.assemble({session, agent: {id: session.id}});
    const updates = assembly.systemUpdates(false);
    for (const {message, intent} of updates) {
      session.append('system/message', {turn: 0, step: 0, message}, intent);
    }
    return updates.flatMap(({message}) => message.source.sections);
  }
  assert.deepEqual((await admit()).map(s => s.name), ['cuigengji:writing', 'cuigengji:preset']);
  assert.deepEqual(await admit(), []);
  content = '第二本书的创作要求';
  assert.deepEqual((await admit()).map(s => s.name), ['cuigengji:preset']);
  content = '';
  assert.deepEqual((await admit()).map(s => [s.name, s.state]), [['cuigengji:preset', 'retired']]);
  enabled = false;
  assert.deepEqual((await admit()).map(s => [s.name, s.state]), [['cuigengji:writing', 'retired']]);
  assert.deepEqual(await admit(), []);
  enabled = true;
  assert.deepEqual((await admit()).map(s => s.name), ['cuigengji:writing']);
});

test('readPromptState path, STORE_BUSY fallback and compaction rebuild all emit strictly JSON-serializable system/message events', async t => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(MemorySessionDataService);
  await ctx.plugin(Projections);
  await ctx.plugin(Sessions);
  await ctx.plugin(SystemPrompt, {includeHarnessIdentity: false, includeRuntimeContext: false});
  let state = {
    binding: {novelId: 'book-a'},
    guidanceEnabled: true,
    preset: {enabled: true, content: '保持冷静克制的叙事基调'},
  };
  let throwBusy = false;
  registerPrompt(ctx, {
    readPromptState: async () => {
      if (throwBusy) throw Object.assign(new Error('busy'), {code: 'STORE_BUSY'});
      return state;
    },
  });
  const session = await createLiveSession(ctx, {id: 'read-prompt-state-admission'});
  async function admit() {
    const assembly = await ctx.systemPrompt.assemble({session, agent: {id: session.id}});
    const updates = assembly.systemUpdates(false);
    for (const {message, intent} of updates) {
      for (const section of message.source.sections) {
        if (section.state === 'active') assert.equal(Number.isFinite(section.order), true);
      }
      session.append('system/message', {turn: 0, step: 0, message}, intent);
    }
    return updates.flatMap(({message}) => message.source.sections);
  }
  assert.deepEqual(
    (await admit()).map(s => [s.name, s.order, s.state]),
    [['cuigengji:writing', 10300, 'active'], ['cuigengji:preset', 10301, 'active']],
  );
  // Transient STORE_BUSY retires cleanly without emitting undefined order or throwing.
  throwBusy = true;
  assert.deepEqual(
    (await admit()).map(s => [s.name, s.state]),
    [['cuigengji:writing', 'retired'], ['cuigengji:preset', 'retired']],
  );
  // Recovery re-admits cleanly, then creativeMemory takeover retires preset only.
  throwBusy = false;
  assert.deepEqual(
    (await admit()).map(s => [s.name, s.order, s.state]),
    [['cuigengji:writing', 10300, 'active'], ['cuigengji:preset', 10301, 'active']],
  );
  state = {binding: {novelId: 'book-a'}, guidanceEnabled: true, preset: {enabled: false, content: ''}};
  assert.deepEqual(
    (await admit()).map(s => [s.name, s.state]),
    [['cuigengji:preset', 'retired']],
  );
  // Compaction rebuild replaces head system/message with strictly valid active sections.
  session.append('compaction/summary', {summary: 'test rebuild'});
  const rebuilt = await admit();
  assert.deepEqual(
    rebuilt.map(s => [s.name, s.order, s.state]),
    [['cuigengji:writing', 10300, 'active']],
  );
});
