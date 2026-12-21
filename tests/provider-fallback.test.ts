import { describe, expect, it } from 'vitest'
import {
  applyProviderFallback,
  isNeuralwattDeepSeekFlash,
  isOpenCodeGoDeepSeekFlash,
  OPENCODE_GO_DEEPSEEK_FLASH,
  type ModelCandidate,
} from '../src/domain/provider-fallback.js'

const N = { provider: 'neuralwatt', model: 'deepseek-v4.1-flash' }
const O = { provider: 'opencode-go', model: 'deepseek-v4.1-flash' }
const SONNET = { provider: 'claude-code', model: 'sonnet' }
const GLM = { provider: 'neuralwatt-flex', model: 'glm-5.3-flex' }
const ZAI = { provider: 'zai', model: 'glm-5.3' }
const KIMI = { provider: 'neuralwatt-flex', model: 'kimi-k3.1-pro-flex' }

describe('provider fallback for Neuralwatt DeepSeek Flash in Swarm runs', () => {
  it('identifies exactly the governed candidate', () => {
    expect(isNeuralwattDeepSeekFlash(N)).toBe(true)
    expect(isNeuralwattDeepSeekFlash(O)).toBe(false)
    expect(isNeuralwattDeepSeekFlash({ provider: 'deepseek-account', model: 'deepseek-v4.1-flash' })).toBe(false)
    expect(isNeuralwattDeepSeekFlash({ provider: 'neuralwatt', model: 'deepseek-v4.1-flash-pro' })).toBe(false)
    expect(isNeuralwattDeepSeekFlash({ provider: 'neuralwatt-flex', model: 'glm-5.3-flex' })).toBe(false)
    expect(isOpenCodeGoDeepSeekFlash(O)).toBe(true)
    expect(isOpenCodeGoDeepSeekFlash(N)).toBe(false)
  })

  it('adds the OpenCode Go fallback immediately after a Neuralwatt DeepSeek Flash primary', () => {
    const chain: ModelCandidate[] = [N]
    expect(applyProviderFallback(chain)).toEqual([N, O])
    expect(chain).toEqual([N])
  })

  it('inserts between the Neuralwatt candidate and the following candidate', () => {
    expect(applyProviderFallback([N, ZAI])).toEqual([N, O, ZAI])
    expect(applyProviderFallback([ZAI, N, GLM])).toEqual([ZAI, N, O, GLM])
  })

  it('does not duplicate an OpenCode Go fallback already immediately after', () => {
    expect(applyProviderFallback([N, O])).toEqual([N, O])
    expect(applyProviderFallback([N, O, ZAI])).toEqual([N, O, ZAI])
  })

  it('moves an existing later OpenCode Go fallback to immediately after the Neuralwatt candidate', () => {
    expect(applyProviderFallback([N, ZAI, O])).toEqual([N, O, ZAI])
    expect(applyProviderFallback([N, SONNET, GLM, O])).toEqual([N, O, SONNET, GLM])
  })

  it('covers a per-task override at the front of the chain', () => {
    const rest = [SONNET, GLM]
    expect(applyProviderFallback([N, ...rest])).toEqual([N, O, SONNET, GLM])
  })

  it('leaves chains without Neuralwatt DeepSeek Flash intact', () => {
    const cases: ModelCandidate[][] = [
      [],
      [SONNET, GLM],
      [GLM],
      [ZAI, GLM],
      [KIMI],
      [{ provider: 'deepseek-account', model: 'deepseek-v4.1-flash' }, GLM],
      [O],
    ]
    for (const chain of cases) {
      expect(applyProviderFallback(chain)).toEqual(chain)
    }
  })

  it('does not add a fallback for GLM 5.3, Kimi, Sonnet, or DeepSeek Account candidates', () => {
    const chains: ModelCandidate[][] = [
      [SONNET, GLM],
      [GLM],
      [ZAI, GLM],
      [KIMI, { provider: 'opencode-go', model: 'kimi-k3.1-pro' }],
      [{ provider: 'deepseek-account', model: 'deepseek-flash' }, GLM],
    ]
    for (const chain of chains) {
      expect(applyProviderFallback(chain)).toEqual(chain)
    }
  })

  it('keeps candidate objects and moves the existing fallback object rather than cloning it', () => {
    const moved = { ...O, note: 'existing' }
    const result = applyProviderFallback([N, ZAI, moved])
    expect(result[1]).toBe(moved)
    expect(result[0]).toBe(N)
    expect(result[2]).toBe(ZAI)
  })

  it('is idempotent', () => {
    const chains: ModelCandidate[][] = [
      [N],
      [N, O],
      [N, ZAI],
      [N, ZAI, O],
      [ZAI, N, SONNET, GLM],
      [SONNET, GLM],
    ]
    for (const chain of chains) {
      const once = applyProviderFallback(chain)
      expect(applyProviderFallback(once)).toEqual(once)
    }
  })

  it('exports the canonical OpenCode Go fallback', () => {
    expect(OPENCODE_GO_DEEPSEEK_FLASH).toEqual({ provider: 'opencode-go', model: 'deepseek-v4.1-flash' })
    expect(Object.isFrozen(OPENCODE_GO_DEEPSEEK_FLASH)).toBe(true)
  })
})
