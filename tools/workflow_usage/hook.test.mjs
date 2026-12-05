import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { handleHook, parsePayload } from './hook.mjs';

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

const run = (f, input, env = {}) => handleHook({ input, env: { CLAUDE_PROJECT_DIR: f.project, ...env }, transcriptDir: f.projects });

test('writes one counters-only record with hook metadata, idempotently', async t => {
  const f = await fixture(t);
  const now = () => new Date('2026-12-05T10:00:00Z');
  const first = await handleHook({ input: f.payload(), env: { CLAUDE_PROJECT_DIR: f.project, RFS_WORKFLOW_ID: 'wf-96' }, transcriptDir: f.projects, now });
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
  assert.equal((await run(f, f.payload({ agent_type: 'rfs-reviewer', hook_event_name: 'Stop' }))).status, 'skipped');
  assert.equal((await run(f, f.payload({ agent_type: 'rfs-reviewer' }), { RFS_TOKEN_HOOK: '1' })).status, 'skipped');
  assert.equal((await run(f, 'not json', { RFS_TOKEN_HOOK: '1' })).status, 'skipped');
  await assert.rejects(stat(f.store));
});

test('validates the payload', () => {
  assert.throws(() => parsePayload('{'), /not valid JSON/);
  assert.throws(() => parsePayload('[]'), /not an object/);
  assert.throws(() => parsePayload(JSON.stringify({ hook_event_name: 'SubagentStop', session_id: 'x' })), /session_id/);
  assert.equal(parsePayload(JSON.stringify({ hook_event_name: 'Stop' })), null);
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

function child(args, input, env = {}) {
  return new Promise(resolve => {
    const proc = spawn(process.execPath, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'], timeout: 30000 });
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
