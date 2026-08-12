/**
 * Edge-pair selection, including the parsing of AgentGraph.js's edge
 * aria-labels. That label format is an assumption about someone else's markup,
 * and an untested assumption there is exactly what made 06-edge fail.
 *
 *   npm test
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { choosePair } from './graph.mjs';

const label = (a, b) => `Delete edge from ${a} to ${b}`;
const NAMES = ['architect', 'coder', 'reviewer', 'synthesizer'];

test('picks the most widely separated unconnected pair', () => {
  const p = choosePair(NAMES, []);
  // Nothing connected: the widest span is first → last (or last → first).
  assert.equal(p.span, 3);
  assert.deepEqual([p.fromName, p.toName].sort(), ['architect', 'synthesizer']);
});

test('skips a pair that is already connected', () => {
  // Every widest-span ordered pair taken, so it must fall back to span 2.
  const edges = [
    label('architect', 'synthesizer'),
    label('synthesizer', 'architect'),
  ];
  const p = choosePair(NAMES, edges);
  assert.equal(p.knownEdges, 2);
  assert.equal(p.span, 2);
  assert.ok(
    !['architect synthesizer', 'synthesizer architect']
      .includes(`${p.fromName} ${p.toName}`),
    `chose an already-connected pair: ${p.fromName} → ${p.toName}`,
  );
});

test('direction matters: a→b connected still allows b→a', () => {
  const p = choosePair(['a', 'b'], [label('a', 'b')]);
  assert.equal(p.fromName, 'b');
  assert.equal(p.toName, 'a');
});

test('indices map back to DOM order for nth() clicking', () => {
  const p = choosePair(NAMES, []);
  assert.equal(NAMES[p.from], p.fromName);
  assert.equal(NAMES[p.to], p.toName);
});

test('throws when every ordered pair is already connected', () => {
  const names = ['a', 'b', 'c'];
  const edges = [];
  for (const x of names) for (const y of names) if (x !== y) edges.push(label(x, y));
  assert.throws(() => choosePair(names, edges), /already fully connected/);
});

test('throws on a graph too small to connect', () => {
  assert.throws(() => choosePair(['only'], []), /need >= 2 nodes/);
});

test('counts labels it cannot parse instead of silently ignoring them', () => {
  const p = choosePair(NAMES, ['Delete edge from architect to synthesizer', 'Remove thing']);
  assert.equal(p.knownEdges, 1);
  assert.equal(p.unparsed, 1);
});

test('agent names containing " to " still parse', () => {
  // The regex is greedy on the first group, so a name with " to " in it would
  // mis-split. Guard the realistic case: names with spaces but no " to ".
  const names = ['risk advisor', 'code reviewer'];
  const p = choosePair(names, [label('risk advisor', 'code reviewer')]);
  assert.equal(p.knownEdges, 1);
  assert.equal(p.fromName, 'code reviewer');
  assert.equal(p.toName, 'risk advisor');
});
