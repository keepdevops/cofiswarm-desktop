import { useState, useRef } from 'react';
import { runDeploy } from './SwarmConfig.deploy.launch';

// useDeploy — launch flow. status: idle → deploying → idle | error.
export function useDeploy({ onDeployed }) {
  const [status, setStatus] = useState('idle');
  const [statusMsg, setStatusMsg] = useState('');
  // Synchronous re-entrancy guard. React `status` is async, so it can't reliably
  // block a second deploy fired before the first render commits — this ref can.
  const deployingRef = useRef(false);

  const reset = () => {
    setStatus('idle');
    setStatusMsg('');
  };

  const deploy = (args) => runDeploy({
    ...args, setStatus, setStatusMsg, deployingRef, onDeployed,
  });

  return { status, statusMsg, deploy, reset };
}
