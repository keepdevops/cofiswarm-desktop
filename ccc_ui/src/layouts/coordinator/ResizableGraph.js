import React, { useState, useRef, useCallback, useEffect } from 'react';

const KEY_STEP = 24;
// Transcript slice kept under the canvas. 120px already filled a short
// workspace, so the cap equalled the current height and a drag could not grow it.
const BODY_FLOOR = 72;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function readStored(key, fallback) {
  try {
    const v = parseInt(localStorage.getItem(key), 10);
    return Number.isFinite(v) ? v : fallback;
  } catch (err) {
    console.error('ResizableGraph: localStorage read failed:', err);
    return fallback;
  }
}

function persist(key, v) {
  try {
    localStorage.setItem(key, String(Math.round(v)));
  } catch (err) {
    console.error('ResizableGraph: localStorage write failed:', err);
  }
}

/**
 * Largest graph height that still leaves a slice of the workspace transcript.
 * Configure (no session column) falls back to `fallback`. A zero-sized layout
 * (jsdom, or before the first paint) does the same.
 */
export function measureGraphMax(frame, fallback, min) {
  if (!frame) return fallback;
  const session = frame.closest('.cf-session');
  const body = session?.querySelector('.cf-session__body');
  const area = frame.querySelector('.cf-graph-area');
  if (!session || !body || !area) return fallback;
  if (session.clientHeight <= 0 || area.clientHeight <= 0) return fallback;
  const overflow = Math.max(0, session.scrollHeight - session.clientHeight);
  const slack = Math.max(0, body.clientHeight - BODY_FLOOR);
  const short = Math.max(0, BODY_FLOOR - body.clientHeight);
  return Math.max(min, Math.min(fallback, area.clientHeight + slack - overflow - short));
}

/**
 * Height control for a scale-to-fit graph. The drag bar sits under the canvas
 * and reuses the column-splitter grip. Height is a CSS variable on this frame
 * so the graph area keeps overflow:hidden (no scrollbar feedback loop).
 * Persisted the same way as the roster column width.
 */
export default function ResizableGraph({
  children, initial = 240, min = 160, max = 1200,
  storageKey = 'cf-live-graph-height', label = 'Resize graph',
}) {
  const [height, setHeight] = useState(() => clamp(readStored(storageKey, initial), min, max));
  const frameRef = useRef(null);
  const dragging = useRef(false);
  const origin = useRef(null);

  const cap = useCallback(
    () => measureGraphMax(frameRef.current, max, min),
    [max, min],
  );

  useEffect(() => {
    const fit = () => setHeight((h) => clamp(h, min, cap()));
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [min, cap]);

  const onPointerDown = useCallback((e) => {
    if (!Number.isFinite(e.clientY)) return;
    dragging.current = true;
    origin.current = { y: e.clientY, h: height };
    e.preventDefault();
    const target = e.currentTarget;
    if (target && typeof target.setPointerCapture === 'function' && Number.isFinite(e.pointerId)) {
      try {
        target.setPointerCapture(e.pointerId);
      } catch (err) {
        console.error('ResizableGraph: setPointerCapture failed:', err);
      }
    }
    const move = (ev) => {
      if (!dragging.current || !origin.current || !Number.isFinite(ev.clientY)) return;
      const next = origin.current.h + (ev.clientY - origin.current.y);
      setHeight(clamp(next, min, cap()));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (!dragging.current) return;
      dragging.current = false;
      origin.current = null;
      setHeight((h) => { persist(storageKey, h); return h; });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }, [height, min, cap, storageKey]);

  const onKeyDown = useCallback((e) => {
    let next = null;
    if (e.key === 'ArrowUp') next = height - KEY_STEP;
    else if (e.key === 'ArrowDown') next = height + KEY_STEP;
    if (next === null) return;
    e.preventDefault();
    const h = clamp(next, min, cap());
    setHeight(h);
    persist(storageKey, h);
  }, [height, min, cap, storageKey]);

  return (
    <div
      ref={frameRef}
      className="cf-graph-resize"
      style={{ '--cf-graph-h': `${height}px` }}
    >
      {children}
      <div
        className="cf-graph-resize__bar"
        role="separator"
        aria-orientation="horizontal"
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={height}
        tabIndex={0}
        onPointerDown={onPointerDown}
        onKeyDown={onKeyDown}
      >
        <span className="cf-split__grip" aria-hidden="true" />
      </div>
    </div>
  );
}
