/**
 * Model-level provider fallback policy for Swarm runs.
 *
 * The operator-approved policy (2026-12-21) is deliberately narrow: a
 * `neuralwatt/deepseek-v4.1-flash` candidate gets
 * `opencode-go/deepseek-v4.1-flash` immediately after it in the candidate
 * chain. It is a candidate-selection rule, not a model change for the role:
 * the task override and the role's own chain still lead, and the rule only
 * guarantees the OpenCode Go fallback follows a Neuralwatt DeepSeek Flash
 * candidate. Other models and providers (GLM 5.3, Kimi, Sonnet, DeepSeek
 * Account, flex routes) are left untouched.
 *
 * Pure and idempotent so the service can apply it to every resolved chain and
 * tests can pin the exact shape without a provider call.
 */

export interface ModelCandidate {
  provider: string
  model: string
}

export const NEURALWATT_DEEPSEEK_FLASH: Readonly<ModelCandidate> = Object.freeze({
  provider: 'neuralwatt',
  model: 'deepseek-v4.1-flash',
})

export const OPENCODE_GO_DEEPSEEK_FLASH: Readonly<ModelCandidate> = Object.freeze({
  provider: 'opencode-go',
  model: 'deepseek-v4.1-flash',
})

export function isNeuralwattDeepSeekFlash(candidate: ModelCandidate): boolean {
  return candidate.provider === NEURALWATT_DEEPSEEK_FLASH.provider
    && candidate.model === NEURALWATT_DEEPSEEK_FLASH.model
}

export function isOpenCodeGoDeepSeekFlash(candidate: ModelCandidate): boolean {
  return candidate.provider === OPENCODE_GO_DEEPSEEK_FLASH.provider
    && candidate.model === OPENCODE_GO_DEEPSEEK_FLASH.model
}

/**
 * Apply the DeepSeek Flash provider fallback rule to a candidate chain.
 *
 * - A Neuralwatt DeepSeek Flash candidate is followed immediately by the
 *   OpenCode Go DeepSeek Flash fallback.
 * - If the fallback already appears later in the chain, that same candidate
 *   is moved to the position after the Neuralwatt candidate and the earlier
 *   occurrence is removed, so it is never duplicated.
 * - If it is already immediately after, the chain is unchanged.
 * - Chains without a Neuralwatt DeepSeek Flash candidate are returned intact.
 * - The input array is never mutated and the operation is idempotent.
 */
export function applyProviderFallback<T extends ModelCandidate>(chain: readonly T[]): T[] {
  if (!chain.some((candidate) => isNeuralwattDeepSeekFlash(candidate))) return [...chain]
  const existing = chain.find((candidate) => isOpenCodeGoDeepSeekFlash(candidate))
  const fallback = (existing ?? OPENCODE_GO_DEEPSEEK_FLASH) as T
  const result: T[] = []
  let inserted = false
  for (const candidate of chain) {
    if (isOpenCodeGoDeepSeekFlash(candidate)) continue
    result.push(candidate)
    if (!inserted && isNeuralwattDeepSeekFlash(candidate)) {
      result.push(fallback)
      inserted = true
    }
  }
  return result
}
