import { useCallback } from 'react';

export function useAppCallbacks({ showToast }) {
  const onModeWarning = useCallback((warnings) => {
    showToast(warnings[0], 'warn');
  }, [showToast]);

  const onMemoryPressureWarning = useCallback((pressure) => {
    const msg = pressure.warnings[0] || 'Elevated memory pressure';
    const hint = pressure.suggestFlatMode
      ? ' — try flat mode or Auto-tune in Configure Agents'
      : pressure.suggestSafeProfile ? ' — try Auto-tune in Configure Agents' : '';
    showToast(`${msg}${hint}`, 'warn');
  }, [showToast]);

  return { onModeWarning, onMemoryPressureWarning };
}
