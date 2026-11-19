import React from 'react';
import { backendFixHint, groupBackendProblems } from './backendModelCheck';

/**
 * Agents whose backend cannot load their model, shown before Launch (which
 * refuses them; see useCoordinatorWiring). The Stack engine switch rewrites
 * every agent's backend but not its model, so after a switch to MLX the whole
 * GGUF roster lands here, one line per backend, instead of reaching the proxy
 * and failing its pre-flight.
 */
export default function BackendMismatchNotice({ problems, models }) {
  const groups = groupBackendProblems(problems);
  if (groups.length === 0) return null;
  return (
    <div className="cf-deploy-status cf-deploy-status--error" role="alert">
      {groups.map(({ backend, message, names }) => (
        <p key={backend}>
          Launch will refuse {names.join(', ')}. {message} {backendFixHint(backend, models)}
          {' '}Edit {names.length === 1 ? 'the agent' : 'those agents'}, or switch the Stack engine back.
        </p>
      ))}
    </div>
  );
}
