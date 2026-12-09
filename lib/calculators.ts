export function cleanupEstimate(months: number, hoursPerMonth: number, hourlyRate: number) {
  return months * hoursPerMonth * hourlyRate;
}

export function automationReturn(hoursPerMonth: number, hourlyRate: number, setup: number, monthlyCost: number) {
  const annualSavings = hoursPerMonth * hourlyRate * 12;
  const annualCost = setup + monthlyCost * 12;
  const net = annualSavings - annualCost;
  return { net, returnPercent: annualCost > 0 ? net / annualCost * 100 : null };
}

export function breakEvenUnits(fixedCost: number, salePrice: number, variableCost: number) {
  const unitMargin = Math.round(salePrice * 100) - Math.round(variableCost * 100);
  return unitMargin > 0 ? Math.ceil(Math.round(fixedCost * 100) / unitMargin) : null;
}
