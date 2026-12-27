export function riskClass(score: number): string {
  if (score >= 75) return 'risk-high';
  if (score >= 45) return 'risk-watch';
  return 'risk-low';
}

export function riskLabel(score: number): string {
  if (score >= 75) return 'High';
  if (score >= 45) return 'Watch';
  return 'Low';
}
