import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { handleHook, parsePayload } from './hook.mjs';
import { analyseRecord, buildBrief, launchAnalyst } from './analyst.mjs';

const hook = fileURLToPath(new URL('./hook.mjs', import.meta.url));
const capture = fileURLToPath(new URL('./capture.mjs', import.meta.url));
const session = '00000000-0000-7000-a000-000000000001';
const agent = 'a1b2c3d4e5';
const secret = 'SYNTHETIC_PRIVATE_HOOK_ZQ';
const usage = (input, write, read, output) => ({
  input_tokens: input, cache_creation_input_tokens: write, cache_read_input_tokens: read, output_tokens: output,
  output_tokens_details: { thinking_tokens: 1 },
});
const line = (second, request, u) => ({
  type: 'assistant', effort: 'medium', timestamp: '2026-11-19T15:00:' + String(second).padStart(2, '0') + '.000Z', sessionId: session, requestId: request,
  message: { id: 'msg_' + request, model: 'claude-sonnet-5-5', content: [{ type: 'text', text: secret }], usage: u },
});
const text = lines => lines.map(item => JSON.stringify(item)).join('\n');

async function fixture(t, { agentType = 'rfs-engineer', agentLines } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'hook-usage-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const projects = join(dir, 'projects');
  const sub = join(projects, '-proj', session, 'subagents');
  await mkdir(sub, { recursive: true });
  await writeFile(join(projects, '-proj', session + '.jsonl'), text([line(1, 'root1', usage(10, 0, 90, 5))]));
  const transcript = join(sub, 'agent-' + agent + '.jsonl');
  await writeFile(transcript, text(agentLines ?? [line(2, 'a1', usage(10, 20, 0, 100)), line(3, 'a2', usage(5, 0, 55, 200))]));
  await writeFile(join(sub, 'agent-' + agent + '.meta.json'), JSON.stringify({ agentType, prompt: secret }));
  const project = join(dir, 'project');
  await mkdir(project);
  const payload = (extra = {}) => JSON.stringify({
    session_id: session, agent_id: agent, agent_type: agentType, agent_transcript_path: transcript, cwd: project,
    hook_event_name: 'SubagentStop', last_assistant_message: secret, ...extra,
  });
  return { dir, projects, project, transcript, payload, store: join(project, '.workflow-usage') };
}

const run = (f, input, env = {}) => handleHook({ input, env: { CLAUDE_PROJECT_DIR: f.project, ...env }, transcriptDir: f.projects, launch: async () => ({}) });

test('writes one counters-only record with hook metadata, idempotently', async t => {
  const f = await fixture(t);
  const now = () => new Date('2026-12-05T10:00:00Z');
  const first = await handleHook({ input: f.payload(), env: { CLAUDE_PROJECT_DIR: f.project, RFS_WORKFLOW_ID: 'wf-96' }, transcriptDir: f.projects, now, launch: async () => ({}) });
  assert.equal(first.status, 'written');
  assert.equal(first.path, join(f.store, 'runs', session, agent + '.json'));
  const raw = await readFile(first.path, 'utf8');
  assert.ok(!raw.includes(secret));
  const record = JSON.parse(raw);
  assert.equal(record.kind, 'subagent_run');
  assert.equal(record.role, 'engineer');
  assert.equal(record.response_count, 2);
  assert.deepEqual(record.hook, { event: 'SubagentStop', agent_type: 'rfs-engineer', captured_at: '2026-12-05T10:00:00.000Z', workflow_id: 'wf-96' });
  assert.equal((await run(f, f.payload())).status, 'exists');
  assert.equal(await readFile(first.path, 'utf8'), raw);
  assert.deepEqual(await readdir(join(f.store, 'runs', session)), [agent + '.json']);
});

