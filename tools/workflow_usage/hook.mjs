import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launchAnalyst, logHookError } from './analyst.mjs';
import { captureCoordinatorTurn, captureRun, loadGates, roleForProfile, saveCoordinatorState } from './run.mjs';
import { defaultTranscriptDir, writeReport } from './usage.mjs';

const uuidPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const agentPattern = /^[a-z\d][a-z\d._-]{0,63}$/i;
const capturedRoles = new Set(['engineer', 'reviewer', 'backlog']);
const maxInput = 1_000_000;
const workflowPattern = /^[a-z\d][a-z\d_-]{0,63}$/;

class HookError extends Error {}
const fail = message => new HookError(message);

function inside(parent, child) {
  const rel = relative(parent, child);
  return rel !== '' && !rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel);
}

async function exists(path) {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

// Validate the hook payload; returns null when the event is not one this hook handles.
export function parsePayload(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw fail('hook input is not valid JSON');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw fail('hook input is not an object');
  const event = data.hook_event_name;
  if (event !== 'SubagentStop' && event !== 'Stop') return null;
  const { session_id: sessionId, cwd } = data;
  if (typeof sessionId !== 'string' || !uuidPattern.test(sessionId)) throw fail('invalid session_id');
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) throw fail('invalid cwd');
  if (event === 'Stop') {
    const transcriptPath = data.transcript_path;
    if (typeof transcriptPath !== 'string' || !transcriptPath || !isAbsolute(transcriptPath)) throw fail('invalid transcript_path');
    return { event, sessionId: sessionId.toLowerCase(), transcriptPath, cwd };
  }
  const { agent_id: agentId, agent_type: agentType, agent_transcript_path: transcriptPath } = data;
  if (typeof agentId !== 'string' || !agentPattern.test(agentId)) throw fail('invalid agent_id');
  if (typeof agentType !== 'string' || !agentPattern.test(agentType)) throw fail('invalid agent_type');
  if (typeof transcriptPath !== 'string' || !transcriptPath || !isAbsolute(transcriptPath)) throw fail('invalid agent_transcript_path');
  return { event, sessionId: sessionId.toLowerCase(), agentId, agentType, transcriptPath, cwd };
}

