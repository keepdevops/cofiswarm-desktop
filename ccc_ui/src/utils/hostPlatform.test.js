import {
  isLinuxHost,
  offerMlxInUi,
  selectableBackends,
  visibleCacheKinds,
  mockHostNavigator,
} from './hostPlatform';

const LINUX = {
  platform: 'Linux x86_64',
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36',
};
const LINUX_UA_DATA = {
  platform: '',
  userAgent: '',
  userAgentData: { platform: 'Linux' },
};
const DARWIN = {
  platform: 'MacIntel',
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15',
};
const DARWIN_UA_DATA = {
  platform: '',
  userAgent: '',
  userAgentData: { platform: 'macOS' },
};
const ANDROID = {
  platform: 'Linux armv8l',
  userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36',
};

const BACKENDS = [
  { id: 'llama', label: 'llama.cpp' },
  { id: 'vllm', label: 'vLLM' },
  { id: 'mlx', label: 'MLX' },
];
const KINDS = [
  { backend: 'kv', label: 'KV CACHE' },
  { backend: 'mlx', label: 'MLX CACHE' },
  { backend: 'vllm', label: 'vLLM CACHE' },
];

afterEach(() => mockHostNavigator(null));

test('isLinuxHost is true for X11 Linux and userAgentData Linux', () => {
  expect(isLinuxHost(LINUX)).toBe(true);
  expect(isLinuxHost(LINUX_UA_DATA)).toBe(true);
});

test('isLinuxHost is false for Darwin / macOS', () => {
  expect(isLinuxHost(DARWIN)).toBe(false);
  expect(isLinuxHost(DARWIN_UA_DATA)).toBe(false);
});

test('Android UA containing Linux is not treated as the Linux desktop gate', () => {
  expect(isLinuxHost(ANDROID)).toBe(false);
});

test('offerMlxInUi is the inverse of isLinuxHost', () => {
  expect(offerMlxInUi(LINUX)).toBe(false);
  expect(offerMlxInUi(DARWIN)).toBe(true);
});

test('selectableBackends drops mlx on Linux unless it is the current value', () => {
  expect(selectableBackends(BACKENDS, { nav: LINUX }).map((b) => b.id)).toEqual(['llama', 'vllm']);
  expect(selectableBackends(BACKENDS, { nav: LINUX, currentId: 'mlx' }).map((b) => b.id))
    .toEqual(['llama', 'vllm', 'mlx']);
  expect(selectableBackends(BACKENDS, { nav: DARWIN }).map((b) => b.id)).toEqual(['llama', 'vllm', 'mlx']);
});

test('visibleCacheKinds omits the mlx family on Linux only', () => {
  expect(visibleCacheKinds(KINDS, LINUX).map((k) => k.backend)).toEqual(['kv', 'vllm']);
  expect(visibleCacheKinds(KINDS, DARWIN).map((k) => k.backend)).toEqual(['kv', 'mlx', 'vllm']);
});

test('mockHostNavigator is what components read when they omit nav', () => {
  mockHostNavigator(LINUX);
  expect(offerMlxInUi()).toBe(false);
  mockHostNavigator(DARWIN);
  expect(offerMlxInUi()).toBe(true);
});