test('skips other events, other agents and the recursion guard', async t => {
  const f = await fixture(t, { agentType: 'Explore' });
  assert.equal((await run(f, f.payload())).status, 'skipped');
  for (const type of ['claude-code-guide', 'rfs-token-analyst']) assert.equal((await run(f, f.payload({ agent_type: type }))).status, 'skipped');
  assert.equal((await run(f, f.payload({ agent_type: 'rfs-reviewer', hook_event_name: 'PreToolUse' }))).status, 'skipped');
  assert.equal((await run(f, f.payload({ agent_type: 'rfs-reviewer' }), { RFS_TOKEN_HOOK: '1' })).status, 'skipped');
  assert.equal((await run(f, 'not json', { RFS_TOKEN_HOOK: '1' })).status, 'skipped');
  await assert.rejects(stat(f.store));
});

test('validates the payload', () => {
  assert.throws(() => parsePayload('{'), /not valid JSON/);
  assert.throws(() => parsePayload('[]'), /not an object/);
  assert.throws(() => parsePayload(JSON.stringify({ hook_event_name: 'SubagentStop', session_id: 'x' })), /session_id/);
  assert.equal(parsePayload(JSON.stringify({ hook_event_name: 'PreToolUse' })), null);
  assert.throws(() => parsePayload(JSON.stringify({ hook_event_name: 'Stop', session_id: session, cwd: '/x' })), /transcript_path/);
});

test('missing transcript and path escapes log an error and write no record', async t => {
  const f = await fixture(t, { agentType: 'rfs-reviewer' });
  await rm(f.transcript);
  await assert.rejects(run(f, f.payload()), /missing or unreadable/);
  const outside = join(f.dir, 'agent-' + agent + '.jsonl');
  await writeFile(outside, text([line(2, 'a1', usage(1, 0, 0, 1))]));
  await assert.rejects(run(f, f.payload({ agent_transcript_path: outside })), /outside the project transcript directory/);
  await assert.rejects(run(f, f.payload({ agent_transcript_path: join(f.projects, '..', 'x', 'agent-' + agent + '.jsonl') })), /outside/);
  const sub = join(f.projects, '-proj', session, 'subagents');
  await rm(f.transcript, { force: true });
  await symlink(outside, f.transcript);
  await assert.rejects(run(f, f.payload()), /outside the project transcript directory/);
  const errors = (await readFile(join(f.store, 'hook-errors.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(errors.length, 4);
  assert.ok(errors.every(entry => entry.agent_id === agent && !JSON.stringify(entry).includes(secret)));
  await assert.rejects(stat(join(f.store, 'runs')));
  assert.ok(sub);
});

test('an empty-usage transcript is an error, never an empty record', async t => {
  const f = await fixture(t, { agentLines: [{ type: 'user', message: { content: secret } }] });
  await assert.rejects(run(f, f.payload()), /could not derive usage counters/);
  await assert.rejects(stat(join(f.store, 'runs')));
});

// Children never inherit RFS_* or CLAUDE_PROJECT_DIR; the analyst is off unless a test overrides it (undefined deletes a key).
// PATH starts with a shim directory whose `claude` records any call, so no test can reach a real claude.
let shimDir;
async function shim() {
  if (!shimDir) {
    shimDir = await mkdtemp(join(tmpdir(), 'hook-claude-shim-'));
    await writeFile(join(shimDir, 'claude'), '#!/bin/sh\necho called >> "' + join(shimDir, 'called') + '"\nexit 1\n', { mode: 0o755 });
    process.on('exit', () => { try { rmSync(shimDir, { recursive: true, force: true }); } catch { /* best effort */ } });
  }
  return shimDir;
}
async function child(args, input, env = {}) {
  const base = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('RFS_') && key !== 'CLAUDE_PROJECT_DIR'));
  const merged = { ...base, PATH: (await shim()) + ':' + (process.env.PATH ?? ''), RFS_TOKEN_ANALYST: 'off', ...env };
  for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key];
  return new Promise(resolve => {
    const proc = spawn(process.execPath, args, { env: merged, stdio: ['pipe', 'pipe', 'pipe'], timeout: 30000 });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', chunk => { stdout += chunk; });
    proc.stderr.on('data', chunk => { stderr += chunk; });
    proc.on('close', code => resolve({ code, stdout, stderr }));
    proc.stdin.end(input);
  });
}

