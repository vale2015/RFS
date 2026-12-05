import { lstat, readFile, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { collectUsage, defaultTranscriptDir, subagentThreadId, usageSource, writeReport } from './usage.mjs';

const uuidPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const agentPattern = /^[a-z\d][a-z\d._-]{0,63}$/i;
const profilePattern = /^[a-z\d][a-z\d._-]{0,63}$/i;
const defaultGatesPath = join(dirname(fileURLToPath(import.meta.url)), 'gates.json');
export const costLabel = 'API-price estimate, not a subscription charge';

export async function loadGates(path = defaultGatesPath) {
  let config;
  try {
    config = JSON.parse(await readFile(path, 'utf8'));
  } catch {
    throw new Error('The gate configuration is missing or unreadable.');
  }
  if (!config || typeof config.gates !== 'object' || typeof config.prices_usd_per_million !== 'object') {
    throw new Error('The gate configuration is invalid.');
  }
  return config;
}

// Derive the role from the subagent profile name; unknown profiles yield null.
export function roleForProfile(profile, config) {
  if (typeof profile !== 'string') return null;
  const name = profile.toLowerCase();
  if (Object.hasOwn(config.role_by_profile ?? {}, name)) return config.role_by_profile[name];
  const suffix = Object.keys(config.role_by_suffix ?? {}).find(key => name.endsWith(key));
  return suffix ? config.role_by_suffix[suffix] : null;
}

// Cost from the config price table; null when any model in the run is unpriced or counts are missing.
export function estimateCost(byModel, config) {
  const result = { label: costLabel, currency: 'USD', estimate: null };
  if (!byModel?.length) return result;
  let total = 0;
  for (const { model, totals } of byModel) {
    const price = model !== null && Object.hasOwn(config.prices_usd_per_million, model) ? config.prices_usd_per_million[model] : null;
    const { input_tokens, cached_input_tokens, cache_write_input_tokens, output_tokens } = totals;
    if (!price || [input_tokens, cached_input_tokens, cache_write_input_tokens, output_tokens].some(value => value === null)) return result;
    const fresh = input_tokens - cached_input_tokens - cache_write_input_tokens;
    total += (fresh * price.input + cache_write_input_tokens * price.cache_write
      + cached_input_tokens * price.cache_read + output_tokens * price.output) / 1e6;
  }
  result.estimate = Math.round(total * 1e6) / 1e6;
  return result;
}

// max/min are inclusive ("at most"/"at least"); lt/gt are strict ("under"/"over").
const compare = {
  max: (value, limit) => value <= limit, min: (value, limit) => value >= limit,
  lt: (value, limit) => value < limit, gt: (value, limit) => value > limit,
};

// Pass/fail per gate; unknown telemetry, unmeasurable gates or non-observed coverage are 'unknown', never pass.
export function evaluateGates(record, config) {
  const gates = Object.hasOwn(config.gates ?? {}, record.role) ? config.gates[record.role] : [];
  const observed = record.coverage === 'observed';
  return gates.map(gate => {
    const measurable = gate.measurable !== false;
    const value = measurable ? record.metrics?.[gate.metric] : undefined;
    const known = typeof value === 'number' && Number.isFinite(value);
    let status = 'unknown';
    let evidence = gate.evidence;
    if (!measurable) {
      evidence = gate.evidence + ' Not measurable from usage counters: ' + (gate.unknown_reason ?? 'no counter exists for this metric.');
    } else if (!observed) {
      evidence = gate.evidence + ' Usage coverage is ' + (record.coverage ?? 'unavailable') + ', not observed, so the result is unknown.';
    } else if (known) {
      if (Object.hasOwn(compare, gate.op)) status = compare[gate.op](value, gate.threshold) ? 'pass' : 'fail';
    }
    return {
      id: gate.id, action: gate.action, metric: gate.metric, op: gate.op, threshold: gate.threshold,
      value: status === 'unknown' ? null : value, status, evidence,
    };
  });
}

export function proposeFixes(results, config) {
  return results.filter(result => result.status === 'fail').map(result => ({
    gate: result.id,
    ...(config.fixes?.[result.id] ?? { action: 'Review this gate manually.', success_check: 'Gate passes in the next workflow.' }),
  }));
}

async function locate(transcriptDir, sessionId, agentId) {
  const missing = new Error('The session or subagent transcript was not found or is unreadable.');
  let projects;
  try {
    projects = await readdir(transcriptDir, { withFileTypes: true });
  } catch {
    throw missing;
  }
  for (const project of projects.filter(entry => entry.isDirectory()).sort((a, b) => a.name < b.name ? -1 : 1)) {
    const base = join(transcriptDir, project.name);
    const agentFile = join(base, sessionId, 'subagents', 'agent-' + agentId + '.jsonl');
    try {
      if ((await lstat(join(base, sessionId + '.jsonl'))).isFile() && (await lstat(agentFile)).isFile()) {
        return { agentFile };
      }
    } catch { /* try the next project directory */ }
  }
  throw missing;
}

// Only the agentType key of the metadata file is read.
async function profileFromMeta(agentFile) {
  try {
    const meta = JSON.parse(await readFile(agentFile.replace(/\.jsonl$/, '.meta.json'), 'utf8'));
    return typeof meta?.agentType === 'string' && profilePattern.test(meta.agentType) ? meta.agentType : null;
  } catch {
    return null;
  }
}

export async function captureRun({ transcriptDir = defaultTranscriptDir(), sessionId, agentId, profile, gatesPath, config } = {}) {
  if (typeof sessionId !== 'string' || !uuidPattern.test(sessionId)) throw new Error('A valid session UUID is required.');
  if (typeof agentId !== 'string' || !agentPattern.test(agentId)) throw new Error('A valid agent ID is required.');
  if (profile !== undefined && (typeof profile !== 'string' || !profilePattern.test(profile))) throw new Error('The profile name is invalid.');
  const gateConfig = config ?? await loadGates(gatesPath);
  const session = sessionId.toLowerCase();
  const { agentFile } = await locate(resolve(transcriptDir), session, agentId);
  const profileName = profile ?? await profileFromMeta(agentFile);

  const report = await collectUsage({
    transcriptDir, rootThreadId: session, since: '1970-01-01T00:00:00Z', until: new Date(Date.now() + 864e5).toISOString(), detail: true,
  });
  const threadId = subagentThreadId(session, agentId);
  const thread = report.by_thread.find(row => row.thread_id === threadId);
  if (!thread || thread.response_count === 0 || !thread.totals.total_tokens) {
    throw new Error('The subagent transcript has no usable usage records; nothing was recorded.');
  }
  const { totals, response_count: count } = thread;
  const known = value => typeof value === 'number';
  const workflowInput = report.totals.input_tokens;
  const metrics = {
    first_response_input_tokens: thread.first_response_input_tokens,
    average_input_tokens: known(totals.input_tokens) ? Math.round(totals.input_tokens / count) : null,
    response_count: count,
    share_of_workflow_input: known(totals.input_tokens) && known(workflowInput) && workflowInput > 0
      ? Math.round(totals.input_tokens / workflowInput * 10000) / 10000 : null,
  };
  const record = {
    schema_version: 1,
    source: usageSource,
    kind: 'subagent_run',
    root_thread_id: session,
    thread_id: threadId,
    profile: profileName,
    role: roleForProfile(profileName, gateConfig),
    coverage: report.coverage.status,
    response_count: count,
    models: thread.by_model.map(row => row.model),
    totals,
    metrics,
    workflow_input_tokens: workflowInput,
    cost: estimateCost(thread.by_model, gateConfig),
  };
  record.gates = evaluateGates(record, gateConfig);
  record.fixes = proposeFixes(record.gates, gateConfig);
  return record;
}

async function main() {
  let args;
  try {
    args = parseArgs({ options: {
      session: { type: 'string' }, agent: { type: 'string' }, profile: { type: 'string' },
      'transcript-dir': { type: 'string' }, gates: { type: 'string' }, output: { type: 'string' },
    } }).values;
  } catch {
    throw new Error('Invalid command options.');
  }
  if (!args.output) throw new Error('The --output JSON path is required.');
  const record = await captureRun({
    transcriptDir: args['transcript-dir'], sessionId: args.session, agentId: args.agent, profile: args.profile, gatesPath: args.gates,
  });
  try {
    await writeReport(resolve(args.output), JSON.stringify(record, null, 2) + '\n');
  } catch {
    throw new Error('Could not write the requested record file.');
  }
  const failed = record.gates.filter(gate => gate.status === 'fail').length;
  console.log('Subagent run: ' + (record.role ?? 'unknown role') + ' · ' + record.response_count + ' responses · '
    + record.gates.length + ' gates, ' + failed + ' failed');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error('Subagent run: ' + error.message);
    process.exitCode = 1;
  });
}
