import React from 'react';
import './CofiCubeBadge.css';

// Fixed overlay rendered in the top-right corner, in front of the app.
export default function CofiCubeBadge() {
  return (
    <img
      src={`${process.env.PUBLIC_URL || ''}/coficube.png`}
      alt="CofiCube"
      className="coficube-badge"
      draggable={false}
    />
  );
}
