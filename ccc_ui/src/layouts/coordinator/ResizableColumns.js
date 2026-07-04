import React, { useState, useRef, useCallback } from 'react';

const STORAGE_KEY = 'cf-roster-width';
const KEY_STEP = 24;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function readStored(fallback) {
  try {
    const v = parseInt(localStorage.getItem(STORAGE_KEY), 10);
    return Number.isFinite(v) ? v : fallback;
  } catch (err) {
    console.error('ResizableColumns: localStorage read failed:', err);
    return fallback;
  }
}

function persist(v) {
  try {
    localStorage.setItem(STORAGE_KEY, String(v));
  } catch (err) {
    console.error('ResizableColumns: localStorage write failed:', err);
  }
}

/**
 * Two columns with a draggable vertical divider between them. The left column's
 * width is user-controlled (px, clamped so the right column keeps usable room),
 * persisted to localStorage, and adjustable via the keyboard for accessibility.
 * The width is exposed as the `--cf-left` custom property so a media query can
 * override it when the layout stacks on narrow screens.
 */
export default function ResizableColumns({
  left, right, initial = 300, min = 220, rightMin = 340,
}) {
  const [width, setWidth] = useState(() => readStored(initial));
  const containerRef = useRef(null);
  const dragging = useRef(false);

  const maxWidth = useCallback(() => {
    const el = containerRef.current;
    // Fall back to a sane total when the container hasn't been measured yet
    // (initial layout, or environments like jsdom that report 0).
    const measured = el ? el.clientWidth : 0;
    const total = Number.isFinite(measured) && measured > 0 ? measured : 900;
    return Math.max(min, total - rightMin);
  }, [min, rightMin]);

  const onPointerMove = useCallback((e) => {
    if (!dragging.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    setWidth(clamp(e.clientX - rect.left, min, maxWidth()));
  }, [min, maxWidth]);

  const stopDrag = useCallback(() => {
    if (!dragging.current) return;
    dragging.current = false;
    setWidth((w) => { persist(w); return w; });
  }, []);

  const onPointerDown = useCallback((e) => {
    dragging.current = true;
    e.preventDefault();
    if (typeof e.target.setPointerCapture === 'function') {
      try {
        e.target.setPointerCapture(e.pointerId);
      } catch (err) {
        console.error('ResizableColumns: setPointerCapture failed:', err);
      }
    }
  }, []);

  const onKeyDown = useCallback((e) => {
    let next = null;
    if (e.key === 'ArrowLeft') next = width - KEY_STEP;
    else if (e.key === 'ArrowRight') next = width + KEY_STEP;
    if (next === null) return;
    e.preventDefault();
    const w = clamp(next, min, maxWidth());
    setWidth(w);
    persist(w);
  }, [width, min, maxWidth]);

  return (
    <div
      ref={containerRef}
      className="cf-split"
      style={{ '--cf-left': `${width}px` }}
      onPointerMove={onPointerMove}
      onPointerUp={stopDrag}
      onPointerLeave={stopDrag}
    >
      <div className="cf-split__left">{left}</div>
      <div
        className="cf-split__bar"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize panels"
        tabIndex={0}
        onPointerDown={onPointerDown}
        onKeyDown={onKeyDown}
      >
        <span className="cf-split__grip" aria-hidden="true" />
      </div>
      <div className="cf-split__right">{right}</div>
    </div>
  );
}
