import * as React from 'react';
import type { FarmEvidence, IndexEvidence } from '../lib/evidence';
import { riskClass, riskLabel } from '../lib/risk';

function formatIndex(value: number | null): string {
  return value === null ? 'Unavailable' : value.toFixed(3);
}

function formatTimestamp(value: string | null): string {
  if (value === null) return 'Not recorded';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Not recorded';
  return new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(date);
}

function directionLabel(index: IndexEvidence): string {
  if (index.direction === 'down') return 'Decline';
  if (index.direction === 'up') return 'Increase';
  if (index.direction === 'unchanged') return 'No change';
  return 'Unavailable';
}

function IndexCard({ index }: { index: IndexEvidence }): React.ReactElement {
  const direction = index.direction ?? 'unavailable';
  return (
    <article className={`index-card index-${direction}`} data-testid={`index-${index.label.toLowerCase()}`}>
      <div className="index-card-top">
        <h3>{index.label}</h3>
        <span className={`status-badge index-direction-${direction}`}>{directionLabel(index)}</span>
      </div>
      <dl className="index-values">
        <div>
          <dt>Clean baseline</dt>
          <dd className="mono">{formatIndex(index.baseline)}</dd>
        </div>
        <div>
          <dt>Current</dt>
          <dd className="mono">{formatIndex(index.current)}</dd>
        </div>
      </dl>
      <p className="index-change">{index.summary}</p>
    </article>
  );
}

function FreshnessBlock({ evidence }: { evidence: FarmEvidence }): React.ReactElement {
  return (
    <div className="evidence-freshness" data-testid="observation-freshness">
      <div>
        <span className="metric-label">Newest usable observation</span>
        <div className="mono">{evidence.lastUsableCaptureLabel}</div>
        {evidence.observationAge !== null ? <div className="panel-caption">{evidence.observationAge}</div> : null}
      </div>
      <div>
        <span className={`status-badge freshness-${evidence.freshness}`}>{evidence.freshnessLabel}</span>
        <div className="panel-caption">Maximum observation age: {evidence.maxObservationAgeHours} hours</div>
      </div>
    </div>
  );
}

