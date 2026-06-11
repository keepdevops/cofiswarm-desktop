import { resolveSlotLayout, SLOT_LAYOUT_3, SLOT_LAYOUT_6, isSlotLayout } from './slotLayouts';

const roles = [
  'architect', 'database', 'debugger', 'foreman', 'frontend', 'mlx-scout',
  'optimizer', 'programmer', 'reviewer', 'scout', 'security', 'synthesis', 'tester',
].map(name => ({ name }));

const models = [
  { path: '/m/large/Qwen2.5-14B-Instruct-Q4_K_M.gguf', backend: 'llama' },
  { path: '/m/medium/qwen2.5-coder-7b-instruct-q4_k_m.gguf', backend: 'llama' },
  { path: '/m/large/gemma-2-9b-it-Q4_K_M.gguf', backend: 'llama' },
  { path: '/m/medium/Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf', backend: 'llama' },
  { path: '/m/small/gemma-2-2b-it-Q4_K_M.gguf', backend: 'llama' },
  { path: '/m/MLX/Llama-3.2-1B-Instruct-4bit', backend: 'mlx' },
];

const distinctModels = (roleModels) => new Set(Object.values(roleModels)).size;

test('6-model layout selects all 13 agents across 6 distinct models', () => {
  const { selected, roleModels } = resolveSlotLayout(SLOT_LAYOUT_6, roles, models);
  expect(selected.size).toBe(13);
  expect(distinctModels(roleModels)).toBe(6);
  expect(roleModels.architect).toMatch(/Qwen2\.5-14B/);
  expect(roleModels.scout).toMatch(/gemma-2-2b/);
});

test('3-model layout consolidates 13 agents onto 3 distinct models', () => {
  const { selected, roleModels } = resolveSlotLayout(SLOT_LAYOUT_3, roles, models);
  expect(selected.size).toBe(13);
  expect(distinctModels(roleModels)).toBe(3);
  // reviewer/security move onto the 14B; scout/tester onto the 8B
  expect(roleModels.reviewer).toMatch(/Qwen2\.5-14B/);
  expect(roleModels.scout).toMatch(/Meta-Llama-3\.1-8B/);
});

test('roles whose model is unavailable are skipped, not mis-assigned', () => {
  const noGemma = models.filter(m => !/gemma/.test(m.path));
  const { selected, roleModels } = resolveSlotLayout(SLOT_LAYOUT_6, roles, noGemma);
  expect(selected.has('frontend')).toBe(false); // gemma-9b gone
  expect(roleModels.frontend).toBeUndefined();
  expect(selected.has('architect')).toBe(true); // 14B still present
});

test('isSlotLayout recognizes layout ids only', () => {
  expect(isSlotLayout(SLOT_LAYOUT_3)).toBe(true);
  expect(isSlotLayout(SLOT_LAYOUT_6)).toBe(true);
  expect(isSlotLayout('safe')).toBe(false);
});