// RFS_WORKFLOW_ID wins; otherwise the first line of .workflow-usage/current-workflow. Invalid values are ignored.
async function workflowIdFor(env, storeDir) {
  if (typeof env.RFS_WORKFLOW_ID === 'string' && workflowPattern.test(env.RFS_WORKFLOW_ID)) return env.RFS_WORKFLOW_ID;
  let handle;
  try {
    const path = join(storeDir, 'current-workflow');
    if (!(await lstat(path)).isFile()) return undefined;
    handle = await open(path, 'r');
    const { bytesRead, buffer } = await handle.read(Buffer.alloc(128), 0, 128, 0);
    const first = buffer.subarray(0, bytesRead).toString('utf8').split(/\r?\n/)[0].trim();
    return workflowPattern.test(first) ? first : undefined;
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function logError(storeDir, payload, reason, now) {
  await logHookError(storeDir, payload?.event ?? 'SubagentStop', reason,
    { session_id: payload?.sessionId ?? null, agent_id: payload?.agentId ?? null, agent_type: payload?.agentType ?? null }, now);
}

// Returns { status: 'skipped' | 'exists' | 'written', path? }; throws HookError on failure (after logging it).
export async function handleHook({ input, env = process.env, transcriptDir, gatesPath, now = () => new Date(), launch = launchAnalyst } = {}) {
  if (env.RFS_TOKEN_HOOK) return { status: 'skipped', reason: 'recursion guard' };
  const payload = parsePayload(input);
  if (!payload) return { status: 'skipped', reason: 'event' };
  const config = await loadGates(gatesPath).catch(() => null);
  if (payload.event === 'Stop') return handleStop({ payload, config, env, transcriptDir, now, launch });
  const role = config ? roleForProfile(payload.agentType, config) : null;
  if (config && !capturedRoles.has(role)) return { status: 'skipped', reason: 'agent type' };

  const projectDir = isAbsolute(env.CLAUDE_PROJECT_DIR ?? '') ? env.CLAUDE_PROJECT_DIR : payload.cwd;
  const storeDir = join(resolve(projectDir), '.workflow-usage');
  try {
    if (!config) throw fail('gate configuration unreadable');
    const root = resolve(transcriptDir ?? defaultTranscriptDir(env));
    const file = resolve(payload.transcriptPath);
    const parts = relative(root, file).split(sep);
    if (!inside(root, file) || parts.length !== 4 || parts[1].toLowerCase() !== payload.sessionId
      || parts[2] !== 'subagents' || parts[3] !== 'agent-' + payload.agentId + '.jsonl') {
      throw fail('transcript path is outside the project transcript directory');
    }
    let real;
    try {
      real = await realpath(file);
    } catch {
      throw fail('agent transcript is missing or unreadable');
    }
    if (!inside(await realpath(root), real)) throw fail('transcript path is outside the project transcript directory');
    const target = join(storeDir, 'runs', payload.sessionId, payload.agentId + '.json');
    if (await exists(target)) return { status: 'exists', path: target };

    let record;
    try {
      record = await captureRun({ transcriptDir: root, sessionId: payload.sessionId, agentId: payload.agentId, profile: payload.agentType, config });
    } catch {
      throw fail('could not derive usage counters from the agent transcript');
    }
    const workflowId = await workflowIdFor(env, storeDir);
    const output = {
      ...record,
      hook: { event: 'SubagentStop', agent_type: payload.agentType, captured_at: now().toISOString(), ...(workflowId && { workflow_id: workflowId }) },
    };
    try {
      await writeReport(target, JSON.stringify(output, null, 2) + '\n');
    } catch {
      throw fail('could not write the run record');
    }
    await launch({ recordPath: target, storeDir, projectDir: resolve(projectDir), env, now });
    return { status: 'written', path: target };
  } catch (error) {
    const reason = error instanceof HookError ? error.message : 'unexpected failure';
    await logError(storeDir, payload, reason, now);
    throw fail(reason);
  }
}

// Records one coordinator (root thread) turn from a Stop event. Never blocks the session: the analyst is launched detached.
async function handleStop({ payload, config, env, transcriptDir, now, launch }) {
  const projectDir = isAbsolute(env.CLAUDE_PROJECT_DIR ?? '') ? env.CLAUDE_PROJECT_DIR : payload.cwd;
  const storeDir = join(resolve(projectDir), '.workflow-usage');
  try {
    if (!config) throw fail('gate configuration unreadable');
    const root = resolve(transcriptDir ?? defaultTranscriptDir(env));
    const file = resolve(payload.transcriptPath);
    const parts = relative(root, file).split(sep);
    if (!inside(root, file) || parts.length !== 2 || parts[1].toLowerCase() !== payload.sessionId + '.jsonl') {
      throw fail('transcript path is outside the project transcript directory');
    }
    let real;
    try {
      real = await realpath(file);
    } catch {
      throw fail('session transcript is missing or unreadable');
    }
    if (!inside(await realpath(root), real)) throw fail('transcript path is outside the project transcript directory');
    const stateDir = join(storeDir, 'runs', payload.sessionId);
    let record;
    try {
      record = await captureCoordinatorTurn({ transcriptDir: root, sessionId: payload.sessionId, stateDir, config, until: now().toISOString() });
    } catch {
      throw fail('could not derive usage counters from the session transcript');
    }
    if (!record) return { status: 'skipped', reason: 'no usage' };
    const target = join(stateDir, 'coordinator-' + String(record.sequence).padStart(4, '0') + '.json');
    if (await exists(target)) return { status: 'exists', path: target };
    const workflowId = await workflowIdFor(env, storeDir);
    const output = {
      ...record,
      hook: { event: 'Stop', agent_type: 'coordinator', captured_at: now().toISOString(), ...(workflowId && { workflow_id: workflowId }) },
    };
    try {
      await writeReport(target, JSON.stringify(output, null, 2) + '\n');
      await saveCoordinatorState(stateDir, record);
    } catch {
      throw fail('could not write the run record');
    }
    await launch({ recordPath: target, storeDir, projectDir: resolve(projectDir), env, now });
    return { status: 'written', path: target };
  } catch (error) {
    const reason = error instanceof HookError ? error.message : 'unexpected failure';
    await logError(storeDir, payload, reason, now);
    throw fail(reason);
  }
}

async function readStdin() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > maxInput) throw fail('hook input is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  if (process.env.RFS_TOKEN_HOOK) return;
  await handleHook({ input: await readStdin() });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error('Workflow usage hook: ' + (error instanceof HookError ? error.message : 'unexpected failure'));
    process.exitCode = 1;
  });
}
