import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { clamp, readStoredNumber, writeStoredNumber } from './resizableStorage';

const LABEL = 'FloatingPanel';
const MIN_W = 320;
const MIN_H = 220;
// Keep this much of the panel on screen so the title bar can always be grabbed.
const KEEP = 80;

const read = (key, fallback) => readStoredNumber(key, fallback, LABEL);
const write = (key, v) => writeStoredNumber(key, v, LABEL, { round: true });

/** Clamp a rect so its title bar stays reachable inside a `vw`×`vh` viewport. */
export function keepOnScreen(rect, vw, vh) {
  const w = clamp(rect.w, MIN_W, Math.max(MIN_W, vw));
  const h = clamp(rect.h, MIN_H, Math.max(MIN_H, vh));
  return {
    w, h,
    x: clamp(rect.x, KEEP - w, Math.max(0, vw - KEEP)),
    y: clamp(rect.y, 0, Math.max(0, vh - 40)),
  };
}

function initialRect(storageKey) {
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;
  const w = read(`${storageKey}-w`, Math.min(720, vw - 48));
  const h = read(`${storageKey}-h`, Math.min(420, vh - 48));
  return keepOnScreen({
    x: read(`${storageKey}-x`, vw - w - 24),
    y: read(`${storageKey}-y`, 24),
    w, h,
  }, vw, vh);
}

/**
 * A detached, free-floating window over the page: drag the title bar to move
 * it, drag the bottom-right corner to resize it, Dock to put it back. Portalled
 * to the layout root (where the --cf-* tokens live), else document.body, so the
 * screen it came from cannot clip it; position:fixed escapes overflow.
 * Position and size persist per `storageKey` (a per-viewer convenience).
 */
export default function FloatingPanel({ title, onDock, storageKey, children }) {
  const [rect, setRect] = useState(() => initialRect(storageKey));
  const panelRef = useRef(null);
  const drag = useRef(null);
  const anchorRef = useRef(null);
  const [host, setHost] = useState(null);
  useEffect(() => {
    setHost(anchorRef.current?.closest('.layout-coordinator') || document.body);
  }, []);

  const persist = useCallback((r) => {
    ['x', 'y', 'w', 'h'].forEach((k) => write(`${storageKey}-${k}`, r[k]));
  }, [storageKey]);

  // Native corner resize (CSS `resize: both`) changes the box, not our state.
  // The window is drawn once `host` is known, so observe it from then on.
  useEffect(() => {
    const el = panelRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => {
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      setRect((r) => {
        if (!w || !h || (r.w === w && r.h === h)) return r;
        const next = { ...r, w, h };
        persist(next);
        return next;
      });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [persist, host]);

  useEffect(() => {
    const fit = () => setRect((r) => keepOnScreen(r, window.innerWidth, window.innerHeight));
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);

  const onPointerDown = useCallback((e) => {
    if (e.button !== 0 || !Number.isFinite(e.clientX)) return;
    if (e.target.closest && e.target.closest('button')) return;
    e.preventDefault();
    drag.current = { sx: e.clientX, sy: e.clientY, x: rect.x, y: rect.y };
    if (typeof e.currentTarget.setPointerCapture === 'function' && Number.isFinite(e.pointerId)) {
      try { e.currentTarget.setPointerCapture(e.pointerId); }
      catch (err) { console.error('FloatingPanel: setPointerCapture failed:', err); }
    }
  }, [rect.x, rect.y]);

  const onPointerMove = useCallback((e) => {
    const d = drag.current;
    if (!d || !Number.isFinite(e.clientX)) return;
    setRect((r) => keepOnScreen(
      { ...r, x: d.x + (e.clientX - d.sx), y: d.y + (e.clientY - d.sy) },
      window.innerWidth, window.innerHeight,
    ));
  }, []);

  const onPointerUp = useCallback(() => {
    if (!drag.current) return;
    drag.current = null;
    setRect((r) => { persist(r); return r; });
  }, [persist]);

  const anchor = <span ref={anchorRef} hidden />;
  if (!host) return anchor;
  return <>{anchor}{createPortal(
    <div ref={panelRef} className="cf-float" role="dialog" aria-label={title}
      style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}>
      <div className="cf-float__bar" onPointerDown={onPointerDown} onPointerMove={onPointerMove}
        onPointerUp={onPointerUp} onPointerCancel={onPointerUp} title="Drag to move">
        <span className="cf-float__title">{title}</span>
        <button type="button" className="cf-graph-zoom__btn" onClick={onDock}
          aria-label={`Dock ${title}`}>Dock</button>
      </div>
      <div className="cf-float__body">{children}</div>
    </div>,
    host,
  )}</>;
}
