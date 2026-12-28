import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isFatalMapInitializationError } from '../lib/map-fallback';

const styleUrl = 'https://demotiles.maplibre.org/style.json';
const initialStyleLoading = true;
const initialStyleLoaded = false;

function styleError(error: unknown): Record<string, unknown> {
  return { style: {}, error };
}

test('recognizes a WebGL context-loss event as fatal regardless of style-load state', () => {
  assert.equal(
    isFatalMapInitializationError({ type: 'webglcontextlost', originalEvent: {} }, styleUrl, initialStyleLoaded),
    true,
  );
  assert.equal(
    isFatalMapInitializationError(new Error('WebGL context was lost'), styleUrl, initialStyleLoaded),
    true,
  );
});

test('recognizes initial stylesheet load failures with MapLibre style origin', () => {
  assert.equal(
    isFatalMapInitializationError(
      styleError({ message: 'HTTP 503', url: styleUrl }),
      styleUrl,
      initialStyleLoading,
    ),
    true,
  );
  assert.equal(
    isFatalMapInitializationError(styleError(new Error('Invalid style document')), styleUrl, initialStyleLoading),
    true,
  );
});

test('recognizes malformed initial style JSON without URL metadata', () => {
  assert.equal(
    isFatalMapInitializationError(
      styleError(new SyntaxError('Unexpected token < in JSON at position 0')),
      styleUrl,
      initialStyleLoading,
    ),
    true,
  );
});

test('does not classify a SyntaxError unrelated to style loading after initialization', () => {
  assert.equal(
    isFatalMapInitializationError(
      styleError(new SyntaxError('Unexpected token in application data')),
      styleUrl,
      initialStyleLoaded,
    ),
    false,
  );
});

test('does not classify a SyntaxError without a MapLibre style-origin marker', () => {
  assert.equal(
    isFatalMapInitializationError(
      { error: new SyntaxError('Unexpected token < in JSON at position 0') },
      styleUrl,
      initialStyleLoading,
    ),
    false,
  );
});

test('recognizes MapLibre style schema validation paths without URL metadata', () => {
  assert.equal(
    isFatalMapInitializationError(
      styleError(new Error('layers[0].type: expected one of the supported layer types')),
      styleUrl,
      initialStyleLoading,
    ),
    true,
  );
});

test('does not activate fallback for recoverable source/tile failures', () => {
  assert.equal(
    isFatalMapInitializationError(
      {
        ...styleError({ message: 'HTTP 404', url: 'https://tiles.example/12/2/3.pbf' }),
        sourceId: 'basemap',
        tile: { z: 12, x: 2, y: 3 },
      },
      styleUrl,
      initialStyleLoading,
    ),
      false,
    );
  assert.equal(
    isFatalMapInitializationError(
      {
        ...styleError(new SyntaxError('Malformed tile payload')),
        sourceId: 'basemap',
        tile: { z: 12, x: 2, y: 3 },
      },
      styleUrl,
      initialStyleLoading,
    ),
    false,
  );
  assert.equal(
    isFatalMapInitializationError(new Error('network timeout while fetching a tile'), styleUrl, initialStyleLoaded),
    false,
  );
});
