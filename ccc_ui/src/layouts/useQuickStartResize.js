import { useState, useCallback, useEffect, useRef } from 'react';

const KEY = 'swarmforge-quickstart-w';
const MIN = 220;
const MAX = 460;
const DEF = 292;

const clamp = v => Math.min(MAX, Math.max(MIN, v));

function readStored() {
  try {
    const v = Number(localStorage.getItem(KEY));
    return v ? clamp(v) : DEF;
  } catch (err) {
    console.error('useQuickStartResize: read failed:', err);
    return DEF;
  }
}

/**
 * Drag-to-resize width for the SwarmForge Quick Start column.
 * `startDrag` is the divider's onMouseDown handler; width persists to localStorage.
 */
export function useQuickStartResize() {
  const [width, setWidth] = useState(readStored);
  const drag = useRef(null); // { startX, startWidth }

  const startDrag = useCallback((e) => {
    e.preventDefault();
    drag.current = { startX: e.clientX, startWidth: width };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }, [width]);

  useEffect(() => {
    function onMove(e) {
      const d = drag.current;
      if (!d) return;
      const next = clamp(d.startWidth + (e.clientX - d.startX));
      setWidth(w => (w === next ? w : next));
    }
    function onUp() {
      if (!drag.current) return;
      drag.current = null;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      setWidth(w => {
        try {
          localStorage.setItem(KEY, String(w));
        } catch (err) {
          console.error('useQuickStartResize: persist failed:', err);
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

  return { width, startDrag };
}
