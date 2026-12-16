// Real Pi, isolated home and a loopback OpenAI-compatible provider; no production credentials or sessions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { once } from 'node:events';

registerHooks({ resolve(specifier, context, next) {
 try { return next(specifier, context); } catch (error) {
  if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) return next(specifier + '.ts', context);
  throw error;
 }
}});
const { roleLaunchEnv } = await import('./launch-options.ts');

for (const scenario of [
 { name: 'threshold follows model switches', windows: [64000, 128000], trigger: 10000, keep: 100, below: 9000, above: 11000, compacts: true },
 // A small context with Pi's default retention cannot discard enough history to compact.
 { name: 'default retention prevents the small-window probe from compacting', windows: [8000, 16000], trigger: 1000, keep: 20000, below: 100, above: 2000, compacts: false },
 { name: 'small-window probe compacts with reduced retention', windows: [8000, 16000], trigger: 1000, keep: 100, below: 100, above: 2000, compacts: true },
]) test(`installed Pi: ${scenario.name}`, { timeout: 30000 }, async () => {
 const root = await mkdtemp('/var/tmp/role-pi-compaction-');
 const previous = { PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR, PASEO_HOME: process.env.PASEO_HOME };
 const server = createServer();
 let child;
 try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const piHome = join(root, 'pi');
  await mkdir(piHome);
  process.env.PI_CODING_AGENT_DIR = piHome;
  process.env.PASEO_HOME = root;
  const models = scenario.windows.map((contextWindow, i) => ({ id: `model-${i}`, contextWindow, maxTokens: 512, input: ['text'], reasoning: false, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }));
  await writeFile(join(piHome, 'models.json'), JSON.stringify({ providers: { mock: { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions', apiKey: 'test', models } } }));
  await writeFile(join(piHome, 'settings.json'), JSON.stringify({ compaction: { enabled: true, keepRecentTokens: scenario.keep } }));
  let usage = 0;
  const requests = [];
  server.on('request', async (req, res) => {
   let body = ''; for await (const chunk of req) body += chunk;
   const request = JSON.parse(body); requests.push(request);
   res.writeHead(200, { 'Content-Type': 'text/event-stream' });
   const chunk = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
   chunk({ id: 'test', object: 'chat.completion.chunk', created: 1, model: request.model, choices: [{ index: 0, delta: { role: 'assistant', content: 'A concise response.' }, finish_reason: null }] });
   chunk({ id: 'test', object: 'chat.completion.chunk', created: 1, model: request.model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
   chunk({ id: 'test', object: 'chat.completion.chunk', created: 1, model: request.model, choices: [], usage: { prompt_tokens: usage, completion_tokens: 5, total_tokens: usage + 5 } });
   res.end('data: [DONE]\n\n');
  });
  const role = { model: 'mock/model-0', compaction: { triggerTokens: scenario.trigger, contextWindowTokens: scenario.windows[0] }, promptCacheRetention: null, delegation: { enabled: false } };
  const env = await roleLaunchEnv(role, 'pi', role.model);
  child = spawn('pi', ['--mode', 'rpc', '--no-session', '--provider', 'mock', '--model', 'model-0', '--no-tools', '--no-extensions', '--no-mcp', '--no-skills', '--no-prompt-templates', '--no-themes', '--no-context-files', '--offline', '--system-prompt', 'Test'], { cwd: root, env: { PATH: process.env.PATH, HOME: root, ...env } });
  let stderr = ''; child.stderr.on('data', data => stderr += data);
  let buffer = ''; const records = []; const waiters = new Set();
  child.stdout.on('data', data => { buffer += data; let n; while ((n = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, n); buffer = buffer.slice(n + 1); if (line) records.push(JSON.parse(line)); } for (const wake of waiters) wake(); });
  child.on('exit', () => { for (const wake of waiters) wake(); });
  let id = 0;
  async function command(type, fields = {}, settled = false) {
   const start = records.length; const requestId = String(++id);
   child.stdin.write(JSON.stringify({ id: requestId, type, ...fields }) + '\n');
   const deadline = Date.now() + 8000;
   while (true) {
    const slice = records.slice(start); const response = slice.find(r => r.id === requestId && r.type === 'response');
    if (response && !response.success) assert.fail(JSON.stringify(response));
    if (response && (!settled || slice.some(r => r.type === 'agent_settled'))) return slice;
    if (child.exitCode !== null || Date.now() > deadline) assert.fail(`Pi failed or timed out: ${stderr}\n${JSON.stringify(slice)}`);
    await new Promise(resolve => { const timer = setTimeout(done, 100); function done() { clearTimeout(timer); waiters.delete(done); resolve(); } waiters.add(done); });
   }
  }
  async function prompt(tokens) { usage = tokens; return command('prompt', { message: 'context '.repeat(300) }, true); }
  const originalSession = (await command('get_state')).at(-1).data.sessionId;
  for (const model of ['model-0', 'model-1']) {
   if (model === 'model-1') {
    await command('set_model', { provider: 'mock', modelId: model });
    const state = (await command('get_state')).at(-1).data;
    assert.equal(state.sessionId, originalSession, 'switch keeps the existing conversation');
    assert.equal(state.model.id, model);
   }
   let events = await prompt(scenario.below);
   if (model === 'model-0') assert.equal(events.some(e => e.type === 'compaction_start'), false, `${model}: first prompt`);
   events = await prompt(scenario.below);
   assert.equal(events.some(e => e.type === 'compaction_start'), false, `${model}: below threshold`);
   events = await prompt(scenario.above);
   const end = events.find(e => e.type === 'compaction_end');
   if (scenario.compacts) {
    assert.equal(end?.reason, 'threshold', `${model}: above threshold: ${JSON.stringify(events)}`);
    assert.ok(end.result, `${model}: compaction succeeded: ${JSON.stringify(end)}`);
    assert.equal(end.result.tokensBefore, scenario.above + 5);
   } else {
    assert.equal(events.some(e => e.type === 'compaction_start'), false, `${model}: recent history retained`);
   }
   assert.equal(events.some(e => e.type === 'message_end' && e.message?.stopReason === 'error'), false, `${model}: provider error`);
   assert.ok(requests.some(r => r.model === model), `mock received ${model}`);
  }
 } finally {
  if (child) { child.stdin.end(); if (child.exitCode === null) { const exited = once(child, 'exit'); child.kill('SIGTERM'); await exited; } }
  await new Promise(resolve => server.close(resolve));
  for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  await rm(root, { recursive: true, force: true });
 }
});
