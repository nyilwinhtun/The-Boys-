/** Integer MMK monetary helpers — avoids floating-point rounding bugs. */

export function assertWholeMmk(value: number, label = 'Amount'): number {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
    throw new Error(`${label} must be a whole MMK amount equal to or greater than zero.`)
  }
  return value
}

export function assertSignedWholeMmk(value: number, label = 'Amount'): number {
  if (!Number.isFinite(value) || !Number.isInteger(value)) {
    throw new Error(`${label} must be a whole MMK integer.`)
  }
  return value
}

export function formatMmk(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.round(amount) : 0
  return `${safe.toLocaleString('en-US')} MMK`
}

export function calculatePercentMmk(amount: number, percent: number): number {
  assertWholeMmk(amount, 'Amount')
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
    throw new Error('Percentage must be between 0 and 100.')
  }
  return Math.round((amount * percent) / 100)
}

export function calculateWeightedAverageUnitCost(
  existingQty: number,
  existingAvgCost: number,
  incomingQty: number,
  incomingUnitCost: number,
): number {
  if (incomingQty <= 0) return existingAvgCost
  const safeExistingQty = Math.max(0, Math.round(existingQty))
  const totalQty = safeExistingQty + incomingQty
  if (totalQty <= 0) return 0
  const totalValue = safeExistingQty * existingAvgCost + incomingQty * incomingUnitCost
  return Math.round(totalValue / totalQty)
}
