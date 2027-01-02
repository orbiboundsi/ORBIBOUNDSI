import { errorResponse, requestId } from '../../../../../lib/api';
import { getAuthenticatedAssetContext } from '../../../../../lib/server/assets';
import { getFarmEvidenceForUser } from '../../../../../lib/server/evidence';
import { DEFAULT_MAX_OBSERVATION_AGE_HOURS } from '../../../../../lib/freshness';
import { DEFAULT_BASELINE_WINDOW_DAYS } from '../../../../../lib/evidence';
import { BackendError } from '@orbibound-ai/backend';

function authError(error: unknown): unknown { return error instanceof Error && error.message === 'UNAUTHENTICATED' ? new BackendError('UNAUTHENTICATED', 'Authentication required') : error; }
function positiveIntegerSetting(name: string, fallback: number): number { const parsed = Number(process.env[name]); return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback; }

type RouteContext = { params: { assetId: string } };

export async function GET(_request: Request, context: RouteContext): Promise<Response> {
  const id = requestId();
  try {
    const { userId, client, service } = await getAuthenticatedAssetContext();
    const data = await getFarmEvidenceForUser({
      userId,
      assetId: context.params.assetId,
      service,
      client,
      maxObservationAgeHours: positiveIntegerSetting('MAX_OBSERVATION_AGE_HOURS', DEFAULT_MAX_OBSERVATION_AGE_HOURS),
      baselineWindowDays: positiveIntegerSetting('BASELINE_WINDOW_DAYS', DEFAULT_BASELINE_WINDOW_DAYS),
    });
    return Response.json({ data, requestId: id });
  } catch (error: unknown) {
    return errorResponse(authError(error), id);
  }
}
