export const CONTEXT_WARNING_RATIO = 0.8;

const KNOWN_CONTEXT_LIMITS: ReadonlyArray<readonly [RegExp, number]> = [
  [/^gemini-2\.5-(pro|flash)/i, 1_048_576],
  [/^gemini-2\.0-flash/i, 1_048_576],
  [/^gemini-1\.5-(pro|flash)/i, 1_048_576],
  [/^claude-(sonnet-4|opus-4|3-7-sonnet|3-5-sonnet|3-5-haiku)/i, 200_000],
  [/^gpt-4\.1/i, 1_047_576],
  [/^gpt-4o/i, 128_000],
  [/^gpt-4-turbo/i, 128_000],
];

/**
 * Returns the known context window limit in tokens for recognized models,
 * or `null` when unknown (never fabricates a limit).
 */
export function getKnownContextWindowTokens(modelId: string | undefined): number | null {
  const overrideRaw = process.env.GOVERNANCE_TEST_CONTEXT_LIMIT_OVERRIDE;
  if (overrideRaw) {
    const parsed = Number(overrideRaw);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.floor(parsed);
    }
  }
  const clean = (modelId ?? '').trim().replace(/^models\//i, '');
  if (!clean) return null;
  for (const [pattern, limit] of KNOWN_CONTEXT_LIMITS) {
    if (pattern.test(clean)) {
      return limit;
    }
  }
  return null;
}

export function estimateTokensFromText(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}
