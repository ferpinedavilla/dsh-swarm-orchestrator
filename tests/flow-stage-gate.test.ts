import { describe, expect, it } from 'vitest'
import type { TaskSpec } from '../src/domain/types.js'
import {
  allowedRolesFor,
  assertFlowStageDispatch,
  dispatchingSessionId,
  normalizeFlowStageState,
  readFlowStage,
  validateFlowStageTasks,
  type FlowStageState,
} from '../src/flow-stage.js'

const task = (id: string, role: string, extra: Partial<TaskSpec> = {}): TaskSpec => ({
  id, subject: id, description: 'fixture', role, ...extra,
})

function ctxWith(service: unknown) {
  return { get: (name: string) => name === 'flowStage' ? service : undefined }
}

describe('T2.7: flowStage service resolution', () => {
  it('reads the agent session id from the caller, preferring session.id', () => {
    expect(dispatchingSessionId({ session: { id: 'lead-session' }, id: 'agent-id' })).toBe('lead-session')
    expect(dispatchingSessionId({ session: { header: { id: 'header-session' } } })).toBe('header-session')
    expect(dispatchingSessionId({ session: { header: { sessionId: 'header-session-2' } } })).toBe('header-session-2')
    expect(dispatchingSessionId({ id: 'agent-only' })).toBe('agent-only')
    expect(dispatchingSessionId(undefined)).toBeUndefined()
    expect(dispatchingSessionId({})).toBeUndefined()
  })

  it('passes the dispatching session id to the service and accepts a valid frozen state', () => {
    const seen: string[] = []
    const state = Object.freeze({ mode: 'completo' as const, stage: 4 as const })
    const result = readFlowStage(ctxWith({ get: (sessionId: string) => { seen.push(sessionId); return state } }), { session: { id: 'lead-session' } })
    expect(result).toEqual({ mode: 'completo', stage: 4 })
    expect(result).not.toBe(state)
    expect(seen).toEqual(['lead-session'])
  })

  it('rejects conservatively when the service is absent', () => {
    expect(() => readFlowStage(ctxWith(undefined), { session: { id: 'lead-session' } })).toThrow(/servicio flowStage no está disponible/)
  })

  it('rejects conservatively when the service has no get function', () => {
    expect(() => readFlowStage(ctxWith({}), { session: { id: 'lead-session' } })).toThrow(/servicio flowStage no está disponible/)
  })

  it('rejects conservatively when the service returns undefined or a malformed value', () => {
    for (const value of [undefined, null, {}, { mode: 'completo' }, { mode: 'otro', stage: 5 }, { mode: 'completo', stage: 9 }, { mode: 'abreviado', stage: 2 }]) {
      expect(() => readFlowStage(ctxWith({ get: () => value }), { session: { id: 'lead-session' } }), String(JSON.stringify(value))).toThrow(/no tiene un estado de etapa\/modo legible/)
    }
  })

  it('turns a throwing get into the conservative refusal', () => {
    expect(() => readFlowStage(ctxWith({ get: () => { throw new Error('boom') } }), { session: { id: 'lead-session' } })).toThrow(/no tiene un estado de etapa\/modo legible/)
  })

  it('rejects when the caller has no identifiable session', () => {
    expect(() => readFlowStage(ctxWith({ get: () => ({ mode: 'completo', stage: 5 }) }), {})).toThrow(/no se pudo determinar la sesión/)
  })

  it('normalizes only valid mode/stage pairs', () => {
    for (const stage of [0, 1, 2, 3, 4, 5, 6] as const) {
      expect(normalizeFlowStageState({ mode: 'completo', stage })).toEqual({ mode: 'completo', stage })
    }
    for (const stage of [0, 5] as const) {
      expect(normalizeFlowStageState({ mode: 'abreviado', stage })).toEqual({ mode: 'abreviado', stage })
    }
    expect(normalizeFlowStageState({ mode: 'abreviado', stage: 2 })).toBeUndefined()
    expect(normalizeFlowStageState({ mode: 'completo', stage: 1.5 })).toBeUndefined()
    expect(normalizeFlowStageState({ mode: 'otro', stage: 5 })).toBeUndefined()
  })
})

