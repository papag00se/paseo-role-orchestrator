// Opt-in: a real Paseo queue and installed Pi, with a loopback provider that can hold a summary open.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const checkout = process.env.PASEO_TEST_CHECKOUT;
const pi = process.env.PI_TEST_BIN;
const roleId = '827f754c-64f7-4dec-860b-269d474f71f9';
const roleLabel = 'paseo-role-orchestrator.role-id';
const parentLabel = 'paseo.parent-agent-id';
const report = 'Worker report: delivery probe';
const contract = 'Assistant Director contract: delivery probe';
const periodic = 'Periodic reminder: delivery probe';
const highUsage = 'Produce a turn with reported usage above the threshold.';
const summary = '## Goal\nVerify queued delivery.\n\n## Progress\nThe context was compacted.';

async function until(description, probe) {
 const deadline = Date.now() + 10_000;
 do {
  const result = await probe();
  if (result) return result;
  await delay(25);
 } while (Date.now() < deadline);
 assert.fail(`Timed out waiting for ${description}`);
}

const open = (relative) => import(pathToFileURL(join(checkout, relative)).href);

function mockModel() {
 const requests = [];
 let hold;
 const server = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const request = JSON.parse(body);
  const text = JSON.stringify(request.messages);
  const record = { text, aborted: false };
  requests.push(record);
  res.on('close', () => { record.aborted = !res.writableFinished; });
  // After the high-usage reply, Pi will either compact before settling or at the next prompt.
  // Hold the following request and independently verify from Pi RPC that it is the summary.
  const summaryRequest = hold && hold.highReplied && !hold.request;
  if (summaryRequest) {
   hold.request = record;
   await hold.release.promise;
  }
  if (res.destroyed) return;
  const useHigh = hold && !hold.highReplied && text.includes(highUsage);
  if (useHigh) hold.highReplied = true;
  const tokens = useHigh ? 11_000 : 300;
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const chunk = (d) => res.write(`data: ${JSON.stringify({ id: 'probe', object: 'chat.completion.chunk', created: 1, model: request.model, ...d })}\n\n`);
  chunk({ choices: [{ index: 0, delta: { role: 'assistant', content: summary }, finish_reason: null }] });
  chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
  chunk({ choices: [], usage: { prompt_tokens: tokens, completion_tokens: 10, total_tokens: tokens + 10 } });
  res.end('data: [DONE]\n\n');
 });
 return {
  server,
  requests,
  arm: () => (hold = { highReplied: false, request: null, release: Promise.withResolvers() }),
  release: () => hold?.release.resolve(),
 };
}

