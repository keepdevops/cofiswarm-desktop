import { useEffect, useRef, useState } from 'react';

export function useAppState({ error, showToast }) {
  const [showHelp, setShowHelp] = useState(false);
  const prevErrorRef = useRef(null);

  useEffect(() => {
    if (error && error !== prevErrorRef.current) {
      const msg = error.includes('Coordinator offline')
        ? 'Swarm not running — open CONFIGURE and launch the swarm.'
        : `ERROR: ${error}`;
      showToast(msg, 'error');
    }
    prevErrorRef.current = error;
  }, [error, showToast]);

  return { showHelp, setShowHelp };
}
