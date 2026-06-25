import React from 'react';
import './FlyingCoficubes.css';

// Each cube flies a different path at a different pace.
const CUBES = [
  { path: 'a', dur: '3.1s', delay: '0s' },
  { path: 'b', dur: '3.8s', delay: '0.4s' },
  { path: 'c', dur: '2.7s', delay: '0.9s' },
  { path: 'a', dur: '4.2s', delay: '1.3s' },
  { path: 'b', dur: '3.4s', delay: '1.8s' },
];

// Animated swarm of CofiCubes shown inside an agent box while it is working.
export default function FlyingCoficubes() {
  const src = `${process.env.PUBLIC_URL || ''}/coficube.png`;
  return (
    <div className="coficube-swarm" role="status" aria-label="Agent working">
      {CUBES.map((c, i) => (
        <img
          key={i}
          src={src}
          alt=""
          aria-hidden="true"
          draggable={false}
          className={`coficube-fly coficube-fly--${c.path}`}
          style={{ animationDuration: c.dur, animationDelay: c.delay }}
        />
      ))}
    </div>
  );
}
