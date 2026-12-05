import { spawn } from 'node:child_process';
import { appendFile, lstat, mkdir, open, readFile, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeReport } from './usage.mjs';

const uuidPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const namePattern = /^[a-z\d][a-z\d._-]{0,63}$/i;
const defaultTimeoutMs = 180_000;
const maxOutput = 2_000_000;
const here = fileURLToPath(import.meta.url);

export async function logHookError(storeDir, event, reason, fields = {}, now = () => new Date()) {
  try {
    await mkdir(storeDir, { recursive: true, mode: 0o700 });
    const entry = { at: now().toISOString(), event, reason, ...fields };
    await appendFile(join(storeDir, 'hook-errors.jsonl'), JSON.stringify(entry) + '\n', { mode: 0o600 });
  } catch { /* nothing else can be done */ }
}

// Analysis is disabled by RFS_TOKEN_ANALYST=off or by the file .workflow-usage/analyst-off.
export async function analystDisabled(storeDir, env = process.env) {
  if (env.RFS_TOKEN_HOOK) return true;
  if (typeof env.RFS_TOKEN_ANALYST === 'string' && env.RFS_TOKEN_ANALYST.trim().toLowerCase() === 'off') return true;
  try {
    await lstat(join(storeDir, 'analyst-off'));
    return true;
  } catch {
    return false;
  }
}

const num = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const label = value => (typeof value === 'string' && namePattern.test(value) ? value : null);
const totalsOf = totals => Object.fromEntries(['input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens', 'reasoning_output_tokens', 'total_tokens']
  .map(key => [key, num(totals?.[key])]));

// Counters-only brief built from an explicit allowlist: no transcript text, prompts, paths, ids or assistant messages.
export function buildBrief(record) {
  const data = {
    kind: label(record?.kind),
    role: label(record?.role),
    profile: label(record?.profile),
    coverage: label(record?.coverage),
    response_count: num(record?.response_count),
    models: Array.isArray(record?.models) ? record.models.map(label).filter(Boolean) : [],
    totals: totalsOf(record?.totals),
    metrics: Object.fromEntries(['first_response_input_tokens', 'average_input_tokens', 'response_count', 'share_of_workflow_input']
      .map(key => [key, num(record?.metrics?.[key])])),
    window_input_tokens: num(record?.workflow_input_tokens),
    api_price_estimate_usd: num(record?.cost?.estimate),
    gates: Array.isArray(record?.gates) ? record.gates.map(gate => ({
      id: label(gate?.id), metric: label(gate?.metric), op: label(gate?.op), threshold: num(gate?.threshold),
      value: num(gate?.value), status: ['pass', 'fail', 'unknown'].includes(gate?.status) ? gate.status : 'unknown',
    })) : [],
  };
  return 'Sanitized RFS workflow usage counters for one measured record. Cached input is a subset of input; reasoning output is a subset of output. '
    + 'Null means unknown, not zero. The cost figure is an API-price estimate, not a subscription charge. '
    + 'Review it as instructed: at most three ranked, evidence-based opportunities, or state that none is supported.\n'
    + JSON.stringify(data, null, 2) + '\n';
}

function runClaude(bin, brief, cwd, env, timeoutMs) {
  return new Promise((resolvePromise, reject) => {
    const proc = spawn(bin, ['-p', '--agent', 'rfs-token-analyst', '--output-format', 'json', '--no-session-persistence'], {
      cwd, env: { ...env, RFS_TOKEN_HOOK: '1' }, stdio: ['pipe', 'pipe', 'ignore'], detached: process.platform !== 'win32',
    });
    // Kill the whole process group so grandchildren holding the pipes cannot outlive the timeout.
    const kill = () => {
      try { if (process.platform !== 'win32' && proc.pid) process.kill(-proc.pid, 'SIGKILL'); else proc.kill('SIGKILL'); } catch { try { proc.kill('SIGKILL'); } catch { /* gone */ } }
    };
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
    let out = '';
    let tooLarge = false;
    proc.stdout.on('data', chunk => {
      out += chunk;
      if (out.length > maxOutput && !tooLarge) { tooLarge = true; kill(); }
    });
    proc.on('error', () => { clearTimeout(timer); reject(new Error('could not start the analyst command')); });
    proc.on('close', (code, signal) => {
      clearTimeout(timer);
      if (tooLarge) return reject(new Error('analyst output was too large'));
      if (timedOut) return reject(new Error('analyst timed out'));
      if (signal) return reject(new Error('analyst was killed'));
      if (code !== 0) return reject(new Error('analyst exited with code ' + code));
      resolvePromise(out);
    });
    proc.stdin.on('error', () => {});
    proc.stdin.end(brief);
  });
}

