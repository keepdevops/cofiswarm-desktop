import CoordinatorLayout from './coordinator/CoordinatorLayout';

export const LAYOUTS = {
  coordinator: { label: '☕ Coordinator', component: CoordinatorLayout },
};

export const THEMES = {
  dark:      { label: '☾ Dark' },
  light:     { label: '☀ Light' },
  overdrive: { label: '⚡ Overdrive' },
  synthwave: { label: '🌊 Synthwave' },
  cobalt:            { label: '💎 Cobalt' },
  greyscale:         { label: '◈ Greyscale' },
  'cvd-blue-orange':        { label: '⬡ CVD: Protanopia/Deuteranopia' },
  'cvd-teal-charcoal':     { label: '⬡ CVD: Tritanopia' },
  'cvd-amber':              { label: '⬡ CVD: Achromatopsia' },
  'cvd-light-blue-orange':  { label: '⬡ CVD Light: Protanopia/Deuteranopia' },
  'cvd-light-tritanopia':   { label: '⬡ CVD Light: Tritanopia' },
  'cvd-light-amber':        { label: '⬡ CVD Light: Achromatopsia' },
};
