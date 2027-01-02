import Link from 'next/link';
import { AppShell } from '../../../components/app-shell';
import { FarmEvidence } from '../../../components/farm-evidence';
import { RefreshButton } from '../../../components/refresh-button';

export default function AssetDetailPage({ params }: { params: { assetId: string } }): React.ReactElement {
  return (
    <AppShell>
      <div className="page-header">
        <div>
          <div className="eyebrow"><Link className="asset-link" href="/app">← Back to overview</Link></div>
          <h1 className="page-title">Farm detail</h1>
          <p className="page-description">Alert evidence, observation timeline, and data freshness for this field.</p>
        </div>
        <div className="header-actions"><RefreshButton /></div>
      </div>
      <FarmEvidence assetId={params.assetId} />
    </AppShell>
  );
}
