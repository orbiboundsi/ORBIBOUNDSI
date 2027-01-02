'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import type { AssetResponse, ApiErrorResponse } from '../lib/api';
import { dataFreshnessLabel, DEFAULT_MAX_OBSERVATION_AGE_HOURS, formatObservationCapture, resolveDisplayFreshness } from '../lib/freshness';
import { riskClass, riskLabel } from '../lib/risk';

interface AssetListResponse {
  data: AssetResponse[];
  maxObservationAgeHours?: number;
  requestId: string;
}

function formatDate(value: string | null): string {
  if (value === null) return 'Not processed';
  return new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(value));
}

export function AssetList(): React.ReactElement {
  const [assets, setAssets] = useState<AssetResponse[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [maxObservationAgeHours, setMaxObservationAgeHours] = useState(DEFAULT_MAX_OBSERVATION_AGE_HOURS);

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    let active = true;
    fetch('/api/assets', { headers: { accept: 'application/json' } })
      .then(async (response) => {
        const body = await response.json() as AssetListResponse | ApiErrorResponse;
        if (!response.ok) throw new Error('error' in body ? body.error.message : 'Unable to load assets');
        if (!active) return;
        setAssets((body as AssetListResponse).data);
        setMaxObservationAgeHours((body as AssetListResponse).maxObservationAgeHours ?? DEFAULT_MAX_OBSERVATION_AGE_HOURS);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : 'Unable to load assets');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  if (loading) {
    return (
      <section className="panel" aria-busy="true">
        <div className="loading-state">Loading monitored assets…</div>
      </section>
    );
  }
  if (error !== null) {
    return (
      <section className="panel" role="alert">
        <div className="error-state">
          <strong>Asset feed unavailable</strong>
          {error}
        </div>
      </section>
    );
  }
  if (assets.length === 0) {
    return (
      <section className="panel">
        <div className="empty-state">
          <strong>No monitored assets yet</strong>Create an AOI to start collecting satellite observations.
        </div>
      </section>
    );
  }

  return (
    <section className="panel" aria-labelledby="asset-list-title">
      <div className="panel-header">
        <div>
          <h2 id="asset-list-title" className="panel-title">Monitored assets</h2>
          <div className="panel-caption">Latest processing state from the secure asset API</div>
        </div>
        <span className="panel-caption mono">{assets.length.toString().padStart(2, '0')} ASSETS</span>
      </div>
      <div className="panel-body asset-table-wrap">
        <table className="asset-table">
          <caption className="sr-only">Monitored satellite assets</caption>
          <thead>
            <tr>
              <th scope="col">Asset</th>
              <th scope="col">Risk score</th>
              <th scope="col">Observation data</th>
              <th scope="col">Status</th>
              <th scope="col">Last processed</th>
              <th scope="col">Next refresh</th>
            </tr>
          </thead>
          <tbody>
            {assets.map((asset) => (
              <tr key={asset.id}>
                <td>
                  <Link className="asset-name asset-link" href={`/assets/${asset.id}`}>{asset.assetName}</Link>
                  <span className="asset-id">{asset.id}</span>
                </td>
                <td>
                  <span className={`risk ${riskClass(asset.riskScore)}`}>
                    <span className="risk-bar" aria-hidden="true">
                      <span style={{ width: `${Math.max(0, Math.min(100, asset.riskScore))}%` }} />
                    </span>
                    <span className="risk-label">{riskLabel(asset.riskScore)}</span>
                    <span>{asset.riskScore.toFixed(1)}</span>
                    <span className="sr-only">risk score out of 100</span>
                  </span>
                </td>
                <td>
                  <span className={`status-badge freshness-${resolveDisplayFreshness(asset.dataFreshness, asset.lastUsableObservedAt, now, maxObservationAgeHours)}`}>{dataFreshnessLabel(resolveDisplayFreshness(asset.dataFreshness, asset.lastUsableObservedAt, now, maxObservationAgeHours))}</span>
                  <div className="panel-caption" style={{ marginTop: 6 }}>{formatObservationCapture(asset.lastUsableObservedAt)}</div>
                </td>
                <td><span className={`status-badge ${asset.processingStatus}`}>{asset.processingStatus}</span></td>
                <td className="panel-caption">{formatDate(asset.lastProcessedAt)}</td>
                <td className="panel-caption">Every {asset.refreshFrequencyDays} days</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