test('child process: reads stdin, exits 0 on success and skip, 1 with one stderr line on failure', async t => {
  const f = await fixture(t);
  const env = { CLAUDE_PROJECT_DIR: f.project, CLAUDE_CONFIG_DIR: join(f.dir) };
  const ok = await child([hook], f.payload(), env);
  assert.equal(ok.code, 0);
  assert.equal(ok.stdout, '');
  assert.equal(JSON.parse(await readFile(join(f.store, 'runs', session, agent + '.json'), 'utf8')).role, 'engineer');
  assert.equal((await child([hook], f.payload({ agent_type: 'Explore' }), env)).code, 0);
  assert.equal((await child([hook], 'garbage', { ...env, RFS_TOKEN_HOOK: '1' })).code, 0);
  const bad = await child([hook], f.payload({ agent_id: 'other1', agent_transcript_path: join(f.projects, '-proj', session, 'subagents', 'agent-other1.jsonl') }), env);
  assert.equal(bad.code, 1);
  assert.equal(bad.stdout, '');
  assert.equal(bad.stderr.trim().split('\n').length, 1);
  assert.ok(!bad.stderr.includes(secret) && !/\n\s+at /.test(bad.stderr));
  const junk = await child([hook], 'garbage', env);
  assert.equal(junk.code, 1);
  assert.equal(junk.stderr.trim().split('\n').length, 1);
});

test('capture.mjs recovers stale locks but not live ones', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hook-lock-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = join(dir, 'store');
  const projects = join(dir, 'projects', '-p');
  await mkdir(store);
  await mkdir(projects, { recursive: true });
  await writeFile(join(projects, session + '.jsonl'), text([line(1, 'root1', usage(10, 0, 90, 5))]));
  const args = (id, day = 19) => [capture, '--session', session, '--since', '2026-11-' + day + 'T00:00:00Z', '--until', '2026-11-' + (day + 1) + 'T00:00:00Z',
    '--run-id', id, '--category', 'implementation', '--label', 'lock test', '--scope', 'full', '--state', 'closed',
    '--transcript-dir', join(dir, 'projects'), '--store', store];
  const lock = join(store, '.usage-capture.lock');

  await writeFile(lock, String(process.pid));
  const live = await child(args('live'), '');
  assert.equal(live.code, 1);
  assert.match(live.stderr, /locked/);
  assert.equal(await readFile(lock, 'utf8'), String(process.pid));

  const old = new Date(Date.now() - 11 * 60 * 1000);
  await utimes(lock, old, old);
  const aged = await child(args('aged', 19), '');
  assert.equal(aged.code, 0, aged.stderr);
  await assert.rejects(stat(lock));

  const dead = await child(['-e', 'process.stdout.write(String(process.pid))'], '');
  await writeFile(lock, dead.stdout);
  const gone = await child(args('gone', 20), '');
  assert.equal(gone.code, 0, gone.stderr);
  await assert.rejects(stat(lock));
  assert.deepEqual((await readdir(store)).filter(name => name.includes('.stale-')), []);
});

// ---- Step 2b: Stop (coordinator) records and the background analyst ----

const rootFile = f => join(f.projects, '-proj', session + '.jsonl');
const stop = (f, extra = {}) => JSON.stringify({
  session_id: session, transcript_path: rootFile(f), cwd: f.project, hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: secret, ...extra,
});
const at = iso => () => new Date(iso);
const runStop = (f, iso, launch = async () => ({}), env = {}) => handleHook({
  input: stop(f), env: { CLAUDE_PROJECT_DIR: f.project, ...env }, transcriptDir: f.projects, now: at(iso), launch,
});

