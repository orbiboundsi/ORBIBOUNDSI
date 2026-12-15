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

export interface AgricultureSignalOptions {
  maxCloudCover?: number;
  ndviMeaningfulDeclinePercent?: number;
  ndreSupportingDeclinePercent?: number;
  minimumBaselineObservations?: number;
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
  qualityStatus?: 'pass' | 'fail' | 'insufficient_data';
  thresholdCrossed?: boolean;
  alertConfirmed?: boolean;
  status?: 'warming_up' | 'ready';
  modelVersion?: string;
}

export type EvidencePayload = Omit<AnomalyResult, 'baselineNdvi' | 'currentNdvi' | 'ndviPercentChange' | 'baselineNdre' | 'currentNdre' | 'ndrePercentChange' | 'observationCount' | 'qualityStatus' | 'thresholdCrossed' | 'alertConfirmed' | 'status' | 'modelVersion'> & {
  baselineNdvi: number | null;
  currentNdvi: number | null;
  ndviPercentChange: number | null;
  baselineNdre: number | null;
  currentNdre: number | null;
  ndrePercentChange: number | null;
  observationCount: number;
  qualityStatus: 'pass' | 'fail' | 'insufficient_data';
  thresholdCrossed: boolean;
  alertConfirmed: boolean;
  status: 'warming_up' | 'ready';
  modelVersion: string;
  sceneId: string;
  observedAt: string;
  cloudCover: number;
  threshold: number;
};