test('subagent report, role re-read and periodic prompt wait for real Pi compaction', {
 skip: !checkout || !pi ? 'set PASEO_TEST_CHECKOUT and PI_TEST_BIN to run the isolated daemon probe' : false,
 timeout: 60_000,
}, async (t) => {
 assert.ok(isAbsolute(checkout) && isAbsolute(pi), 'use absolute checkout and Pi paths');
 const root = await mkdtemp('/var/tmp/role-compaction-delivery-');
 const home = join(root, 'home');
 const paseoRoot = join(root, 'paseo');
 const paseoHome = join(paseoRoot, '.paseo');
 const workDir = join(root, 'work');
 const piHome = join(root, 'pi');
 const fields = { PASEO_HOME: paseoHome, HOME: home, TMPDIR: root, PI_CODING_AGENT_DIR: piHome, PASEO_SUPERVISED: '0' };
 const oldEnv = new Map(Object.keys(fields).map(key => [key, process.env[key]]));
 Object.assign(process.env, fields);
 const model = mockModel();
 const finishList = Promise.withResolvers();
 let daemon, client, tools, unload, periodicPass;
 const processes = [];
 try {
  await Promise.all([home, workDir, piHome, join(paseoHome, 'plugin-data')].map(dir => mkdir(dir, { recursive: true })));
  await new Promise((resolve, reject) => model.server.once('error', reject).listen(0, '127.0.0.1', resolve));
  await writeFile(join(piHome, 'models.json'), JSON.stringify({ providers: { mock: {
   baseUrl: `http://127.0.0.1:${model.server.address().port}/v1`, api: 'openai-completions', apiKey: 'not-a-real-key',
   models: [{ id: 'probe', contextWindow: 64_000, maxTokens: 512, input: ['text'], reasoning: false, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
  } } }));
  await writeFile(join(piHome, 'settings.json'), JSON.stringify({ compaction: { enabled: true, reserveTokens: 54_000, keepRecentTokens: 100 } }));
  await writeFile(join(paseoHome, 'plugin-data', 'role-orchestrator.json'), JSON.stringify({ version: 1, roles: [{
   id: roleId, name: 'Assistant Director', provider: 'pi', model: 'mock/probe', systemPrompt: contract,
   modeId: null, thinkingOptionId: null, delegation: { enabled: false, allowedRoleIds: [] },
   rereadAfterCompaction: true, periodicPrompt: { enabled: true, minutes: 1, prompt: periodic },
   createdAt: 'now', updatedAt: 'now',
  }] }));

  const { createTestPaseoDaemon } = await open('packages/server/src/server/test-utils/paseo-daemon.ts');
  const { DaemonClient } = await open('packages/server/src/server/test-utils/daemon-client.ts');
  const { PiRpcAgentClient } = await open('packages/server/src/server/agent/providers/pi/agent.ts');
  const { PiCliRuntime } = await open('packages/server/src/server/agent/providers/pi/cli-runtime.ts');
  const { createPaseoApi } = await open('packages/client/dist/index.js');
  const { default: pino } = await open('node_modules/pino/pino.js');
  const toolsModule = await import('./role-tools.ts');
  const rereadModule = await import('./compaction-reread.ts');
  const periodicModule = await import('./periodic-prompts.ts');
  const { installRoleTools } = toolsModule.default ?? toolsModule;
  const { installCompactionReread, REREAD_HEADER } = rereadModule.default ?? rereadModule;
  const { runPass } = periodicModule.default ?? periodicModule;
  const logger = pino({ level: 'silent' });
  const runtime = new PiCliRuntime({ logger, command: [pi, '--offline'], spawnProcess(launch) {
   const [command, ...args] = launch.argv;
   // Only mock credentials and isolated settings reach the real Pi subprocess.
   const child = spawn(command, args, { cwd: launch.cwd, env: { PATH: process.env.PATH, HOME: home, TMPDIR: root, PI_CODING_AGENT_DIR: piHome } });
   const events = [];
   createInterface({ input: child.stdout }).on('line', (line) => events.push(JSON.parse(line)));
   const trace = { pid: child.pid, events, stderr: '' };
   child.stderr.on('data', (chunk) => { trace.stderr += chunk; });
   processes.push(trace);
   return child;
  } });
  const piClient = new PiRpcAgentClient({ logger, runtime, runtimeSettings: { command: [pi], env: { PI_CODING_AGENT_DIR: piHome } } });
  // Disable the other built-ins so catalog discovery doesn't start or install their CLIs.
  const providerOverrides = Object.fromEntries(['claude', 'codex', 'copilot', 'opencode', 'omp', 'mock', 'mock-slow'].map(id => [id, { enabled: false }]));
  daemon = await createTestPaseoDaemon({ logger, paseoHomeRoot: paseoRoot, workDir, agentClients: { pi: piClient }, providerOverrides, cleanup: false });
  client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws`, appVersion: '0.22.3' });
  await client.connect();
  await client.fetchAgents({ subscribe: {} });
  const api = createPaseoApi(client);
  const parent = await client.createAgent({ cwd: workDir, provider: 'pi', model: 'mock/probe', labels: { [roleLabel]: roleId } });
  const worker = await client.createAgent({ cwd: workDir, provider: 'pi', model: 'mock/probe', title: 'Worker', labels: { [parentLabel]: parent.id } });
  const parentRef = api.agents.ref(parent.id);
  const getParent = async () => (await parentRef.refresh()).agent;
  const idle = () => until('the Assistant Director to settle', async () => (await getParent()).status === 'idle');
  const timeline = () => client.fetchAgentTimeline(parent.id, { projection: 'canonical', direction: 'tail', limit: 80 });

  const sessionId = (await getParent()).persistence.sessionId;
  const ownsSession = ({ events }) => events.some(event => event.type === 'response' && event.command === 'get_state' && event.data?.sessionId === sessionId);
  const session = await until('the Pi process for the Assistant Director', () => processes.find(ownsSession));
  const warm = async (index) => {
   const count = session.events.filter(event => event.type === 'agent_settled').length;
   await parentRef.send(`Seed turn ${index}: ${'context '.repeat(350)}`);
   await until(`seed turn ${index}`, () => session.events.filter(event => event.type === 'agent_settled').length > count);
   await idle();
  };
  await warm(1);
  await warm(2);
  await parentRef.send('/compact');
  await until('a genuine prior compaction row for the delayed turn-ended hook', async () => (await timeline()).entries.some(({ item }) => item.type === 'compaction' && item.status === 'completed' && !item.outcome));
  assert.ok(session.events.some(event => event.type === 'compaction_end' && event.result && !event.aborted));
  await warm(3);
  await warm(4);

  tools = await installRoleTools();
  tools.connect(api);
  let rereadOnTurnEnd;
  unload = installCompactionReread({ on(name, callback) {
   assert.equal(name, 'agent.turn_ended');
   rereadOnTurnEnd = callback;
   return () => undefined;
  } });
  const before = await getParent();
  const processCount = processes.filter(ownsSession).length;
  assert.equal(before.status, 'idle');
  const fixtureTime = Date.now();
  await runPass(api, fixtureTime);
  // A periodic pass can read `idle` just before another prompt starts. Delay the real list response
  // at that boundary, without changing its contents or intercepting any of the sends.
  const haveIdleList = Promise.withResolvers();
  periodicPass = runPass({ agents: { ...api.agents, list: async (...args) => {
   const snapshot = await api.agents.list(...args);
   assert.equal(snapshot.entries.find(({ agent }) => agent.id === parent.id)?.agent.status, 'idle');
   haveIdleList.resolve();
   await finishList.promise;
   return snapshot;
  } } }, fixtureTime + 60_000);
  await Promise.race([haveIdleList.promise, periodicPass.then(() => assert.fail('Periodic pass did not read an idle snapshot'))]);

  const traceStart = session.events.length;
  const gate = model.arm();
  const autoEvents = () => session.events.slice(traceStart);
  await parentRef.send(highUsage);
  const consumedHigh = () => autoEvents().some(event => event.type === 'agent_settled');
  await until('compaction to begin or the high-usage turn to settle', () => gate.request || consumedHigh());
  if (!gate.request) {
   await idle();
   await parentRef.send('Continue the original work after preflight.');
  }
  await until('Pi to start threshold compaction and the summary request to be held', () => gate.request && autoEvents().some(event => event.type === 'compaction_start' && event.reason === 'threshold'));
  assert.equal((await getParent()).status, 'running');

  const endpoint = tools.workerMcpServer(worker.id);
  const sent = await fetch(endpoint.url, {
   method: 'POST', headers: { 'content-type': 'application/json', ...endpoint.headers },
   body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'message_parent', arguments: { message: report } } }),
  }).then(response => response.json());
  assert.equal(sent.result?.isError, false, JSON.stringify(sent));
  // Deliver a delayed earlier turn-ended hook while the new compaction is in progress. It reads
  // the genuine older completion from the live canonical timeline, not the current loading row.
  await rereadOnTurnEnd({ agent: { id: parent.id } }, { paseo: api });
  finishList.resolve();
  await periodicPass;

  const queued = (await client.listAgentQueue(parent.id)).items;
  const payloads = [report, REREAD_HEADER, periodic];
  assert.ok(!gate.request.aborted, 'the held provider request was aborted before release');
  assert.equal(autoEvents().filter(event => event.type === 'compaction_start').length, 1);
  assert.ok(!autoEvents().some(event => event.type === 'compaction_end'), 'compaction ended before release');
  assert.equal(queued.length, payloads.length, JSON.stringify(queued));
  for (const [index, text] of payloads.entries()) {
   assert.equal(queued[index].state, 'queued');
   assert.ok(queued[index].text.includes(text), `queued in order: ${text}`);
  }
  assert.ok(!model.requests.slice(model.requests.indexOf(gate.request)).some(({ text }) => payloads.some(payload => text.includes(payload))), 'none of the queued text reached the model during the held summary');
  t.diagnostic('All three plugin messages are in the real Paseo queue while Pi is summarizing.');

  gate.release.resolve();
  const completion = await until('Pi to finish the held compaction', () => autoEvents().find(event => event.type === 'compaction_end'));
  assert.equal(completion.reason, 'threshold');
  assert.equal(completion.aborted, false);
  assert.ok(completion.result, JSON.stringify(completion));
  await until('the three messages to reach the model after the summary', () => {
   const afterSummary = model.requests.slice(model.requests.indexOf(gate.request) + 1);
   return [...payloads, contract].every(payload => afterSummary.some(({ text }) => text.includes(payload)));
  });
  await idle();
  assert.ok(!gate.request.aborted);
  assert.equal(autoEvents().filter(event => event.type === 'compaction_start').length, 1, 'Pi did not restart compaction');
  assert.equal(autoEvents().filter(event => event.type === 'compaction_end').length, 1);
  assert.ok(!autoEvents().some(event => event.type === 'message_end' && event.message?.stopReason === 'aborted'));
  await until('the admitted messages to leave the queue', async () => (await client.listAgentQueue(parent.id)).items.length === 0);
  assert.equal(processes.filter(ownsSession).length, processCount, 'no Pi runtime reopened');
  const after = await getParent();
  assert.equal(after.persistence.sessionId, before.persistence.sessionId);
  const entries = (await readFile(after.persistence.nativeHandle, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  const lastCompaction = entries.findLastIndex(entry => entry.type === 'compaction');
  assert.notEqual(lastCompaction, -1);
  for (const text of payloads) {
   assert.ok(entries.slice(lastCompaction + 1).some(entry => entry.message?.role === 'user' && JSON.stringify(entry.message.content).includes(text)), `persisted after the successful compaction: ${text}`);
  }
  t.diagnostic(`Pi compacted once at ${completion.result.tokensBefore} tokens without abort or runtime restart; all three messages then reached Pi and the queue drained.`);
 } catch (error) {
  t.diagnostic(JSON.stringify({ requests: model.requests.length, abortedRequests: model.requests.filter(request => request.aborted).length, processes: processes.map(({ pid, events, stderr }) => ({ pid, stderr, events: events.filter(event => event.type.startsWith('compaction') || event.error || event.command === 'abort').map(({ type, command, reason, aborted, error, result }) => ({ type, command, reason, aborted, error, tokensBefore: result?.tokensBefore })) })) }));
  throw error;
 } finally {
  model.release();
  finishList.resolve();
  await periodicPass?.catch(() => undefined);
  unload?.();
  await tools?.close();
  await client?.close();
  await daemon?.close();
  model.server.closeAllConnections();
  await new Promise(resolve => model.server.close(resolve));
  for (const [key, value] of oldEnv) {
   if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  await rm(root, { recursive: true, force: true });
 }
});
