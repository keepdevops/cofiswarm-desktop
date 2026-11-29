import React from 'react';
import { useKvSlots } from '../../hooks/useKvSlots';
import MemRollup from './MemRollup';

/**
 * KV cache per server: llama per slot, MLX per cached session, each with the
 * agent it belongs to and its exact size in bytes.
 *
 * Slots are not tied to agents: several agents share a server and each request
 * takes a free slot. "Last agent" is whoever the slot served most recently; it
 * keeps that agent's cache for prefix reuse until another request takes the
 * slot, or llama-server moves it to the RAM prompt cache (then 0 tokens).
 */

const fmt = (n) => (Number.isFinite(n) ? n.toLocaleString() : '—');

function fmtBytes(b) {
  if (!Number.isFinite(b)) return '—';
  if (b >= 2 ** 30) return `${(b / 2 ** 30).toFixed(2)} GiB`;
  if (b >= 2 ** 20) return `${(b / 2 ** 20).toFixed(1)} MiB`;
  return `${Math.round(b / 2 ** 10)} KiB`;
}

function ago(ms) {
  if (!Number.isFinite(ms)) return '—';
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s ago` : `${Math.round(s / 60)}m ago`;
}

function ShareBar({ share }) {
  const pct = Number.isFinite(share) ? Math.min(100, Math.round(share * 1000) / 10) : 0;
  return (
    <div className="cf-mem__kv">
      <div className="cf-mem__bar" aria-hidden="true">
        <div className={`cf-mem__barfill${pct >= 80 ? ' cf-mem__barfill--hot' : ''}`}
          style={{ width: `${pct}%` }} />
      </div>
      <span className="cf-mem__kvlabel">{pct}%</span>
    </div>
  );
}

function SlotRow({ s }) {
  const held = s.kv_tokens;
  const inRam = s.agent && held === 0;
  return (
    <tr>
      <td className="cf-risk__num">{s.slot}</td>
      <td>
        {s.agent || (
          <span className="cf-mem__na"
            title={held > 0 ? 'Filled by a request that did not go through the coordinator, or before it last restarted' : undefined}>
            {held > 0 ? 'not recorded' : 'unused'}
          </span>
        )}
      </td>
      <td className="cf-risk__num">
        {fmt(held)}{inRam && <span className="cf-mem__na"> · moved to RAM cache</span>}
      </td>
      <td className="cf-risk__num">{fmtBytes(s.kv_bytes)}</td>
      <td><ShareBar share={s.share} /></td>
      <td className="cf-risk__num">{s.agent ? fmt(s.prompt_tokens) : '—'}</td>
      <td className="cf-risk__num">{s.agent ? fmt(s.completion_tokens) : '—'}</td>
      <td className="cf-risk__num">{s.agent ? fmt(s.cached_tokens) : '—'}</td>
      <td className="cf-mem__count">{s.agent ? ago(s.last_used_ms_ago) : '—'}</td>
    </tr>
  );
}

function perAgentLine(tokens, bytes) {
  return Object.entries(tokens || {}).sort((a, b) => b[1] - a[1])
    .map(([a, n]) => `${a} ${fmt(n)} tok${bytes && Number.isFinite(bytes[a]) ? ` (${fmtBytes(bytes[a])})` : ''}`)
    .join(' · ');
}

function MlxServer({ p }) {
  const sessions = p.sessions || [];
  const nAgents = (p.names || []).length;
  return (
    <MemRollup className="cf-kvslots__server" titleAs="span"
      title={`:${p.port} MLX · ${nAgents} agent${nAgents === 1 ? '' : 's'}`}
      summary={`active ${fmtBytes(p.active_bytes)} · peak ${fmtBytes(p.peak_bytes)} · prompt cache ${fmtBytes(p.prompt_cache_bytes)}`}>
      {sessions.length === 0 ? (
        <p className="cf-mem__note">No cached sessions yet.</p>
      ) : (
        <div className="cf-risk__tablewrap">
          <table className="cf-risk__table cf-mem__table">
            <thead>
              <tr>
                <th scope="col" className="cf-risk__num">Session</th>
                <th scope="col">Agent</th>
                <th scope="col">Kind</th>
                <th scope="col" className="cf-risk__num">KV tokens</th>
                <th scope="col" className="cf-risk__num">Size</th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((s, i) => (
                <tr key={i}>
                  <td className="cf-risk__num">{i}</td>
                  <td>{s.agent || <span className="cf-mem__na">unmatched</span>}</td>
                  <td className="cf-mem__count">{s.type}</td>
                  <td className="cf-risk__num">{fmt(s.kv_tokens)}</td>
                  <td className="cf-risk__num">{fmtBytes(s.kv_bytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {Object.keys(p.agents || {}).length > 0 && (
        <p className="cf-mem__note">Per agent: {perAgentLine(p.agents, p.agent_bytes)}</p>
      )}
    </MemRollup>
  );
}

function Server({ p }) {
  if (p.ok && p.backend === 'mlx') return <MlxServer p={p} />;
  if (!p.ok) {
    return (
      <p className="cf-mem__note" role="alert">
        :{p.port} — {p.error || 'no per-slot KV data'}
      </p>
    );
  }
  const share = p.capacity > 0 ? p.kv_tokens / p.capacity : null;
  const nAgents = (p.names || []).length;
  return (
    <MemRollup className="cf-kvslots__server" titleAs="span"
      title={`:${p.port} · ${nAgents} agent${nAgents === 1 ? '' : 's'}`}
      summary={(
        <>
          {fmt(p.kv_tokens)} / {fmt(p.capacity)} tokens
          {share != null && <> ({(share * 100).toFixed(1)}%)</>}
          {Number.isFinite(p.kv_bytes) && <> · {fmtBytes(p.kv_bytes)}</>}
        </>
      )}>
      <div className="cf-risk__tablewrap">
        <table className="cf-risk__table cf-mem__table">
          <thead>
            <tr>
              <th scope="col" className="cf-risk__num">Slot</th>
              <th scope="col">Last agent</th>
              <th scope="col" className="cf-risk__num">KV tokens</th>
              <th scope="col" className="cf-risk__num">Size</th>
              <th scope="col">Share of pool</th>
              <th scope="col" className="cf-risk__num">Prompt</th>
              <th scope="col" className="cf-risk__num">Generated</th>
              <th scope="col" className="cf-risk__num">Cached</th>
              <th scope="col">Last used</th>
            </tr>
          </thead>
          <tbody>
            {(p.slots || []).map((s) => <SlotRow key={s.slot} s={s} />)}
          </tbody>
        </table>
      </div>
      {Object.keys(p.agents || {}).length > 0 && (
        <p className="cf-mem__note">Per agent: {perAgentLine(p.agents, p.agent_bytes)}</p>
      )}
    </MemRollup>
  );
}

const KV_SUMMARY = 'llama: last agent per slot · MLX: cached sessions · live';

export default function KvSlotsPanel({ active }) {
  const { servers, loading, error } = useKvSlots(active);
  if (!active) return null;
  const up = servers.filter((p) => p.ok);
  const down = servers.filter((p) => !p.ok);
  return (
    <section className="cf-mem" aria-label="KV cache by slot and agent">
      {up.length > 0 ? (
        <MemRollup title="KV cache by slot" summary={KV_SUMMARY}>
          {up.map((p) => <Server key={p.port} p={p} />)}
        </MemRollup>
      ) : (
        <div className="cf-mem__head">
          <h3 className="cf-mem__title">KV cache by slot</h3>
          <span className="cf-mem__proj">{KV_SUMMARY}</span>
        </div>
      )}
      {loading && servers.length === 0 && !error && (
        <p className="cf-mem__note" role="status">Reading slots…</p>
      )}
      {error && <p className="cf-mem__note" role="alert">Could not read KV slots: {error}</p>}
      {down.map((p) => <Server key={p.port} p={p} />)}
      {!loading && !error && servers.length === 0 && (
        <p className="cf-mem__note">No llama or MLX servers in this roster.</p>
      )}
    </section>
  );
}
