import { smallerModelsFor } from './coordinatorAutotuneModels';

// Downgrade candidates must be chat models. The catalog also lists embedding
// GGUFs (RAG's nomic-embed-text); proposing one would boot a chat agent on a
// model that cannot generate.
describe('smallerModelsFor', () => {
  const models = [
    { path: '/m/medium/Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf', backend: 'llama', size_bytes: 4.9e9 },
    { path: '/m/small/gemma-2-2b-it-Q4_K_M.gguf', backend: 'llama', size_bytes: 1.7e9 },
    { path: '/m/embed/nomic-embed-text-v1.5.f16.gguf', backend: 'llama', size_bytes: 0.27e9 },
    { path: '/m/bge-small-en-v1.5-q8_0.gguf', backend: 'llama', size_bytes: 0.03e9 },
  ];
  const group = { engine: 'llama', modelPath: models[0].path };

  it('never proposes an embedding model', () => {
    const paths = smallerModelsFor(group, models, 4.9).map((c) => c.path);
    expect(paths).toEqual(['/m/small/gemma-2-2b-it-Q4_K_M.gguf']);
  });
});
