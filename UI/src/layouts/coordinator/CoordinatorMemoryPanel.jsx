import React from 'react';
import { usagePct } from './metricHistory';

/**
 * Per-server memory panel for the Choose Coordinator Agents step. Always on
 * (unlike RiskAdvisor, which only appears under memory pressure): it shows the
 * proxy's `budget` for the roster, plus a live KV-fill bar per server while a
 * run streams. Presentational only — `cf-*` design tokens, no hardcoded colors.
 * Nothing is estimated here: pool totals come from `pools` (they include
 * reserved memory and per-server overhead, so group weights must NOT be summed
 * into them), per-server rows from `groups`.
 *
 * Live KV reuses the app-wide `/api/pressure` feed (kvReadings) rather than a
 * second poller: each reading carries { port, usage, slots_busy, slots_total }.
 * A group matches the reading on its port.
 *
 * Props:
 *  - budget: the proxy's `budget` (ConfigureBudget; null = none yet).
 *  - servers: the plan's servers, to name each group's model/backend/slots.
 *  - offline: the proxy could not be reached; say so and show no numbers.
 *  - loading: a newer plan is in flight; the numbers stay but are marked "updating".
 *  - error: why there is no budget (a plan that could not judge); shown as such.
 *  - kvReadings: useKvPoller() readings array (per-port live KV usage).
 */

const gb = (n) => `${(Number(n) || 0).toFixed(1)}G`;

// Why there is nothing to size, in words; null = say nothing.
const REASON_NOTE = {
  off: 'Memory budget is turned off',
  'nothing to size': null,
};

function Note({ children }) {
  return (
    <section className="cf-mem" aria-label="Per-model memory cost and reclaim">
      <p className="cf-mem__note" role="status">{children}</p>
    </section>
  );
}

function LiveKv({ reading }) {
  const pct = reading ? usagePct(reading) : null; // null = unknown (MLX/down)
  if (pct == null) {
    return <span className="cf-mem__na" title="No live KV — MLX/vLLM or server unreachable">n/a</span>;
  }
  const clamped = Math.max(0, Math.min(100, pct));
  const hot = clamped >= 60;
  const busy = reading.slots_busy, tot = reading.slots_total;
  return (
    <div className="cf-mem__kv" title={reading.kv_total ? `${reading.kv_used} / ${reading.kv_total} tok in cache` : undefined}>
      <div className="cf-mem__bar">
        <div className={`cf-mem__barfill${hot ? ' cf-mem__barfill--hot' : ''}`}
          style={{ width: `${clamped}%` }} />
      </div>
      <span className="cf-mem__kvlabel">
        {clamped}%{busy != null && tot != null && <> · {busy}/{tot}</>}
      </span>
    </div>
  );
}

function Pools({ pools }) {
  // A pool the proxy could not size (usable 0) says nothing; skip it.
  const shown = Object.entries(pools || {}).filter(([, p]) => p.usable_gb > 0);
  if (shown.length === 0) return null;
  return (
    <ul className="cf-mem__pools" aria-label="Memory pools">
      {shown.map(([name, p]) => (
        <li key={name}>
          <strong>{name}</strong>: {p.weights_gb.toFixed(1)} GB weights + {p.kv_gb.toFixed(1)} GB KV
          {' '}of {p.usable_gb.toFixed(1)} GB
        </li>
      ))}
    </ul>
  );
}

export default function CoordinatorMemoryPanel({
  budget = null, servers = [], offline = false, loading = false, error = null, kvReadings = [],
}) {
  if (offline) return <Note>The proxy is offline, so memory cannot be planned. Start it to see the budget.</Note>;
  if (!budget) return error ? <Note>Memory cannot be planned: {error}</Note> : null;
  const groups = budget.groups;
  if (budget.reason in REASON_NOTE) {
    return REASON_NOTE[budget.reason] ? <Note>{REASON_NOTE[budget.reason]}</Note> : null;
  }
  if (!budget.host_known) return <Note>Memory budget unknown on this host</Note>;
  if (groups.length === 0) return null;
  // Most-reclaimable first — that's the actionable order on a tight host.
  const rows = [...groups].sort((a, b) => (b.weights_gb + b.kv_gb) - (a.weights_gb + a.kv_gb));
  const headroom = budget.budget_gb - budget.projected_gb;
  const serverAt = (port) => servers.find((s) => s.port === port);

  return (
    <section className="cf-mem" aria-label="Per-model memory cost and reclaim">
      <div className={`cf-mem__head${loading ? ' cf-mem--stale' : ''}`} aria-busy={loading ? 'true' : undefined}>
        <h3 className="cf-mem__title">Memory by model group</h3>
        <span className="cf-mem__proj">
          ~{budget.projected_gb.toFixed(1)} GB projected · budget {budget.budget_gb.toFixed(0)} GB
          {' '}· ~{headroom.toFixed(1)} GB headroom
          {loading && <span className="cf-mem__updating"> · updating…</span>}
        </span>
      </div>
      <Pools pools={budget.pools} />

      <div className="cf-risk__tablewrap">
        <table className="cf-risk__table cf-mem__table">
          <thead>
            <tr>
              <th scope="col">Group</th>
              <th scope="col" className="cf-risk__num">Weights</th>
              <th scope="col" className="cf-risk__num">KV</th>
              <th scope="col" className="cf-risk__num">Context</th>
              <th scope="col" className="cf-risk__num">Drop frees</th>
              <th scope="col">Live KV</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((g) => {
              const server = serverAt(g.port);
              const reading = Array.isArray(kvReadings)
                ? kvReadings.find((r) => r.port === g.port) || null : null;
              return (
                <tr key={g.port}>
                  <td>
                    <strong>{g.model || server?.model || `port ${g.port}`}</strong>{' '}
                    <span className="cf-risk__eng">[{g.backend || server?.backend || g.pool}]</span>
                    {g.reserved && <>{' '}<span className="cf-mem__count">reserved</span></>}
                    {g.agents?.length > 0 && <><br /><span className="cf-mem__count">{g.agents.join(', ')}</span></>}
                    {server?.parallel != null && <>{' '}<span className="cf-mem__count">×{server.parallel}</span></>}
                  </td>
                  <td className="cf-risk__num">{gb(g.weights_gb)}</td>
                  <td className="cf-risk__num">{g.kv_gb.toFixed(2)}G</td>
                  <td className="cf-risk__num" title={g.note || undefined}>
                    {g.reserved ? '—' : g.shrunk ? `${g.ctx} (asked ${g.requested_ctx})` : g.ctx}
                  </td>
                  <td className="cf-risk__num cf-mem__reclaim">~{gb(g.weights_gb + g.kv_gb)}</td>
                  <td><LiveKv reading={reading} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <p className="cf-mem__note">
        The proxy sized this roster against {budget.tight_pool || 'the host'} memory. Weights
        dominate on a tight host — the biggest wins come from dropping a group, not lowering
        context. “Drop frees” = the group’s weight file + its KV. Live KV is the running cache
        fill (n/a for MLX).
      </p>
    </section>
  );
}
