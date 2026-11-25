import React from 'react';
import './ReopenedRunNotice.css';

/**
 * Under the composer: the answers on screen are not part of the next prompt. The
 * element stays when empty, so the text is announced and the composer does not move.
 * Recall may still find those answers, so the notice never denies that.
 */
export default function ReopenedRunNotice({ show, recall }) {
  return (
    <p className="cf-reopened" role="status">
      {show && `The next prompt will not include the answers above${recall ? ' unless recall finds them' : ''}.`}
    </p>
  );
}
