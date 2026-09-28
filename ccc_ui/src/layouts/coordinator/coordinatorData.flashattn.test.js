import { rolesToAgents, nodesToAgents } from './coordinatorData';

// The proxy boots a flash_attn server with a q8_0 KV cache (~0.65× f16), and an
// existing role deploys with its full swarm-config definition — flash_attn
// included. The wizard roster feeds the OOM gate, so it must carry the flag or
// every flash_attn group is charged the f16 rate (Qwen-14B @32k: 5.76 vs 3.74 GB).
describe('wizard agents carry flash_attn from the live role', () => {
  const roles = [
    { name: 'openhands', engine: 'llama', context: 32768, flash_attn: true },
    { name: 'scout', engine: 'llama', context: 2048 },
  ];

  it('rolesToAgents copies flash_attn', () => {
    const [oh, scout] = rolesToAgents(roles);
    expect(oh.flash_attn).toBe(true);
    expect(scout.flash_attn).toBeUndefined();
  });

  it('nodesToAgents takes flash_attn from the live role by name', () => {
    const nodes = [{ name: 'openhands', model: '/m/q.gguf', backend: 'llama' }];
    expect(nodesToAgents(nodes, roles)[0].flash_attn).toBe(true);
  });

  it('a drawn-only node has no flash_attn (deploys without it)', () => {
    const nodes = [{ name: 'fresh', model: '/m/q.gguf', backend: 'llama', flash_attn: true }];
    expect(nodesToAgents(nodes, roles)[0].flash_attn).toBeUndefined();
  });
});