test('Stop records each coordinator turn over its own window, idempotently', async t => {
  const f = await fixture(t);
  const launches = [];
  const launch = async args => { launches.push(args.recordPath); };
  const first = await runStop(f, '2026-11-19T15:00:30Z', launch, { RFS_WORKFLOW_ID: 'wf-96' });
  assert.equal(first.status, 'written');
  assert.equal(first.path, join(f.store, 'runs', session, 'coordinator-0001.json'));
  const raw = await readFile(first.path, 'utf8');
  assert.ok(!raw.includes(secret));
  const record = JSON.parse(raw);
  assert.equal(record.kind, 'coordinator_turn');
  assert.equal(record.role, 'coordinator');
  assert.equal(record.response_count, 1);
  assert.equal(record.hook.workflow_id, 'wf-96');
  assert.equal(record.metrics.root_tool_calls, null);
  assert.equal(record.metrics.share_of_workflow_input, 0.5263);
  assert.deepEqual(record.gates.find(g => g.id === 'coordinator_root_tool_calls').status, 'unknown');
  assert.equal(record.cost.estimate !== null, true);
  assert.deepEqual(launches, [first.path]);

  // No new usage since the previous record: nothing is written and nothing is launched.
  assert.equal((await runStop(f, '2026-11-19T15:00:40Z', launch)).status, 'skipped');
  assert.deepEqual(launches, [first.path]);

  // A later root response is recorded in its own window only.
  await writeFile(rootFile(f), text([line(1, 'root1', usage(10, 0, 90, 5)), line(45, 'root2', usage(20, 0, 200, 7))]));
  const second = await runStop(f, '2026-11-19T15:00:50Z', launch);
  assert.equal(second.path, join(f.store, 'runs', session, 'coordinator-0002.json'));
  const next = JSON.parse(await readFile(second.path, 'utf8'));
  assert.equal(next.response_count, 1);
  assert.equal(next.totals.input_tokens, 220);
  assert.equal(next.window.start, '2026-11-19T15:00:30.000Z');
  assert.equal(JSON.parse(await readFile(first.path, 'utf8')).totals.input_tokens, 100);
  assert.deepEqual(launches.length, 2);
});

test('Stop reads the workflow id from current-workflow and ignores invalid values', async t => {
  const f = await fixture(t);
  await mkdir(f.store, { recursive: true });
  await writeFile(join(f.store, 'current-workflow'), 'wf-file_1\nignored\n');
  const one = await runStop(f, '2026-11-19T15:00:30Z');
  assert.equal(JSON.parse(await readFile(one.path, 'utf8')).hook.workflow_id, 'wf-file_1');
  await writeFile(rootFile(f), text([line(1, 'r1', usage(10, 0, 90, 5)), line(45, 'r2', usage(1, 0, 1, 1))]));
  await writeFile(join(f.store, 'current-workflow'), '../../etc\n');
  const two = await runStop(f, '2026-11-19T15:00:50Z', async () => ({}), { RFS_WORKFLOW_ID: 'Bad Id' });
  assert.equal(JSON.parse(await readFile(two.path, 'utf8')).hook.workflow_id, undefined);
});

