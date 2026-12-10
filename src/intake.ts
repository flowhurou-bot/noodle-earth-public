export type IntakeStrength = 'weak' | 'medium' | 'strong';
export type HoldPosition = 'handle' | 'roller' | 'guide' | 'button' | 'grip';

export function parseIntake(value: string | null): IntakeStrength {
  return value === 'weak' || value === 'strong' ? value : 'medium';
}

export function parseHoldPosition(value: string | null): HoldPosition {
  return value === 'grip' || value === 'button' || value === 'roller' || value === 'guide' ? value : 'handle';
}

export const intakeStartY = .64;
export const intakeTouchY = .34;
export const intakeAmplitude: Record<IntakeStrength, number> = { weak: .015, medium: .033, strong: .047 };

export function intakeSection(y: number, amplitude: number) {
  const lower = .218, crest = .407, upper = .664;
  if (y <= lower || y >= upper || amplitude === 0) return { y, thicknessScale: 1 };
  const rising = y < crest;
  const span = rising ? crest - lower : upper - crest;
  const t = rising ? (y - lower) / span : (upper - y) / span;
  const height = y - amplitude * t * t * (3 - 2 * t);
  const derivative = 1 - (rising ? 1 : -1) * amplitude * 6 * t * (1 - t) / span;
  // Compress the material spacing below the crest and pay it back above it.
  return { y: height, thicknessScale: 1 / derivative };
}
