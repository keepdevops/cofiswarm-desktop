import { useState, useCallback, useEffect, useRef } from 'react';

const STORAGE_KEY = 'swarmforge-panels';
const DEFAULTS = { left: 300, right: 340 };
const LIMITS = { left: [200, 520], right: [240, 560] };

function clamp(v, [min, max]) {
  return Math.min(max, Math.max(min, v));
}

function readStored() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw);
    return {
      left: clamp(Number(parsed.left) || DEFAULTS.left, LIMITS.left),
      right: clamp(Number(parsed.right) || DEFAULTS.right, LIMITS.right),
    };
  } catch (err) {
    console.error('useResizablePanels: failed to read stored widths:', err);
    return { ...DEFAULTS };
  }
}

/**
 * Drag-to-resize state for the SwarmForge left/right sidebars.
 * Widths persist to localStorage and are clamped to sane limits.
 * `startDrag(side)` returns an onMouseDown handler for a divider.
 */
export function useResizablePanels() {
  const [widths, setWidths] = useState(readStored);
  const drag = useRef(null); // { side, startX, startWidth }

  const startDrag = useCallback((side) => (e) => {
    if (side !== 'left' && side !== 'right') {
      console.error('useResizablePanels: invalid side:', side);
      return;
    }
    e.preventDefault();
    drag.current = { side, startX: e.clientX, startWidth: widths[side] };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }, [widths]);

  useEffect(() => {
    function onMove(e) {
      const d = drag.current;
      if (!d) return;
      // Left divider grows with cursor; right divider grows against it.
      const delta = d.side === 'left' ? e.clientX - d.startX : d.startX - e.clientX;
      const next = clamp(d.startWidth + delta, LIMITS[d.side]);
      setWidths(w => (w[d.side] === next ? w : { ...w, [d.side]: next }));
    }
    function onUp() {
      if (!drag.current) return;
      drag.current = null;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      setWidths(w => {
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(w));
        } catch (err) {
          console.error('useResizablePanels: failed to persist widths:', err);
        }
        return w;
      });
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const [collapsed, setCollapsed] = useState({ left: false, right: false });
  const toggle = useCallback((side) => {
    setCollapsed(c => ({ ...c, [side]: !c[side] }));
  }, []);

  return { widths, collapsed, startDrag, toggle };
}
