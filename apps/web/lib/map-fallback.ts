const WEBGL_FATAL_ERROR = /(?:webgl.*(?:context(?:\s+was)?\s+lost|not supported|unavailable|failed|unable|initiali[sz]|creation)|(?:context(?:\s+was)?\s+lost|not supported|failed to create|unable to initialize).*webgl)/i;
const STYLE_FATAL_ERROR = /(?:style|stylesheet).*(?:invalid|failed|unable|could not|error)|(?:invalid|failed|unable|could not|error).*(?:style|stylesheet)/i;
const STYLE_SCHEMA_ERROR = /^(?:root|style|version|name|metadata|center|zoom|bearing|pitch|light|terrain|projection|glyphs|sprite|sources|layers|transition|fog|sky)(?:\[[^\]]+\])?(?:\.|:)/i;

interface ErrorDetails {
  type?: unknown;
  message?: unknown;
  name?: unknown;
  url?: unknown;
  style?: unknown;
  sourceId?: unknown;
  tile?: unknown;
  error?: unknown;
  cause?: unknown;
}

function isRecord(value: unknown): value is ErrorDetails {
  return typeof value === 'object' && value !== null;
}

/**
 * MapLibre reports routine tile/source failures through its generic `error`
 * event too. Only promote WebGL failures and failures for the map's initial
 * style document to the GeoJSON fallback; constructor/load setup failures are
 * handled directly by the component.
 */
export function isFatalMapInitializationError(
  value: unknown,
  styleUrl: string,
  initialStyleLoading: boolean,
): boolean {
  const pending: unknown[] = [value];
  const visited = new Set<unknown>();
  let hasStyleOrigin = false;
  let hasSourceOrTileContext = false;
  let hasStyleLoadFailure = false;

  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined || current === null || visited.has(current)) continue;
    visited.add(current);

    const details = isRecord(current) ? current : undefined;
    const message = typeof current === 'string'
      ? current
      : details && typeof details.message === 'string'
        ? details.message
        : current instanceof Error
          ? current.message
          : '';
    const name = details && typeof details.name === 'string' ? details.name : '';
    const type = details && typeof details.type === 'string' ? details.type : '';
    const url = details && typeof details.url === 'string' ? details.url : '';

    if (type === 'webglcontextlost' || WEBGL_FATAL_ERROR.test(`${name} ${message}`)) {
      return true;
    }

    if (details) {
      hasStyleOrigin ||= details.style !== undefined;
      hasSourceOrTileContext ||= details.sourceId !== undefined || details.tile !== undefined;
      pending.push(details.error, details.cause);
    }

    hasStyleLoadFailure ||= STYLE_FATAL_ERROR.test(message)
      || name === 'SyntaxError'
      || STYLE_SCHEMA_ERROR.test(message)
      || url === styleUrl
      || message.includes(styleUrl);
  }

  return initialStyleLoading && hasStyleOrigin && !hasSourceOrTileContext && hasStyleLoadFailure;
}
