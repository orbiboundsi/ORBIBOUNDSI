export interface SceneData {
  sceneId: string;
  datetime: string;
  observedAt?: string;
  meanReflectance: number;
  ndvi?: number | null;
  ndre?: number | null;
  cloudCover: number;
  isUsable?: boolean;
}

export interface VegetationObservation {
  sceneId: string;
  observedAt: string;
  ndvi: number | null;
  ndre: number | null;
  cloudCover: number;
  isUsable: boolean;
}

export type DataFreshness = 'current' | 'stale' | 'unavailable';

export type QualityStatus = 'pass' | 'fail' | 'insufficient_data' | 'stale';

export interface AgricultureSignalOptions {
  maxCloudCover?: number;
  ndviMeaningfulDeclinePercent?: number;
  ndreSupportingDeclinePercent?: number;
  minimumBaselineObservations?: number;
  /** Clock used to evaluate observation age. Defaults to the current time. */
  now?: Date;
  /** Observations older than this are stale and cannot confirm a new alert. */
  maxObservationAgeHours?: number;
  /** Baseline observations must be captured within this many days before the current capture time. */
  baselineWindowDays?: number;
}

export interface AnomalyResult {
  riskScore: number;
  explanation: string;
  baselineValue: number;
  currentValue: number;
  percentChange: number;
  zScore: number;
  baselineNdvi?: number | null;
  currentNdvi?: number | null;
  ndviPercentChange?: number | null;
  baselineNdre?: number | null;
  currentNdre?: number | null;
  ndrePercentChange?: number | null;
  observationCount?: number;
  qualityStatus?: QualityStatus;
  thresholdCrossed?: boolean;
  alertConfirmed?: boolean;
  status?: 'warming_up' | 'ready';
  modelVersion?: string;
  dataFreshness?: DataFreshness;
  observationAgeHours?: number | null;
  observationDate?: string | null;
  observedAt?: string;
}

export type EvidencePayload = Omit<AnomalyResult, 'baselineNdvi' | 'currentNdvi' | 'ndviPercentChange' | 'baselineNdre' | 'currentNdre' | 'ndrePercentChange' | 'observationCount' | 'qualityStatus' | 'thresholdCrossed' | 'alertConfirmed' | 'status' | 'modelVersion' | 'dataFreshness' | 'observationAgeHours' | 'observationDate'> & {
  baselineNdvi: number | null;
  currentNdvi: number | null;
  ndviPercentChange: number | null;
  baselineNdre: number | null;
  currentNdre: number | null;
  ndrePercentChange: number | null;
  observationCount: number;
  qualityStatus: QualityStatus;
  thresholdCrossed: boolean;
  alertConfirmed: boolean;
  status: 'warming_up' | 'ready';
  modelVersion: string;
  sceneId: string;
  observedAt: string;
  cloudCover: number;
  threshold: number;
  dataFreshness: DataFreshness;
  observationAgeHours: number | null;
  observationDate: string | null;
};