test('Stop validates the transcript path and logs failures', async t => {
  const f = await fixture(t);
  const outside = join(f.dir, session + '.jsonl');
  await writeFile(outside, text([line(1, 'r', usage(1, 0, 0, 1))]));
  await assert.rejects(runStopWith(f, outside), /outside the project transcript directory/);
  await assert.rejects(runStopWith(f, join(f.projects, '-proj', session + '-x.jsonl')), /outside/);
  await assert.rejects(runStopWith(f, join(f.projects, '-proj', session + '.jsonl') + '.missing', session), /outside/);
  const errors = (await readFile(join(f.store, 'hook-errors.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(errors.every(e => e.event === 'Stop' && !JSON.stringify(e).includes(secret)));
  assert.equal((await run(f, stop(f), { RFS_TOKEN_HOOK: '1' })).status, 'skipped');
  await assert.rejects(stat(join(f.store, 'runs')));
});
function runStopWith(f, transcript) {
  return handleHook({ input: stop(f, { transcript_path: transcript }), env: { CLAUDE_PROJECT_DIR: f.project }, transcriptDir: f.projects, launch: async () => ({}) });
}

test('a Stop with an empty transcript writes no record', async t => {
  const f = await fixture(t);
  await writeFile(rootFile(f), text([{ type: 'user', message: { content: secret } }]));
  assert.equal((await runStop(f, '2026-11-19T15:00:30Z')).status, 'skipped');
  await assert.rejects(stat(join(f.store, 'runs')));
});

test('the brief is built from counters only', () => {
  const brief = buildBrief({
    kind: 'subagent_run', role: 'engineer', profile: 'rfs-engineer', coverage: 'observed', response_count: 2, models: ['claude-sonnet-5-5'],
    totals: { input_tokens: 5, total_tokens: 9, prompt: secret }, metrics: { response_count: 2, extra: secret },
    thread_id: secret, last_assistant_message: secret, path: '/home/user/x', cost: { estimate: 0.5, label: secret },
    gates: [{ id: 'g1', metric: 'response_count', op: 'max', threshold: 8, value: 2, status: 'pass', evidence: secret }],
  });
  assert.ok(!brief.includes(secret) && !brief.includes('/home/user'));
  assert.match(brief, /"input_tokens": 5/);
  assert.match(brief, /"status": "pass"/);
});

const fakeClaude = async (dir, body) => {
  const bin = join(dir, 'fake-claude.mjs');
  await writeFile(bin, '#!/usr/bin/env node\n' + body, { mode: 0o755 });
  return bin;
};
const okBody = `
import { writeFileSync, appendFileSync } from 'node:fs';
let input = ''; process.stdin.on('data', c => { input += c; });
process.stdin.on('end', () => {
  appendFileSync(process.env.FAKE_LOG, JSON.stringify({ args: process.argv.slice(2), hook: process.env.RFS_TOKEN_HOOK, input }) + '\\n');
  process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: 'Review: no supported opportunity.', num_turns: 1, duration_ms: 5,
    usage: { input_tokens: 11, cache_creation_input_tokens: 0, cache_read_input_tokens: 3, output_tokens: 7 } }));
});`;

async function storedRecord(t) {
  const f = await fixture(t);
  const { path } = await runStop(f, '2026-11-19T15:00:30Z');
  return { f, path };
}

test('analyst runs the headless command with the guard env, saves the review once, and skips repeats', async t => {
  const { f, path } = await storedRecord(t);
  const log = join(f.dir, 'fake.log');
  const env = { RFS_CLAUDE_BIN: await fakeClaude(f.dir, okBody), FAKE_LOG: log, PATH: process.env.PATH };
  const done = await analyseRecord({ recordPath: path, storeDir: f.store, projectDir: f.project, env });
  assert.equal(done.status, 'written');
  assert.equal(done.path, join(f.store, 'analyst', session, 'coordinator-0001.json'));
  const saved = JSON.parse(await readFile(done.path, 'utf8'));
  assert.equal(saved.source_record_id, session + '/coordinator-0001');
  assert.equal(saved.review, 'Review: no supported opportunity.');
  assert.equal(saved.analyst_usage.input_tokens, 11);
  assert.equal(saved.analyst_usage.output_tokens, 7);
  const call = JSON.parse((await readFile(log, 'utf8')).trim());
  assert.deepEqual(call.args, ['-p', '--agent', 'rfs-token-analyst', '--output-format', 'json', '--no-session-persistence']);
  assert.equal(call.hook, '1');
  assert.ok(!call.input.includes(secret) && !call.input.includes(f.dir));
  assert.equal((await analyseRecord({ recordPath: path, storeDir: f.store, projectDir: f.project, env })).status, 'exists');
  assert.equal((await readFile(log, 'utf8')).trim().split('\n').length, 1);
});

test('analyst switches and the recursion guard disable launches', async t => {
  const { f, path } = await storedRecord(t);
  const spawned = [];
  const spawnFn = (...args) => { spawned.push(args); return { on() {}, unref() {} }; };
  const base = { recordPath: path, storeDir: f.store, projectDir: f.project, spawnFn };
  assert.equal((await launchAnalyst({ ...base, env: { RFS_TOKEN_ANALYST: 'off' } })).status, 'disabled');
  assert.equal((await launchAnalyst({ ...base, env: { RFS_TOKEN_HOOK: '1' } })).status, 'disabled');
  await writeFile(join(f.store, 'analyst-off'), '');
  assert.equal((await launchAnalyst({ ...base, env: {} })).status, 'disabled');
  assert.equal((await analyseRecord({ recordPath: path, storeDir: f.store, env: {} })).status, 'disabled');
  assert.equal(spawned.length, 0);
  await rm(join(f.store, 'analyst-off'));
  assert.equal((await launchAnalyst({ ...base, env: {} })).status, 'launched');
  assert.equal(spawned[0][2].detached, true);
  assert.equal(spawned[0][2].stdio, 'ignore');
  await assert.rejects(stat(join(f.store, 'analyst')));
});

test('analyst failures are logged, never block, and can be retried', async t => {
  const { f, path } = await storedRecord(t);
  const bad = await fakeClaude(f.dir, 'process.stdin.resume(); process.stdin.on("end", () => { process.stdout.write("not json"); });');
  const env = { RFS_CLAUDE_BIN: bad, PATH: process.env.PATH };
  await assert.rejects(analyseRecord({ recordPath: path, storeDir: f.store, projectDir: f.project, env }), /not JSON/);
  await assert.rejects(analyseRecord({ recordPath: path, storeDir: f.store, projectDir: f.project, env: { ...env, RFS_CLAUDE_BIN: join(f.dir, 'missing') } }), /could not start/);
  const errors = (await readFile(join(f.store, 'hook-errors.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(errors.length, 2);
  assert.ok(errors.every(e => e.event === 'AnalystLaunch' && !JSON.stringify(e).includes(secret)));
  await assert.rejects(stat(join(f.store, 'analyst', session, 'coordinator-0001.json')));
  const log = join(f.dir, 'retry.log');
  const good = await analyseRecord({ recordPath: path, storeDir: f.store, projectDir: f.project,
    env: { RFS_CLAUDE_BIN: await fakeClaude(f.dir, okBody), FAKE_LOG: log, PATH: process.env.PATH } });
  assert.equal(good.status, 'written');
  await assert.rejects(analyseRecord({ recordPath: join(f.dir, 'x.json'), storeDir: f.store, env }), /outside the run store/);
});

test('child process: Stop records, then the detached analyst writes its review while the hook exits fast', async t => {
  const f = await fixture(t);
  const log = join(f.dir, 'child.log');
  const env = { CLAUDE_PROJECT_DIR: f.project, CLAUDE_CONFIG_DIR: f.dir, RFS_CLAUDE_BIN: await fakeClaude(f.dir, okBody), FAKE_LOG: log, RFS_TOKEN_ANALYST: undefined };
  const started = Date.now();
  const result = await child([hook], stop(f), env);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, '');
  assert.ok(Date.now() - started < 10000);
  const review = join(f.store, 'analyst', session, 'coordinator-0001.json');
  for (let i = 0; i < 100; i++) {
    try { await stat(review); break; } catch { await new Promise(r => setTimeout(r, 100)); }
  }
  assert.equal(JSON.parse(await readFile(review, 'utf8')).source_record_id, session + '/coordinator-0001');
  const off = await child([hook], stop(f), { ...env, RFS_TOKEN_HOOK: '1' });
  assert.equal(off.code, 0);
});

test('guard: children drop inherited RFS_* variables and cannot reach a real claude', async t => {
  const f = await fixture(t);
  process.env.RFS_GUARD_PROBE = 'x';
  process.env.RFS_TOKEN_HOOK = '1';
  t.after(() => { delete process.env.RFS_GUARD_PROBE; delete process.env.RFS_TOKEN_HOOK; });
  const probe = await child(['-e', 'process.stdout.write(JSON.stringify([process.env.RFS_GUARD_PROBE ?? null, process.env.RFS_TOKEN_HOOK ?? null, process.env.RFS_TOKEN_ANALYST, process.env.PATH.split(":")[0]]))'], '');
  assert.deepEqual(JSON.parse(probe.stdout), [null, null, 'off', await shim()]);
  const env = { CLAUDE_PROJECT_DIR: f.project, CLAUDE_CONFIG_DIR: f.dir };
  assert.equal((await child([hook], f.payload(), env)).code, 0);
  assert.equal((await child([hook], stop(f), env)).code, 0);
  await assert.rejects(stat(join(await shim(), 'called')));
});

test('a missing coordinator state is rebuilt from stored records', async t => {
  const f = await fixture(t);
  const first = await runStop(f, '2026-11-19T15:00:30Z');
  await rm(join(f.store, 'runs', session, 'coordinator-state.json'));
  await writeFile(rootFile(f), text([line(1, 'root1', usage(10, 0, 90, 5)), line(45, 'root2', usage(20, 0, 200, 7))]));
  const second = await runStop(f, '2026-11-19T15:00:50Z');
  assert.equal(second.status, 'written');
  assert.equal(second.path, join(f.store, 'runs', session, 'coordinator-0002.json'));
  const next = JSON.parse(await readFile(second.path, 'utf8'));
  assert.equal(next.window.start, '2026-11-19T15:00:30.000Z');
  assert.equal(next.totals.input_tokens, 220);
  assert.ok(first.path);
  // A state that is behind the stored records is also corrected.
  await writeFile(join(f.store, 'runs', session, 'coordinator-state.json'), JSON.stringify({ last_until: '2026-11-19T15:00:30.000Z', sequence: 1 }));
  await writeFile(rootFile(f), text([line(1, 'root1', usage(10, 0, 90, 5)), line(45, 'root2', usage(20, 0, 200, 7)), line(55, 'root3', usage(3, 0, 3, 3))]));
  const third = await runStop(f, '2026-11-19T15:01:00Z');
  assert.equal(third.path, join(f.store, 'runs', session, 'coordinator-0003.json'));
  assert.equal(JSON.parse(await readFile(third.path, 'utf8')).totals.input_tokens, 6);
});

test('the coordinator root-share gate is unknown on a turn while the share stays a metric', async t => {
  const f = await fixture(t);
  const { path } = await runStop(f, '2026-11-19T15:00:30Z');
  const record = JSON.parse(await readFile(path, 'utf8'));
  const gate = record.gates.find(g => g.id === 'coordinator_root_share');
  assert.equal(gate.status, 'unknown');
  assert.equal(gate.value, null);
  assert.equal(gate.threshold, 0.5);
  assert.match(gate.evidence, /workflow-level gate; judged on the workflow aggregate/i);
  assert.equal(record.metrics.share_of_workflow_input, 0.5263);
  assert.ok(!record.fixes.some(fix => fix.gate === 'coordinator_root_share'));
});

test('the analyst timeout kills the whole process group, including grandchildren', { skip: process.platform === 'win32' }, async t => {
  const { f, path } = await storedRecord(t);
  const pidFile = join(f.dir, 'grandchild.pid');
  const body = `
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'inherit', 'ignore'] });
writeFileSync(process.env.FAKE_PID, String(g.pid));
setInterval(() => {}, 1000);`;
  const env = { RFS_CLAUDE_BIN: await fakeClaude(f.dir, body), FAKE_PID: pidFile, PATH: process.env.PATH };
  const started = Date.now();
  await assert.rejects(analyseRecord({ recordPath: path, storeDir: f.store, projectDir: f.project, env, timeoutMs: 600 }), /timed out/);
  assert.ok(Date.now() - started < 10000);
  const pid = Number(await readFile(pidFile, 'utf8'));
  let alive = true;
  for (let i = 0; i < 50 && alive; i++) {
    try { process.kill(pid, 0); await new Promise(r => setTimeout(r, 100)); } catch { alive = false; }
  }
  assert.equal(alive, false);
  const errors = (await readFile(join(f.store, 'hook-errors.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(errors.some(e => e.event === 'AnalystLaunch' && /timed out/.test(e.reason)));
  await assert.rejects(stat(join(f.store, 'analyst', session, 'coordinator-0001.claim')));
});
