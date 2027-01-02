'use client';

import { useEffect, useState } from 'react';
import type { ApiErrorResponse } from '../lib/api';
import type { FarmEvidence as FarmEvidenceData } from '../lib/evidence';
import { FarmEvidenceView } from './farm-evidence-view';

interface EvidenceResponse {
  data: FarmEvidenceData;
  requestId: string;
}

export function FarmEvidence({ assetId }: { assetId: string }): React.ReactElement {
  const [evidence, setEvidence] = useState<FarmEvidenceData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch(`/api/assets/${encodeURIComponent(assetId)}/evidence`, { headers: { accept: 'application/json' } })
      .then(async (response) => {
        const body = await response.json() as EvidenceResponse | ApiErrorResponse;
        if (!response.ok) throw new Error('error' in body ? body.error.message : 'Unable to load farm evidence');
        if (!active) return;
        setEvidence((body as EvidenceResponse).data);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : 'Unable to load farm evidence');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [assetId]);

  const announcement = loading
    ? 'Loading farm evidence'
    : error !== null || evidence === null
      ? 'Evidence feed unavailable'
      : 'Farm evidence loaded';

  return (
    <>
      <p className="sr-only" role="status" aria-live="polite">{announcement}</p>
      {loading ? (
        <section className="panel" aria-busy="true">
          <div className="loading-state">Loading farm evidence…</div>
        </section>
      ) : error !== null || evidence === null ? (
        <section className="panel" role="alert">
          <div className="error-state">
            <strong>Evidence feed unavailable</strong>
            {error ?? 'Unable to load farm evidence'}
          </div>
        </section>
      ) : (
        <FarmEvidenceView evidence={evidence} />
      )}
    </>
  );
}