export function FarmEvidenceView({ evidence }: { evidence: FarmEvidence }): React.ReactElement {
  const riskScore = evidence.state === 'ready' && evidence.riskScore !== null ? evidence.riskScore : null;

  return (
    <div className="farm-evidence">
      <section className={`panel evidence-state evidence-state-${evidence.state}`} data-testid="farm-evidence-state" data-state={evidence.state} aria-labelledby="evidence-state-title">
        <div className="panel-header">
          <div>
            <h2 id="evidence-state-title" className="panel-title">{evidence.stateTitle}</h2>
            <div className="panel-caption">{evidence.assetName} · {evidence.processingStatus}</div>
          </div>
          <span className={`status-badge freshness-${evidence.freshness}`}>{evidence.freshnessLabel}</span>
        </div>
        <div className="panel-body">
          <p className="evidence-state-message">{evidence.stateMessage}</p>

          {evidence.state === 'warming_up' ? (
            <div className="evidence-progress">
              <div className="evidence-progress-label">
                <span className="metric-label">Clean baseline observations</span>
                <strong className="mono">{evidence.baselineObservationCount} / {evidence.requiredObservationCount}</strong>
              </div>
              <div className="evidence-progress-bar" aria-hidden="true">
                <span style={{ width: `${Math.min(100, (evidence.baselineObservationCount / evidence.requiredObservationCount) * 100)}%` }} />
              </div>
              <div className="panel-caption">
                {evidence.remainingObservationCount === 0
                  ? 'All baseline observations collected. Waiting for the field to be marked ready.'
                  : `${evidence.remainingObservationCount} more valid observation${evidence.remainingObservationCount === 1 ? '' : 's'} still needed.`}
              </div>
            </div>
          ) : null}

          {evidence.state !== 'ready' ? (
            <>
              <div className="evidence-counts">
                <span>Valid observations: <strong data-testid="observation-count">{evidence.observationCount}</strong></span>
                <span>Clean baseline: <strong>{evidence.baselineObservationCount} of {evidence.requiredObservationCount}</strong></span>
              </div>
              <FreshnessBlock evidence={evidence} />
            </>
          ) : null}
        </div>
      </section>

      {riskScore !== null ? (
        <>
          <section className="panel" data-testid="risk-score" aria-labelledby="risk-score-title">
            <div className="panel-header">
              <div>
                <h2 id="risk-score-title" className="panel-title">Risk score</h2>
                <div className="panel-caption">Shown only when enough valid observations exist</div>
              </div>
              <span className={`risk ${riskClass(riskScore)}`}>
                <span className="risk-bar" aria-hidden="true">
                  <span style={{ width: `${Math.max(0, Math.min(100, riskScore))}%` }} />
                </span>
                <span className="risk-label">{riskLabel(riskScore)}</span>
              </span>
            </div>
            <div className="panel-body evidence-risk-body">
              <div className="evidence-risk-score">{riskScore.toFixed(1)}<span className="panel-caption"> / 100</span></div>
              <div className="panel-caption">Alert threshold {evidence.threshold.toFixed(1)} · {riskLabel(riskScore)} risk band</div>
            </div>
          </section>

          <section className="panel" aria-labelledby="indices-title">
            <div className="panel-header">
              <div>
                <h2 id="indices-title" className="panel-title">Vegetation index evidence</h2>
                <div className="panel-caption">Current Sentinel-2 values compared with the clean-image baseline</div>
              </div>
              <span className="panel-caption mono">{evidence.baselineObservationCount.toString().padStart(2, '0')} BASELINE</span>
            </div>
            <div className="panel-body evidence-index-grid">
              <IndexCard index={evidence.ndvi} />
              <IndexCard index={evidence.ndre} />
            </div>
          </section>

          <section className="panel" aria-labelledby="explanation-title">
            <div className="panel-header">
              <div>
                <h2 id="explanation-title" className="panel-title">Alert explanation</h2>
                <div className="panel-caption">Plain-language reason behind the alert</div>
              </div>
            </div>
            <div className="panel-body">
              {evidence.alert !== null ? (
                <>
                  <p className="evidence-explanation" data-testid="alert-explanation">{evidence.alert.explanation}</p>
                  <p className="panel-caption mono">
                    Scene {evidence.alert.sceneId} · Triggered {formatTimestamp(evidence.alert.triggeredAt)} · Threshold {evidence.alert.threshold.toFixed(1)}
                  </p>
                </>
              ) : (
                <p className="evidence-explanation-missing" data-testid="alert-explanation">No alert has been raised for this field yet. The latest evaluation did not confirm an alert.</p>
              )}
            </div>
          </section>

          <section className="panel" aria-labelledby="observations-title">
            <div className="panel-header">
              <div>
                <h2 id="observations-title" className="panel-title">Observations and processing timeline</h2>
                <div className="panel-caption">When each observation was captured and processed</div>
              </div>
              <span className="panel-caption mono">{evidence.observationCount.toString().padStart(2, '0')} VALID</span>
            </div>
            <div className="panel-body">
              <FreshnessBlock evidence={evidence} />
              <div className="evidence-counts">
                <span>Valid observations: <strong data-testid="observation-count">{evidence.observationCount}</strong></span>
                <span>Clean baseline: <strong>{evidence.baselineObservationCount} of {evidence.requiredObservationCount}</strong></span>
              </div>
              {evidence.timeline.length === 0 ? (
                <div className="empty-state">No observations recorded yet.</div>
              ) : (
                <ol className="evidence-timeline" data-testid="processing-timeline">
                  {evidence.timeline.map((observation) => (
                    <li key={observation.id}>
                      <div className="timeline-head">
                        <strong className="mono">{observation.sceneId}</strong>
                        <span className={`status-badge ${observation.isUsable ? 'complete' : ''}`}>{observation.isUsable ? 'Usable' : 'Not usable'}</span>
                      </div>
                      <div className="timeline-times">
                        <span><span className="metric-label">Captured</span> <span className="mono">{formatTimestamp(observation.capturedAt)}</span></span>
                        <span><span className="metric-label">Processed</span> <span className="mono">{formatTimestamp(observation.processedAt)}</span></span>
                      </div>
                      <div className="timeline-meta panel-caption mono">
                        NDVI {formatIndex(observation.ndvi)} · NDRE {formatIndex(observation.ndre)} · Cloud {observation.cloudCover.toFixed(1)}%
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </section>
        </>
      ) : null}
    </div>
  );
}