describe('T2.7: role map validation', () => {
  const complete = (stage: FlowStageState['stage']): FlowStageState => ({ mode: 'completo', stage })
  const abbreviated = (stage: FlowStageState['stage']): FlowStageState => ({ mode: 'abreviado', stage })

  it('complete stages 0, 1, 3 and 6 allow no builder; stages 0, 1 and 3 allow only the researcher', () => {
    for (const stage of [0, 1, 3] as const) {
      expect(allowedRolesFor('completo', stage)).toEqual(['researcher'])
      expect(() => validateFlowStageTasks(complete(stage), [task('a', 'researcher')])).not.toThrow()
      expect(() => validateFlowStageTasks(complete(stage), [task('a', 'builder')])).toThrow(/rol "builder".*no permitido/)
    }
    expect(allowedRolesFor('completo', 6)).toEqual([])
    expect(() => validateFlowStageTasks(complete(6), [task('a', 'researcher')])).toThrow(/no se despachan roles de Swarm/)
  })

  it('complete stage 2 allows only architect and researcher', () => {
    expect(() => validateFlowStageTasks(complete(2), [task('plan', 'architect')])).not.toThrow()
    expect(() => validateFlowStageTasks(complete(2), [task('research', 'researcher')])).not.toThrow()
    expect(() => validateFlowStageTasks(complete(2), [task('build', 'builder')])).toThrow(/rol "builder".*no permitido en modo "completo", etapa 2/)
  })

  it('complete stage 4 allows planner, the technical architect consultation, the plan reviewer and the researcher, not builder', () => {
    expect(() => validateFlowStageTasks(complete(4), [task('plan', 'planner')])).not.toThrow()
    expect(() => validateFlowStageTasks(complete(4), [task('consult', 'architect')])).not.toThrow()
    expect(() => validateFlowStageTasks(complete(4), [task('verify', 'reviewer')])).not.toThrow()
    expect(() => validateFlowStageTasks(complete(4), [task('research', 'researcher')])).not.toThrow()
    expect(() => validateFlowStageTasks(complete(4), [task('plan', 'planner'), task('consult', 'architect')])).not.toThrow()
    expect(() => validateFlowStageTasks(complete(4), [task('plan', 'planner'), task('verify', 'reviewer')])).not.toThrow()
    expect(() => validateFlowStageTasks(complete(4), [task('plan', 'planner'), task('verify', 'reviewer', { reviewBy: 'reviewer' })])).toThrow(/no lleva reviewBy/)
    expect(() => validateFlowStageTasks(complete(4), [task('build', 'builder')])).toThrow(/no permitido/)
  })

  it('complete stage 5 allows a sole planner run and rejects mixing planner with execution or review', () => {
    expect(allowedRolesFor('completo', 5)).toContain('planner')
    expect(() => validateFlowStageTasks(complete(5), [task('plan', 'planner')])).not.toThrow()
    expect(() => validateFlowStageTasks(complete(5), [
      task('plan', 'planner'),
      task('build', 'builder', { reviewBy: 'reviewer' }),
    ])).toThrow(/rol único/)
    expect(() => validateFlowStageTasks(complete(5), [
      task('plan', 'planner'),
      task('review', 'reviewer'),
    ])).toThrow(/rol único/)
    expect(() => validateFlowStageTasks(complete(5), [
      task('plan', 'planner', { reviewBy: 'reviewer' }),
    ])).toThrow(/rol único/)
    expect(() => validateFlowStageTasks(complete(5), [
      task('build', 'builder', { reviewBy: 'planner' }),
      task('review', 'reviewer'),
    ])).toThrow(/planner no revisa tareas/)
  })

  it('abbreviated mode never allows architect or planner and only accepts stages 0 and 5', () => {
    expect(() => validateFlowStageTasks(abbreviated(5), [task('plan', 'architect')])).toThrow(/no permitido/)
    expect(() => validateFlowStageTasks(abbreviated(5), [task('plan', 'planner')])).toThrow(/no permitido/)
    expect(() => validateFlowStageTasks(abbreviated(5), [task('research', 'researcher')])).toThrow(/no permitido/)
    expect(() => validateFlowStageTasks(abbreviated(0), [task('a', 'builder')])).toThrow(/no se despachan roles de Swarm/)
    expect(() => validateFlowStageTasks(abbreviated(0), [task('research', 'researcher')])).toThrow(/no se despachan roles de Swarm/)
    expect(() => validateFlowStageTasks(abbreviated(2), [task('a', 'builder')])).toThrow(/combinación inválida/)
  })

  it('validates the reviewBy role against the same map', () => {
    expect(() => validateFlowStageTasks(complete(5), [task('a', 'builder', { reviewBy: 'architect' })])).toThrow(/rol de revisión "architect".*no permitido/)
    expect(() => validateFlowStageTasks(complete(2), [task('a', 'architect', { reviewBy: 'reviewer' })])).toThrow(/rol de revisión "reviewer".*no permitido/)
  })

  it('rejects reviewBy on a reviewer-role task: the verdict is the artifact, not another review', () => {
    for (const stage of [4, 5] as const) {
      expect(() => validateFlowStageTasks(complete(stage), [task('verify', 'reviewer', { reviewBy: 'reviewer' })])).toThrow(/rol "reviewer".*no lleva reviewBy/)
    }
    expect(() => validateFlowStageTasks(complete(5), [task('verify', 'reviewer')])).not.toThrow()
    expect(() => validateFlowStageTasks(complete(5), [task('build', 'builder', { reviewBy: 'reviewer' })])).not.toThrow()
  })

  it('stage 5 requires reviewer/reviewBy for execution or review tasks', () => {
    expect(() => validateFlowStageTasks(complete(5), [task('a', 'builder')])).toThrow(/exige reviewer/)
    expect(() => validateFlowStageTasks(abbreviated(5), [task('a', 'builder')])).toThrow(/exige reviewer/)
    expect(() => validateFlowStageTasks(complete(5), [task('a', 'builder', { reviewBy: 'reviewer' })])).not.toThrow()
    expect(() => validateFlowStageTasks(abbreviated(5), [task('a', 'builder', { reviewBy: 'reviewer' })])).not.toThrow()
    expect(() => validateFlowStageTasks(complete(5), [task('a', 'builder'), task('r', 'reviewer')])).not.toThrow()
    // reviewBy must be the reviewer role, not merely some other allowed role.
    expect(() => validateFlowStageTasks(complete(5), [task('a', 'builder', { reviewBy: 'integrator' })])).toThrow(/exige reviewer/)
  })

  it('stage 5 requires integrator only with more than one builder', () => {
    expect(() => validateFlowStageTasks(complete(5), [
      task('a', 'builder', { reviewBy: 'reviewer' }),
      task('b', 'builder', { reviewBy: 'reviewer' }),
    ])).toThrow(/exige una tarea de rol "integrator"/)
    expect(() => validateFlowStageTasks(abbreviated(5), [
      task('a', 'builder', { reviewBy: 'reviewer' }),
      task('b', 'builder', { reviewBy: 'reviewer' }),
    ])).toThrow(/integrator/)
    expect(() => validateFlowStageTasks(complete(5), [
      task('a', 'builder', { reviewBy: 'reviewer' }),
      task('b', 'builder', { reviewBy: 'reviewer' }),
      task('i', 'integrator'),
    ])).not.toThrow()
    expect(() => validateFlowStageTasks(complete(5), [task('a', 'builder', { reviewBy: 'reviewer' })])).not.toThrow()
  })

  it('allows security without requiring it and allows an unnecessary integrator with one builder', () => {
    expect(() => validateFlowStageTasks(complete(5), [
      task('a', 'builder', { reviewBy: 'reviewer' }),
      task('s', 'security'),
    ])).not.toThrow()
    expect(() => validateFlowStageTasks(complete(5), [task('a', 'builder', { reviewBy: 'reviewer' })])).not.toThrow()
    expect(() => validateFlowStageTasks(complete(5), [
      task('a', 'builder', { reviewBy: 'reviewer' }),
      task('i', 'integrator'),
    ])).not.toThrow()
  })

  it('assertFlowStageDispatch reads then validates, so a missing state rejects before roles', () => {
    expect(() => assertFlowStageDispatch(ctxWith(undefined), { session: { id: 'lead-session' } }, [task('a', 'builder', { reviewBy: 'reviewer' })])).toThrow(/servicio flowStage no está disponible/)
    expect(() => assertFlowStageDispatch(ctxWith({ get: () => undefined }), { session: { id: 'lead-session' } }, [task('a', 'builder', { reviewBy: 'reviewer' })])).toThrow(/no tiene un estado de etapa\/modo legible/)
    expect(assertFlowStageDispatch(ctxWith({ get: () => ({ mode: 'completo', stage: 5 }) }), { session: { id: 'lead-session' } }, [task('a', 'builder', { reviewBy: 'reviewer' })])).toEqual({ mode: 'completo', stage: 5 })
  })
})
