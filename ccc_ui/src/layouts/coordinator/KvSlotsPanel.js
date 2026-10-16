import React from 'react';
import { useKvSlots } from '../../hooks/useKvSlots';

/**
 * KV cache per llama server, per slot, with the agent that last used each slot.
 *
 * Slots are not tied to agents: several agents share a server and each request
 * takes a free slot. "Last agent" is whoever the slot served most recently; it
 * keeps that agent's cache for prefix reuse until another request takes the
 * slot, or llama-server moves it to the RAM prompt cache (then 0 tokens).
 */

const fmt = (n) => (Number.isFinite(n) ? n.toLocaleString() : '—');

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
      <td>{s.agent || <span className="cf-mem__na">unused</span>}</td>
      <td className="cf-risk__num">
        {fmt(held)}{inRam && <span className="cf-mem__na"> · moved to RAM cache</span>}
      </td>
      <td><ShareBar share={s.share} /></td>
      <td className="cf-risk__num">{s.agent ? fmt(s.prompt_tokens) : '—'}</td>
      <td className="cf-risk__num">{s.agent ? fmt(s.completion_tokens) : '—'}</td>
      <td className="cf-risk__num">{s.agent ? fmt(s.cached_tokens) : '—'}</td>
      <td className="cf-mem__count">{s.agent ? ago(s.last_used_ms_ago) : '—'}</td>
    </tr>
  );
}

function Server({ p }) {
  if (!p.ok) {
    return (
      <p className="cf-mem__note" role="alert">
        :{p.port} — {p.error || 'no per-slot KV data'}
      </p>
    );
  }
  const share = p.capacity > 0 ? p.kv_tokens / p.capacity : null;
  const perAgent = Object.entries(p.agents || {}).sort((a, b) => b[1] - a[1]);
  const nAgents = (p.names || []).length;
  return (
    <div className="cf-kvslots__server">
      <div className="cf-mem__head">
        <span className="cf-mem__title">:{p.port} · {nAgents} agent{nAgents === 1 ? '' : 's'}</span>
        <span className="cf-mem__proj">
          {fmt(p.kv_tokens)} / {fmt(p.capacity)} tokens
          {share != null && <> ({(share * 100).toFixed(1)}%)</>}
        </span>
      </div>
      <div className="cf-risk__tablewrap">
        <table className="cf-risk__table cf-mem__table">
          <thead>
            <tr>
              <th scope="col" className="cf-risk__num">Slot</th>
              <th scope="col">Last agent</th>
              <th scope="col" className="cf-risk__num">KV held</th>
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
      {perAgent.length > 0 && (
        <p className="cf-mem__note">
          Per agent: {perAgent.map(([a, n]) => `${a} ${fmt(n)}`).join(' · ')}
        </p>
      )}
    </div>
  );
}

export default function KvSlotsPanel({ active }) {
  const { servers, loading, error } = useKvSlots(active);
  if (!active) return null;
  return (
    <section className="cf-mem" aria-label="KV cache by slot and agent">
      <div className="cf-mem__head">
        <h3 className="cf-mem__title">KV cache by slot</h3>
        <span className="cf-mem__proj">last agent per slot · live</span>
      </div>
      {loading && servers.length === 0 && !error && (
        <p className="cf-mem__note" role="status">Reading slots…</p>
      )}
      {error && <p className="cf-mem__note" role="alert">Could not read KV slots: {error}</p>}
      {!loading && !error && servers.length === 0 && (
        <p className="cf-mem__note">No llama servers in this roster.</p>
      )}
      {servers.map((p) => <Server key={p.port} p={p} />)}
    </section>
  );
}
