import { useCallback, useEffect, useRef, useState } from 'react';

// Pan + zoom over a scale-to-fit graph (Message pathways). The view is applied
// on top of AgentGraph's fit: screen' = screen * zoom + pan, so zoom 1 / pan 0
// is exactly the fitted graph and "Fit" just resets to it.
export const VIEW_FIT = Object.freeze({ zoom: 1, x: 0, y: 0 });
export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 4;
const STEP = 1.25;

/** Zoom by `factor` keeping the area point (px, py) fixed under the cursor. */
export function zoomAt(view, factor, px, py) {
  const zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, view.zoom * factor));
  const k = zoom / view.zoom;
  return { zoom, x: px - (px - view.x) * k, y: py - (py - view.y) * k };
}

/**
 * Viewport state + handlers. Drag pans; ⌘/Ctrl+wheel (and trackpad pinch,
 * which arrives as a ctrl wheel) zooms about the pointer, while a plain wheel
 * keeps scrolling the page. `resetKey` changing (a new node set) refits.
 */
export function useGraphViewport(resetKey) {
  const [view, setView] = useState(VIEW_FIT);
  const frameRef = useRef(null);
  const pan = useRef(null);

  useEffect(() => { setView(VIEW_FIT); }, [resetKey]);

  // Native listener: React's wheel handler is passive, so it cannot stop the
  // browser's own ctrl+wheel page zoom.
  useEffect(() => {
    const el = frameRef.current;
    if (!el) return undefined;
    const onWheel = (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const factor = Math.exp(-e.deltaY * 0.002);
      setView((v) => zoomAt(v, factor, e.clientX - r.left, e.clientY - r.top));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const onPointerDown = useCallback((e) => {
    if (e.button !== 0 || !Number.isFinite(e.clientX)) return;
    pan.current = { sx: e.clientX, sy: e.clientY, x: view.x, y: view.y };
    if (typeof e.currentTarget.setPointerCapture === 'function' && Number.isFinite(e.pointerId)) {
      try { e.currentTarget.setPointerCapture(e.pointerId); }
      catch (err) { console.error('useGraphViewport: setPointerCapture failed:', err); }
    }
  }, [view.x, view.y]);

  const onPointerMove = useCallback((e) => {
    const p = pan.current;
    if (!p || !Number.isFinite(e.clientX)) return;
    setView((v) => ({ ...v, x: p.x + (e.clientX - p.sx), y: p.y + (e.clientY - p.sy) }));
  }, []);

  const onPointerUp = useCallback(() => { pan.current = null; }, []);

  // Buttons zoom about the frame centre.
  const zoomBy = useCallback((factor) => {
    const el = frameRef.current;
    const w = el ? el.clientWidth / 2 : 0;
    const h = el ? el.clientHeight / 2 : 0;
    setView((v) => zoomAt(v, factor, w, h));
  }, []);

  return {
    view, frameRef,
    panHandlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp },
    zoomIn: () => zoomBy(STEP), zoomOut: () => zoomBy(1 / STEP), fit: () => setView(VIEW_FIT),
  };
}
