import { errorResponse, requestId } from '../../../../../lib/api';
import { getAuthenticatedAssetService, getAuthenticatedClient } from '../../../../../lib/server/assets';
import { loadEvidenceRows } from '../../../../../lib/repositories/evidence';
import { buildFarmEvidence } from '../../../../../lib/evidence';
import { DEFAULT_MAX_OBSERVATION_AGE_HOURS } from '../../../../../lib/freshness';
import { BackendError } from '@orbibound-ai/backend';

function authError(error: unknown): unknown { return error instanceof Error && error.message === 'UNAUTHENTICATED' ? new BackendError('UNAUTHENTICATED', 'Authentication required') : error; }
function maxObservationAgeHours(): number { const parsed = Number(process.env.MAX_OBSERVATION_AGE_HOURS); return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_OBSERVATION_AGE_HOURS; }

type RouteContext = { params: { assetId: string } };

export async function GET(_request: Request, context: RouteContext): Promise<Response> {
  const id = requestId();
  try {
    const { userId, service } = await getAuthenticatedAssetService();
    const { client } = await getAuthenticatedClient();
    const asset = await service.get(userId, context.params.assetId);
    const rows = await loadEvidenceRows(client, asset.id);
    const data = buildFarmEvidence({ asset, observations: rows.observations, alerts: rows.alerts, now: new Date(), maxObservationAgeHours: maxObservationAgeHours() });
    return Response.json({ data, requestId: id });
  } catch (error: unknown) {
    return errorResponse(authError(error), id);
  }
}
