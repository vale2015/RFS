import { appendFile, lstat, mkdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { captureRun, loadGates, roleForProfile } from './run.mjs';
import { defaultTranscriptDir, writeReport } from './usage.mjs';

const uuidPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const agentPattern = /^[a-z\d][a-z\d._-]{0,63}$/i;
const capturedRoles = new Set(['engineer', 'reviewer', 'backlog']);
const maxInput = 1_000_000;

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

// Validate the SubagentStop payload; returns null when the event is not one this hook handles.
export function parsePayload(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw fail('hook input is not valid JSON');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw fail('hook input is not an object');
  if (data.hook_event_name !== 'SubagentStop') return null;
  const { session_id: sessionId, agent_id: agentId, agent_type: agentType, agent_transcript_path: transcriptPath, cwd } = data;
  if (typeof sessionId !== 'string' || !uuidPattern.test(sessionId)) throw fail('invalid session_id');
  if (typeof agentId !== 'string' || !agentPattern.test(agentId)) throw fail('invalid agent_id');
  if (typeof agentType !== 'string' || !agentPattern.test(agentType)) throw fail('invalid agent_type');
  if (typeof transcriptPath !== 'string' || !transcriptPath || !isAbsolute(transcriptPath)) throw fail('invalid agent_transcript_path');
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) throw fail('invalid cwd');
  return { sessionId: sessionId.toLowerCase(), agentId, agentType, transcriptPath, cwd };
}

async function logError(storeDir, payload, reason, now) {
  try {
    await mkdir(storeDir, { recursive: true, mode: 0o700 });
    const entry = {
      at: now().toISOString(), event: 'SubagentStop', reason,
      session_id: payload?.sessionId ?? null, agent_id: payload?.agentId ?? null, agent_type: payload?.agentType ?? null,
    };
    await appendFile(join(storeDir, 'hook-errors.jsonl'), JSON.stringify(entry) + '\n', { mode: 0o600 });
  } catch { /* the stderr line is still emitted */ }
}

// Returns { status: 'skipped' | 'exists' | 'written', path? }; throws HookError on failure (after logging it).
export async function handleHook({ input, env = process.env, transcriptDir, gatesPath, now = () => new Date() } = {}) {
  if (env.RFS_TOKEN_HOOK) return { status: 'skipped', reason: 'recursion guard' };
  const payload = parsePayload(input);
  if (!payload) return { status: 'skipped', reason: 'event' };
  const config = await loadGates(gatesPath).catch(() => null);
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
    const workflowId = typeof env.RFS_WORKFLOW_ID === 'string' && /^[a-z\d][a-z\d_-]{0,63}$/.test(env.RFS_WORKFLOW_ID) ? env.RFS_WORKFLOW_ID : undefined;
    const output = {
      ...record,
      hook: { event: 'SubagentStop', agent_type: payload.agentType, captured_at: now().toISOString(), ...(workflowId && { workflow_id: workflowId }) },
    };
    try {
      await writeReport(target, JSON.stringify(output, null, 2) + '\n');
    } catch {
      throw fail('could not write the run record');
    }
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
