// The RAG embedding server behind the `llama` embedder: a llama-server run with
// --embedding on RAG_EMBED_PORT. It mirrors brewctl's _embed_server_up
// (COMPUTE/orchestration/lifecycle/full.py): same model, flags and owner marker.
//
// The proxy never stops it (its sweeps skip <slots>/embed, so the UI's Shutdown
// keeps RAG up), so the launcher that starts it must stop it.
// Copied next to the launcher by stage-dist.sh; import it as ./embed-server.mjs.
import { spawn } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, openSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { modelDir } from './models.mjs';
import { llamaServerPath, stackPort } from './stack-ports.mjs';

// 768-d, the width of the chunks.embedding vector(768) column: do not swap it
// for another model without migrating that column.
export const EMBED_MODEL_ID = 'bge-base-en-v1.5';
const EMBED_MODEL_FILE = 'bge-base-en-v1.5-f16.gguf';

function executable(path) {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch (err) {
    console.error(`[cofiswarm-desktop] llama-server at ${path} is not executable: ${err.code}`);
    return false;
  }
}

/**
 * What to run, or why it cannot run: { ok: true, binary, model, port, args }
 * or { ok: false, reason }. Checks files only; the port is checked at start.
 */
export function embedServerPlan(env, slotsDir, bindHost) {
  const binary = llamaServerPath(env);
  if (!existsSync(binary) || !executable(binary)) {
    return { ok: false, reason: `no llama-server at ${binary} (set MATRIX_LLAMA_SERVER)` };
  }
  const model = env.RAG_EMBED_MODEL || join(modelDir(env), 'embed', EMBED_MODEL_FILE);
  if (!existsSync(model)) {
    return {
      ok: false,
      reason: `embedding model not found at ${model} `
        + `(fetch it: cofiswarm-desktop models --model ${EMBED_MODEL_ID}, or set RAG_EMBED_MODEL)`,
    };
  }
  const port = stackPort('RAG_EMBED_PORT');
  // bge-base was trained at 512 tokens: 4 slots x 512, with mean pooling as
  // trained. --slot-save-path <slots>/embed is the owner marker (ownedEmbed).
  const args = [
    '-m', model, '--embedding', '--pooling', 'mean', '-c', '2048', '--parallel', '4',
    '--n-gpu-layers', env.RAG_EMBED_GPU_LAYERS || '99', '--fit', 'off',
    '--host', bindHost, '--port', String(port), '--slot-save-path', join(slotsDir, 'embed'),
  ];
  return { ok: true, binary, model, port, args };
}

/** Whether anything accepts connections on 127.0.0.1:port. */
export function portInUse(port, timeoutMs = 500) {
  return new Promise((resolve) => {
    const sock = createConnection({ host: '127.0.0.1', port });
    const done = (inUse) => { sock.destroy(); resolve(inUse); };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));  // refused: the port is free
  });
}

async function waitForPort(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await portInUse(port)) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

/**
 * Start the embedding server. Returns the child, or null after logging why the
 * `llama` embedder cannot be used (RAG then fails loudly; it never switches embedder).
 */
export async function startEmbedServer(env, slotsDir, bindHost, logPath) {
  const plan = embedServerPlan(env, slotsDir, bindHost);
  if (!plan.ok) {
    console.error(`[cofiswarm-desktop] RAG embedder 'llama' unavailable: ${plan.reason}`);
    return null;
  }
  if (await portInUse(plan.port)) {
    console.error(`[cofiswarm-desktop] RAG embedder 'llama' unavailable: port ${plan.port} `
      + '(RAG_EMBED_PORT) is already in use. Stop that process, or set RAG_EMBED_PORT to a free port.');
    return null;
  }
  try {
    mkdirSync(join(slotsDir, 'embed'), { recursive: true });  // llama-server exits if it is missing
  } catch (err) {
    console.error(`[cofiswarm-desktop] RAG embedder 'llama' unavailable: cannot create ${join(slotsDir, 'embed')}: ${err.message}`);
    return null;
  }
  const log = openSync(logPath, 'a');
  const child = spawn(plan.binary, plan.args, { env, stdio: ['ignore', log, log] });
  child.on('error', (err) => console.error(`[cofiswarm-desktop] embedding server failed to start: ${err.message}`));
  console.log(`[cofiswarm-desktop] rag-embed:   http://127.0.0.1:${plan.port} (llama-server, log ${logPath})`);
  // Not awaited: the UI and the other services need not wait for the model to load.
  waitForPort(plan.port, 90000).then((up) => {
    if (up) console.log(`[cofiswarm-desktop] embedding server ready on :${plan.port}`);
    else if (child.exitCode === null) {
      console.error(`[cofiswarm-desktop] embedding server never bound :${plan.port}; RAG ingest will fail — see ${logPath}`);
    }
  });
  return { child, port: plan.port };
}
