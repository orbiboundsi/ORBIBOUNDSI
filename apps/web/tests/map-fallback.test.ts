import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isFatalMapInitializationError } from '../lib/map-fallback';

const styleUrl = 'https://demotiles.maplibre.org/style.json';

test('recognizes a WebGL context-loss event as fatal', () => {
  assert.equal(
    isFatalMapInitializationError({ type: 'webglcontextlost', originalEvent: {} }, styleUrl),
    true,
  );
  assert.equal(
    isFatalMapInitializationError(new Error('WebGL context was lost'), styleUrl),
    true,
  );
});

test('recognizes initial stylesheet load and parse failures', () => {
  assert.equal(
    isFatalMapInitializationError({ error: { message: 'HTTP 503', url: styleUrl } }, styleUrl),
    true,
  );
  assert.equal(isFatalMapInitializationError(new Error('Invalid style document'), styleUrl), true);
});

test('recognizes malformed initial style JSON without URL metadata', () => {
  assert.equal(
    isFatalMapInitializationError({ error: new SyntaxError('Unexpected token < in JSON at position 0') }, styleUrl),
    true,
  );
});

test('recognizes MapLibre style schema validation paths without URL metadata', () => {
  assert.equal(
    isFatalMapInitializationError({ error: new Error('layers[0].type: expected one of the supported layer types') }, styleUrl),
    true,
  );
});

test('does not activate fallback for an ordinary recoverable tile failure', () => {
  assert.equal(
    isFatalMapInitializationError({ error: { message: 'HTTP 404', url: 'https://tiles.example/12/2/3.pbf' } }, styleUrl),
    false,
  );
  assert.equal(isFatalMapInitializationError(new Error('network timeout while fetching a tile'), styleUrl), false);
});
