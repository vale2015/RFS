import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { captureRun, estimateCost, evaluateGates, loadGates, proposeFixes, roleForProfile } from './run.mjs';

const cli = fileURLToPath(new URL('./run.mjs', import.meta.url));
const exec = promisify(execFile);
const session = '00000000-0000-7000-a000-000000000001';
const agent = 'a1b2c3d4e5';
const secret = 'SYNTHETIC_PRIVATE_RUN_ZQ';
const usage = (input, write, read, output) => ({
  input_tokens: input, cache_creation_input_tokens: write, cache_read_input_tokens: read, output_tokens: output,
  output_tokens_details: { thinking_tokens: Math.min(1, output) },
});
const line = (sid, request, second, u, model = 'claude-sonnet-5-5') => ({
  type: 'assistant', effort: 'medium', timestamp: '2026-11-19T15:00:' + String(second).padStart(2, '0') + '.000Z', sessionId: sid, requestId: request,
  message: { id: 'msg_' + request, model, content: [{ type: 'text', text: secret }], usage: u },
});

async function fixture(t, { agentLines, rootLines, meta = { agentType: 'rfs-backlog-handoff' }, skipAgent = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'run-usage-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const project = join(dir, 'projects', 'c--private-project');
  await mkdir(join(project, session, 'subagents'), { recursive: true });
  const text = lines => lines.map(item => JSON.stringify(item)).join('\n');
  await writeFile(join(project, session + '.jsonl'), text(rootLines ?? [line(session, 'root1', 1, usage(10, 0, 90, 5))]));
  if (!skipAgent) {
    await writeFile(join(project, session, 'subagents', 'agent-' + agent + '.jsonl'), text(agentLines ?? [
      line(session, 'a1', 2, usage(10, 20, 0, 100)), line(session, 'a2', 3, usage(5, 0, 55, 200)),
    ]));
    if (meta) await writeFile(join(project, session, 'subagents', 'agent-' + agent + '.meta.json'), JSON.stringify({ ...meta, prompt: secret }));
  }
  return { dir, projects: join(dir, 'projects') };
}

test('maps profile names to roles', async () => {
  const config = await loadGates();
  const roles = Object.fromEntries(['rfs-automation-engineer', 'rfs-backend-reviewer', 'rfs-ui-ux-designer', 'rfs-ux-reviewer',
    'rfs-backlog-handoff', 'rfs-engineer', 'coordinator', 'rfs-token-analyst'].map(name => [name, roleForProfile(name, config)]));
  assert.deepEqual(roles, {
    'rfs-automation-engineer': 'engineer', 'rfs-backend-reviewer': 'reviewer', 'rfs-ui-ux-designer': 'engineer',
    'rfs-ux-reviewer': 'reviewer', 'rfs-backlog-handoff': 'backlog', 'rfs-engineer': 'engineer',
    coordinator: 'coordinator', 'rfs-token-analyst': null,
  });
  assert.equal(roleForProfile(undefined, config), null);
});

test('captures a run with counters, dedup, share and cost', async t => {
  const log = await fixture(t);
  const record = await captureRun({ transcriptDir: log.projects, sessionId: session, agentId: agent });
  assert.equal(record.role, 'backlog');
  assert.equal(record.response_count, 2);
  // input = (10+20+0) + (5+0+55) = 90
  assert.equal(record.totals.input_tokens, 90);
  assert.equal(record.totals.uncached_input_tokens, 35);
  assert.equal(record.totals.output_tokens, 300);
  assert.equal(record.totals.total_tokens, 390);
  assert.equal(record.metrics.first_response_input_tokens, 30);
  assert.equal(record.metrics.average_input_tokens, 45);
  // workflow input = 90 (agent) + 100 (root)
  assert.equal(record.metrics.share_of_workflow_input, 0.4737);
  // sonnet: fresh 15*2 + write 20*2.5 + read 55*0.1 + out 300*10 = 30+50+5.5+3000 per million
  assert.equal(record.cost.estimate, 0.003086); // 3085.5 per million, rounded to 6 decimals
  assert.equal(record.cost.label, 'API-price estimate, not a subscription charge');
});

test('fully attributed fixtures reach observed coverage with real gate pass and fail', async t => {
  const log = await fixture(t);
  const record = await captureRun({ transcriptDir: log.projects, sessionId: session, agentId: agent });
  assert.equal(record.coverage, 'observed');
  const status = Object.fromEntries(record.gates.map(gate => [gate.id, gate.status]));
  assert.deepEqual(status, { backlog_first_response_input: 'pass', backlog_response_count: 'pass', backlog_workflow_share: 'fail' });
  assert.equal(record.gates.find(gate => gate.id === 'backlog_workflow_share').value, 0.4737);
  assert.deepEqual(record.fixes.map(fix => fix.gate), ['backlog_workflow_share']);
  assert.ok(record.fixes[0].action && record.fixes[0].success_check);
});

test('evaluateGates tolerates unknown ops, unknown roles and missing metrics', async () => {
  const config = await loadGates();
  const odd = { gates: { x: [{ id: 'g', action: 1, metric: 'm', op: 'bogus', threshold: 1, evidence: 'e' }] } };
  assert.doesNotThrow(() => evaluateGates({ role: 'x', coverage: 'observed', metrics: { m: 1 } }, odd));
  assert.equal(evaluateGates({ role: 'x', coverage: 'observed', metrics: { m: 1 } }, odd)[0].status, 'unknown');
  assert.deepEqual(evaluateGates({ role: 'nonexistent', coverage: 'observed', metrics: {} }, config), []);
  assert.deepEqual(evaluateGates({ role: undefined, coverage: 'observed' }, config), []);
  assert.equal(evaluateGates({ role: 'backlog', coverage: 'observed' }, config).every(r => r.status === 'unknown'), true);
});

test('each gate passes, fails and reports unknown', async () => {
  const config = await loadGates();
  const base = { first_response_input_tokens: 1, average_input_tokens: 1, response_count: 1, share_of_workflow_input: 0.01 };
  const run = (role, metrics, coverage = 'observed') => evaluateGates({ role, coverage, metrics: { ...base, ...metrics } }, config);
  for (const [role, gates] of Object.entries(config.gates)) {
    for (const gate of gates) {
      assert.ok(['max', 'min', 'lt', 'gt'].includes(gate.op), gate.id + ' op');
      if (gate.measurable === false) {
        const result = run(role, { [gate.metric]: 0 }).find(r => r.id === gate.id);
        assert.equal(result.status, 'unknown', gate.id + ' is never measurable');
        assert.equal(result.value, null);
        assert.match(result.evidence, /Not measurable from usage counters/);
        continue;
      }
      const atLimit = run(role, { [gate.metric]: gate.threshold }).find(r => r.id === gate.id);
      assert.equal(atLimit.status, gate.op === 'max' || gate.op === 'min' ? 'pass' : 'fail', gate.id + ' exactly at limit');
      assert.equal(atLimit.threshold, gate.threshold);
      assert.equal(atLimit.value, gate.threshold);
      assert.ok(atLimit.evidence);
      const inside = gate.op === 'max' || gate.op === 'lt' ? gate.threshold - 0.0001 : gate.threshold + 0.0001;
      assert.equal(run(role, { [gate.metric]: inside }).find(r => r.id === gate.id).status, 'pass', gate.id + ' just inside');
      const fail = run(role, { [gate.metric]: gate.threshold * 1.01 + 1 }).find(r => r.id === gate.id);
      assert.equal(fail.status, 'fail', gate.id + ' above threshold');
      const unknown = run(role, { [gate.metric]: null }).find(r => r.id === gate.id);
      assert.equal(unknown.status, 'unknown', gate.id + ' with null');
      assert.equal(unknown.value, null);
      assert.ok(config.fixes[gate.id].action && config.fixes[gate.id].success_check, 'fix for ' + gate.id);
    }
  }
  assert.deepEqual(evaluateGates({ role: null, coverage: 'observed', metrics: base }, config), []);
});

test('strict under-gates fail at the limit and the inclusive response gate does not', async () => {
  const config = await loadGates();
  const check = (role, id, metric, value) => evaluateGates({ role, coverage: 'observed', metrics: { [metric]: value } }, config)
    .find(r => r.id === id).status;
  assert.equal(check('coordinator', 'coordinator_root_share', 'share_of_workflow_input', 0.5), 'fail');
  assert.equal(check('coordinator', 'coordinator_root_share', 'share_of_workflow_input', 0.4999), 'pass');
  assert.equal(check('backlog', 'backlog_workflow_share', 'share_of_workflow_input', 0.1), 'fail');
  assert.equal(check('backlog', 'backlog_workflow_share', 'share_of_workflow_input', 0.0999), 'pass');
  assert.equal(check('backlog', 'backlog_response_count', 'response_count', 8), 'pass');
  assert.equal(check('backlog', 'backlog_response_count', 'response_count', 9), 'fail');
  for (const [role, id] of [['engineer', 'engineer_average_input'], ['reviewer', 'reviewer_average_input'], ['coordinator', 'coordinator_average_input']]) {
    assert.equal(check(role, id, 'average_input_tokens', 200000), 'fail', id + ' at 200000');
    assert.equal(check(role, id, 'average_input_tokens', 199999), 'pass', id + ' at 199999');
  }
  assert.equal(check('engineer', 'engineer_first_response_input', 'first_response_input_tokens', 30000), 'pass');
  assert.equal(check('reviewer', 'reviewer_first_response_input', 'first_response_input_tokens', 25001), 'fail');
  assert.equal(check('backlog', 'backlog_first_response_input', 'first_response_input_tokens', 30000), 'pass');
});

test('action 12 root tool-call gate is always unknown with evidence', async () => {
  const config = await loadGates();
  const gate = config.gates.coordinator.find(item => item.action === 12);
  assert.equal(gate.threshold, 12);
  assert.equal(gate.op, 'lt');
  for (const value of [0, 5, 11, 12, 100, null]) {
    const result = evaluateGates({ role: 'coordinator', coverage: 'observed', metrics: { root_tool_calls: value } }, config)
      .find(item => item.id === gate.id);
    assert.equal(result.status, 'unknown');
    assert.equal(result.value, null);
    assert.match(result.evidence, /Action 12.*Not measurable from usage counters/);
  }
  assert.equal(proposeFixes(evaluateGates({ role: 'coordinator', coverage: 'observed', metrics: { root_tool_calls: 99 } }, config), config)
    .some(fix => fix.gate === gate.id), false);
});

test('non-observed coverage makes every gate unknown', async () => {
  const config = await loadGates();
  const metrics = { first_response_input_tokens: 1, average_input_tokens: 1, response_count: 1, share_of_workflow_input: 0.01 };
  for (const coverage of ['partial', 'unavailable', undefined]) {
    for (const role of Object.keys(config.gates)) {
      const results = evaluateGates({ role, coverage, metrics }, config);
      assert.ok(results.length > 0);
      assert.ok(results.every(r => r.status === 'unknown' && r.value === null), role + ' ' + coverage);
    }
  }
  const failing = evaluateGates({ role: 'backlog', coverage: 'partial', metrics: { ...metrics, response_count: 50 } }, config);
  assert.equal(proposeFixes(failing, config).length, 0);
});

test('partial coverage in a captured run yields unknown gates', async t => {
  // Same observed baseline; only one response loses its model id, which flips coverage to partial.
  const baseline = await fixture(t);
  assert.equal((await captureRun({ transcriptDir: baseline.projects, sessionId: session, agentId: agent })).coverage, 'observed');
  const log = await fixture(t, { agentLines: [line(session, 'a1', 2, usage(10, 20, 0, 100), null), line(session, 'a2', 3, usage(5, 0, 55, 200))] });
  const record = await captureRun({ transcriptDir: log.projects, sessionId: session, agentId: agent });
  assert.equal(record.coverage, 'partial');
  assert.equal(record.role, 'backlog');
  assert.ok(record.gates.length > 0 && record.gates.every(gate => gate.status === 'unknown' && gate.value === null));
  assert.deepEqual(record.fixes, []);
});

test('duplicate response records are counted once', async t => {
  const first = line(session, 'a1', 2, usage(10, 20, 0, 100));
  const log = await fixture(t, { agentLines: [first, first, line(session, 'a2', 3, usage(5, 0, 55, 200)), line(session, 'a2', 4, usage(5, 0, 55, 200))] });
  const record = await captureRun({ transcriptDir: log.projects, sessionId: session, agentId: agent });
  assert.equal(record.response_count, 2);
  assert.equal(record.totals.input_tokens, 90);
  assert.equal(record.totals.output_tokens, 300);
});

test('an unreadable agent transcript file is rejected and writes nothing', async t => {
  const log = await fixture(t, { skipAgent: true });
  const agentPath = join(log.projects, 'c--private-project', session, 'subagents', 'agent-' + agent + '.jsonl');
  await mkdir(agentPath); // a directory in place of the file cannot be read as a transcript
  await assert.rejects(captureRun({ transcriptDir: log.projects, sessionId: session, agentId: agent }), /not found or is unreadable/);
  const output = join(log.dir, 'out', 'record.json');
  await assert.rejects(exec(process.execPath, [cli, '--session', session, '--agent', agent, '--transcript-dir', log.projects, '--output', output]));
  await assert.rejects(readFile(output), { code: 'ENOENT' });
});

test('failed gates map to fixes and passes or unknowns do not', async () => {
  const config = await loadGates();
  const results = evaluateGates({ role: 'backlog', coverage: 'observed', metrics: { first_response_input_tokens: 60000, average_input_tokens: 1,
    response_count: 12, share_of_workflow_input: null } }, config);
  assert.deepEqual(results.map(r => r.status), ['fail', 'fail', 'unknown']);
  const fixes = proposeFixes(results, config);
  assert.deepEqual(fixes.map(fix => fix.gate), ['backlog_first_response_input', 'backlog_response_count']);
  assert.ok(fixes.every(fix => fix.action && fix.success_check));
});

test('cost arithmetic and unpriced models', async () => {
  const config = { prices_usd_per_million: { m: { input: 2, cache_write: 4, cache_read: 1, output: 10 } } };
  const totals = { input_tokens: 1000000, cached_input_tokens: 500000, cache_write_input_tokens: 200000, output_tokens: 100000 };
  assert.equal(estimateCost([{ model: 'm', totals }], config).estimate, 0.3 * 2 + 0.2 * 4 + 0.5 * 1 + 0.1 * 10);
  assert.equal(estimateCost([{ model: 'other', totals }], config).estimate, null);
  assert.equal(estimateCost([{ model: 'm', totals }, { model: null, totals }], config).estimate, null);
  assert.equal(estimateCost([{ model: 'm', totals: { ...totals, output_tokens: null } }], config).estimate, null);
  assert.match(estimateCost([], config).label, /not a subscription charge/);
});

test('missing or unreadable transcripts throw and write nothing', async t => {
  const missingAgent = await fixture(t, { skipAgent: true });
  await assert.rejects(captureRun({ transcriptDir: missingAgent.projects, sessionId: session, agentId: agent }), /not found or is unreadable/);
  const ok = await fixture(t);
  await assert.rejects(captureRun({ transcriptDir: ok.projects, sessionId: '00000000-0000-7000-a000-000000000009', agentId: agent }), /not found/);
  await assert.rejects(captureRun({ transcriptDir: join(ok.dir, 'nope'), sessionId: session, agentId: agent }), /not found/);
  await assert.rejects(captureRun({ transcriptDir: ok.projects, sessionId: 'bad', agentId: agent }), /session UUID/);
  await assert.rejects(captureRun({ transcriptDir: ok.projects, sessionId: session, agentId: '../x' }), /agent ID/);
  const output = join(ok.dir, 'out', 'record.json');
  await assert.rejects(exec(process.execPath, [cli, '--session', session, '--agent', 'zzz', '--transcript-dir', ok.projects, '--output', output]));
  await assert.rejects(readFile(output), { code: 'ENOENT' });
  await assert.rejects(readdir(join(ok.dir, 'out')), { code: 'ENOENT' });
});

test('zero-usage and unusable runs are not recorded', async t => {
  const zero = await fixture(t, { agentLines: [line(session, 'z1', 2, usage(0, 0, 0, 0))] });
  await assert.rejects(captureRun({ transcriptDir: zero.projects, sessionId: session, agentId: agent }), /no usable usage/);
  const none = await fixture(t, { agentLines: [{ type: 'user', timestamp: '2026-11-19T15:00:02.000Z', sessionId: session }] });
  await assert.rejects(captureRun({ transcriptDir: none.projects, sessionId: session, agentId: agent }), /no usable usage/);
  const output = join(zero.dir, 'record.json');
  await assert.rejects(exec(process.execPath, [cli, '--session', session, '--agent', agent, '--transcript-dir', zero.projects, '--output', output]));
  await assert.rejects(readFile(output), { code: 'ENOENT' });
});

test('unpriced model gives a null estimate and unknown profile yields no gates', async t => {
  const log = await fixture(t, { meta: null, agentLines: [line(session, 'u1', 2, usage(1, 1, 1, 1), 'claude-unpriced-9')] });
  const record = await captureRun({ transcriptDir: log.projects, sessionId: session, agentId: agent });
  assert.equal(record.cost.estimate, null);
  assert.equal(record.role, null);
  assert.deepEqual(record.gates, []);
  const override = await captureRun({ transcriptDir: log.projects, sessionId: session, agentId: agent, profile: 'rfs-x-reviewer' });
  assert.equal(override.role, 'reviewer');
  assert.ok(override.gates.length > 0);
});

test('CLI output is counters only with no prompts, paths or raw agent IDs', async t => {
  const log = await fixture(t);
  const output = join(log.dir, 'out', 'record.json');
  const { stdout } = await exec(process.execPath, [cli, '--session', session, '--agent', agent, '--transcript-dir', log.projects, '--output', output]);
  const text = await readFile(output, 'utf8');
  assert.match(stdout, /backlog · 2 responses · 3 gates, 1 failed/);
  assert.doesNotMatch(text + stdout, new RegExp(secret + '|' + agent + '|req|msg_|a1|c--private-project|' + log.dir.replaceAll('\\', '\\\\')));
  assert.equal(JSON.parse(text).kind, 'subagent_run');
});
