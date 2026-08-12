import React, { useMemo } from 'react';

// The two tracked measurements each get one fixed color (design tokens): cache
// usage % is accent blue, throughput is gold — so a series is identifiable at a
// glance regardless of its current value.
const CACHE_COLOR = 'var(--cf-blue)';
const TPS_COLOR = 'var(--cf-gold)';

// The plot SVG uses a normalized 0..100 viewBox and stretches to fill its
// container (preserveAspectRatio:none). Only grid lines and the two data paths
// live in the SVG — axis numbers are HTML overlays so they never distort with
// the container width. Strokes use vector-effect:non-scaling-stroke to stay
// crisp under the non-uniform scale.
const VB = 100;

// Build an SVG path for one series, breaking the line wherever a value is null
// (a gap) so we never draw across missing samples. `points` are scaled {x,y} or
// null, in a 0..100 coordinate space.
function pathFrom(points) {
  let d = '';
  let pen = false;
  points.forEach((p) => {
    if (!p) { pen = false; return; }
    d += `${pen ? 'L' : 'M'} ${p.x.toFixed(2)} ${p.y.toFixed(2)} `;
    pen = true;
  });
  return d.trim();
}

/**
 * Two-series running-history chart for the Workspace "Agents" tab.
 *   - Cache usage % on a fixed 0–100 scale, colored via barColor (so the line
 *     agrees with the row's bar).
 *   - Throughput (tokens/sec or running requests) auto-scaled to its own max.
 * Renders an explicit "collecting…" state until it has ≥2 points, so an idle or
 * just-opened chart never shows a silent blank SVG.
 *
 * @param {Array<{t:number, usage:?number, tps:?number}>} samples
 * @param {string} tpsLabel  short label for the throughput series
 */
export default function MetricChart({ samples = [], tpsLabel = 'tok/s' }) {
  const view = useMemo(() => {
    const n = samples.length;
    if (n < 2) return null;

    const usages = samples.map((s) => (Number.isFinite(s.usage) ? s.usage : null));
    const tpses = samples.map((s) => (Number.isFinite(s.tps) ? s.tps : null));
    const rawMaxTps = Math.max(0, ...tpses.filter((v) => v != null));
    const maxTps = rawMaxTps > 0 ? Math.ceil(rawMaxTps) : 1; // min 1 to avoid /0

    const xAt = (i) => (i / (n - 1)) * VB;
    const usagePts = usages.map((v, i) => (v == null ? null : { x: xAt(i), y: (1 - v / 100) * VB }));
    const tpsPts = tpses.map((v, i) => (v == null ? null : { x: xAt(i), y: (1 - v / maxTps) * VB }));

    return {
      usagePath: pathFrom(usagePts),
      tpsPath: pathFrom(tpsPts),
      lastUsage: [...usages].reverse().find((v) => v != null) ?? null,
      lastTps: 
        [...tpses].reverse().find((v) => v != null && v > 0) ??
        [...tpses].reverse().find((v) => v != null) ??
        null,
      maxTps,
    };
  }, [samples]);

  if (!view) {
    return (
      <div className="cf-chart cf-chart--empty" role="img" aria-label="Collecting history">
        <span className="cf-chart__collecting">Collecting history…</span>
      </div>
    );
  }

  return (
    <div className="cf-chart">
      <div className="cf-chart__plot">
        <svg
          className="cf-chart__svg"
          viewBox={`0 0 ${VB} ${VB}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={`Cache usage and ${tpsLabel} history`}
        >
          {[0, 50, 100].map((y) => (
            <line key={y} className="cf-chart__grid" x1="0" y1={y} x2={VB} y2={y} />
          ))}
          <path className="cf-chart__line" d={view.tpsPath} stroke={TPS_COLOR} />
          <path className="cf-chart__line" d={view.usagePath} stroke={CACHE_COLOR} />
        </svg>
        {/* Axis numbers as HTML so they don't stretch with the plot. */}
        <span className="cf-chart__axis cf-chart__axis--tl">100</span>
        <span className="cf-chart__axis cf-chart__axis--bl">0</span>
        <span className="cf-chart__axis cf-chart__axis--tr">{view.maxTps}</span>
      </div>

      <div className="cf-chart__legend">
        <span className="cf-chart__key">
          <i className="cf-chart__swatch" style={{ background: CACHE_COLOR }} />
          Cache {view.lastUsage != null ? `${view.lastUsage}%` : '—'}
        </span>
        <span className="cf-chart__key">
          <i className="cf-chart__swatch" style={{ background: TPS_COLOR }} />
          {tpsLabel} {view.lastTps != null ? Math.round(view.lastTps) : '—'}
        </span>
      </div>
    </div>
  );
}