function parseResult(out) {
  let data;
  try {
    data = JSON.parse(out);
  } catch {
    throw new Error('analyst output was not JSON');
  }
  if (Array.isArray(data)) data = data.findLast(item => item?.type === 'result');
  if (!data || typeof data !== 'object' || data.is_error === true || typeof data.result !== 'string') throw new Error('analyst returned no review');
  const usage = data.usage ?? {};
  return {
    review: data.result,
    usage: {
      input_tokens: num(usage.input_tokens), cache_creation_input_tokens: num(usage.cache_creation_input_tokens),
      cache_read_input_tokens: num(usage.cache_read_input_tokens), output_tokens: num(usage.output_tokens),
      num_turns: num(data.num_turns), duration_ms: num(data.duration_ms),
    },
  };
}

// Analyse one stored record. Returns { status: 'disabled' | 'exists' | 'written', path? }; throws after logging on failure.
export async function analyseRecord({ recordPath, storeDir, projectDir, env = process.env, now = () => new Date(), timeoutMs } = {}) {
  const limit = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : defaultTimeoutMs;
  const store = resolve(storeDir);
  const file = resolve(recordPath);
  const parts = relative(join(store, 'runs'), file).split(sep);
  if (relative(join(store, 'runs'), file).startsWith('..') || parts.length !== 2 || !uuidPattern.test(parts[0]) || !/^[a-z\d._-]+\.json$/i.test(parts[1])
    || parts[1] === 'coordinator-state.json') {
    throw new Error('record path is outside the run store');
  }
  if (await analystDisabled(store, env)) return { status: 'disabled' };
  const session = parts[0].toLowerCase();
  const recordId = basename(parts[1], '.json');
  const dir = join(store, 'analyst', session);
  const target = join(dir, recordId + '.json');
  const claim = join(dir, recordId + '.claim');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    await (await open(claim, 'wx', 0o600)).close();
  } catch {
    return { status: 'exists', path: target };
  }
  try {
    let record;
    try {
      record = JSON.parse(await readFile(file, 'utf8'));
    } catch {
      throw new Error('source record is unreadable');
    }
    const out = await runClaude(env.RFS_CLAUDE_BIN || 'claude', buildBrief(record), projectDir ? resolve(projectDir) : dirname(store), env, limit);
    const { review, usage } = parseResult(out);
    await writeReport(target, JSON.stringify({
      schema_version: 1, source_record_id: session + '/' + recordId, source_kind: label(record.kind), analyst: 'rfs-token-analyst',
      created_at: now().toISOString(), review, analyst_usage: usage,
    }, null, 2) + '\n');
    return { status: 'written', path: target };
  } catch (error) {
    await rm(claim, { force: true });
    await logHookError(store, 'AnalystLaunch', 'analyst: ' + (error?.message ?? 'unexpected failure'), { session_id: session, record_id: recordId }, now);
    throw error;
  }
}

// Start the analyst detached so the hook never waits for it. Never throws.
export async function launchAnalyst({ recordPath, storeDir, projectDir, env = process.env, spawnFn = spawn, now = () => new Date() } = {}) {
  try {
    if (await analystDisabled(storeDir, env)) return { status: 'disabled' };
    const proc = spawnFn(process.execPath, [here, '--record', recordPath, '--store', storeDir, '--project', projectDir], {
      detached: true, stdio: 'ignore', env,
    });
    proc.on?.('error', () => {});
    proc.unref?.();
    return { status: 'launched' };
  } catch {
    await logHookError(storeDir, 'AnalystLaunch', 'analyst: could not launch', {}, now);
    return { status: 'error' };
  }
}

async function main() {
  const args = process.argv.slice(2);
  const get = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const [recordPath, storeDir, projectDir] = [get('--record'), get('--store'), get('--project')];
  if (!recordPath || !storeDir || !isAbsolute(recordPath) || !isAbsolute(storeDir)) return;
  await analyseRecord({ recordPath, storeDir, projectDir: projectDir && isAbsolute(projectDir) ? projectDir : undefined });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(() => { process.exitCode = 0; });
}
