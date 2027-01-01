import type { TaskSpec } from './domain/types.js'

/**
 * T2.7: hard role/stage gate for `swarm_dispatch`.
 *
 * The ONLY source of mode/stage is the read-only `flowStage` service exposed by
 * the dsh-flow-stage bundle for the LEAD session that is calling the tool. It
 * is resolved at dispatch time (not at plugin load), with `ctx.get` so Swarm
 * can load without the bundle. No service, no live session, or an unreadable
 * value is a conservative refusal: never assume `completo`/`abreviado`.
 */
export type FlowStageMode = 'completo' | 'abreviado'
export type FlowStageNumber = 0 | 1 | 2 | 3 | 4 | 5 | 6

export interface FlowStageState {
  readonly mode: FlowStageMode
  readonly stage: FlowStageNumber
}

/** Structural view of the dsh-flow-stage host service (read-only by contract). */
export interface FlowStageService {
  get(sessionId: string): Readonly<FlowStageState> | undefined
}

/** Structural view of the Cordis context lookup used at dispatch time. */
interface LookupContext {
  get(name: string): unknown
}

/** README 3.7 role map. `undefined` means the mode/stage combination is not valid. */
export const FLOW_STAGE_ROLES: Readonly<Record<FlowStageMode, Readonly<Partial<Record<FlowStageNumber, readonly string[]>>>>> = Object.freeze({
  completo: Object.freeze({
    0: Object.freeze(['researcher']),
    1: Object.freeze(['researcher']),
    2: Object.freeze(['architect', 'researcher']),
    3: Object.freeze(['researcher']),
    4: Object.freeze(['planner', 'architect', 'reviewer', 'researcher']),
    5: Object.freeze(['builder', 'reviewer', 'integrator', 'security', 'planner']),
    6: Object.freeze([]),
  }),
  abreviado: Object.freeze({
    0: Object.freeze([]),
    5: Object.freeze(['builder', 'reviewer', 'integrator', 'security']),
  }),
})

/**
 * Session id of the agent that is calling the tool. Prefer the session's own id
 * (`agent.session.id`, the same identity the flowStage service resolves), then
 * the session header, then the agent id as a last resort. No constant/guess.
 */
export function dispatchingSessionId(agent: unknown): string | undefined {
  if (agent === null || typeof agent !== 'object') return undefined
  const a = agent as {
    session?: { id?: unknown; header?: { id?: unknown; sessionId?: unknown } }
    sessionId?: unknown
    id?: unknown
  }
  const candidates = [a.session?.id, a.session?.header?.id, a.session?.header?.sessionId, a.sessionId, a.id]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.length > 0) return candidate
  }
  return undefined
}

/** Validate a value returned by the stage service; `undefined` means unusable. */
export function normalizeFlowStageState(value: unknown): FlowStageState | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const record = value as { mode?: unknown; stage?: unknown }
  const mode = record.mode
  const stage = record.stage
  if (mode !== 'completo' && mode !== 'abreviado') return undefined
  if (!Number.isInteger(stage) || (stage as number) < 0 || (stage as number) > 6) return undefined
  if (mode === 'abreviado' && stage !== 0 && stage !== 5) return undefined
  return Object.freeze({ mode, stage: stage as FlowStageNumber })
}

/** Allowed roles for a mode/stage, or `undefined` for an invalid combination. */
export function allowedRolesFor(mode: FlowStageMode, stage: FlowStageNumber): readonly string[] | undefined {
  return FLOW_STAGE_ROLES[mode]?.[stage]
}

/**
 * Resolve the dispatching session's approved flow state. Throws a clear,
 * conservative error when the tool caller has no identifiable session, when the
 * flowStage service is absent, or when the service returns `undefined`/garbage.
 */
export function readFlowStage(ctx: LookupContext, agent: unknown): FlowStageState {
  const sessionId = dispatchingSessionId(agent)
  if (sessionId === undefined) {
    throw new Error('flow-stage: no se pudo determinar la sesión del Lead que despacha (falta el id de la sesión del agente); despacho rechazado.')
  }
  let service: unknown
  try {
    service = ctx.get('flowStage')
  } catch {
    service = undefined
  }
  const get = service !== null && typeof service === 'object' ? (service as { get?: unknown }).get : undefined
  if (typeof get !== 'function') {
    throw new Error('flow-stage: el servicio flowStage no está disponible en este Host; no hay estado de etapa/modo y el despacho se rechaza (no se asume completo ni abreviado).')
  }
  let raw: unknown
  try {
    raw = (get as (sessionId: string) => unknown).call(service, sessionId)
  } catch {
    raw = undefined
  }
  const state = normalizeFlowStageState(raw)
  if (state === undefined) {
    throw new Error(`flow-stage: la sesión "${sessionId}" no tiene un estado de etapa/modo legible; despacho rechazado (no se asume completo ni abreviado).`)
  }
  return state
}

/**
 * T2.7 role validation against README 3.7. Throws before any run/child exists.
 * Resolved interpretation:
 * - `reviewBy` is validated against the same allowed-role map as the task role.
 * - Stage 4 allows the planner, the technical architect consultation and the
 *   reviewer (verification of the plan or a plan revision), plus the read-only
 *   researcher. The gate allows the
 *   reviewer there; the stage-4 skill sets when that verification is mandatory
 *   (in particular for a revision of an already approved plan). The amendment
 *   cap per approved tramo-plan version is a governance rule, not flow state.
 * - Complete stages 0, 1, 2, 3 and 4 allow the read-only researcher for evidence;
 *   stage 3 uses it only to verify facts, and a contradiction requests a return
 *   to the stage that decides. Stages 5 and 6 do not allow it; abbreviated mode
 *   never does.
 * - Stage 5 requires a reviewer (explicit `reviewer` task or `reviewBy: "reviewer"`)
 *   when the run contains execution/review tasks (builder, integrator or reviewer).
 * - Stage 5 requires an `integrator` task only when more than one `builder` task
 *   is dispatched (the map's parallel/overlapping case). An unnecessary integrator
 *   with a single builder is allowed but not required; `security` is allowed and
 *   never required.
 * - Stage 5 allows a `planner` task only as the sole role of its run (the
 *   approved plan amendment or next-tramo plan); planner cannot be a `reviewBy`
 *   there, and a planner-only run does not require a reviewer.
 */
export function validateFlowStageTasks(state: FlowStageState, tasks: readonly TaskSpec[]): void {
  const allowed = allowedRolesFor(state.mode, state.stage)
  if (allowed === undefined) {
    throw new Error(`flow-stage: combinación inválida de modo "${state.mode}" y etapa ${state.stage}; despacho rechazado.`)
  }
  if (allowed.length === 0) {
    throw new Error(`flow-stage: en modo "${state.mode}", etapa ${state.stage} no se despachan roles de Swarm; despacho rechazado.`)
  }
  for (const task of tasks) {
    if (!allowed.includes(task.role)) {
      throw new Error(
        `flow-stage: rol "${task.role}" de la tarea "${task.id}" no permitido en modo "${state.mode}", etapa ${state.stage}; `
        + `roles permitidos: ${allowed.join(', ')}; despacho rechazado.`,
      )
    }
    if (task.reviewBy !== undefined && !allowed.includes(task.reviewBy)) {
      throw new Error(
        `flow-stage: rol de revisión "${task.reviewBy}" (reviewBy de la tarea "${task.id}") no permitido en modo "${state.mode}", etapa ${state.stage}; `
        + `roles permitidos: ${allowed.join(', ')}; despacho rechazado.`,
      )
    }
    // A reviewer-role task IS the review artifact: its verdict is what the Lead
    // verifies and transcribes. Reviewing it again with another reviewer doubles
    // the most expensive session (Claude/Sonnet) and adds no acceptance step.
    if (task.role === 'reviewer' && task.reviewBy !== undefined) {
      throw new Error(
        `flow-stage: la tarea "${task.id}" es de rol "reviewer" y no lleva reviewBy; `
        + 'su veredicto es el artefacto que el Lead verifica y transcribe. Quitá reviewBy; despacho rechazado.',
      )
    }
  }
  if (state.stage !== 5) return

  if (tasks.some((task) => task.reviewBy === 'planner')) {
    throw new Error('flow-stage: en etapa 5 el planner no revisa tareas; usar reviewer para la revisión; despacho rechazado.')
  }
  const planners = tasks.filter((task) => task.role === 'planner')
  if (planners.length > 0) {
    if (tasks.some((task) => task.role !== 'planner') || tasks.some((task) => task.reviewBy !== undefined)) {
      throw new Error(
        'flow-stage: en etapa 5 el planner solo se despacha como rol único en su run (enmienda de plan o plan del tramo siguiente), '
        + 'sin builder, reviewer, integrator ni security y sin reviewBy; despacho rechazado.',
      )
    }
  }

  const executionOrReview = tasks.some((task) => task.role === 'builder' || task.role === 'integrator' || task.role === 'reviewer')
  if (executionOrReview) {
    const hasReviewer = tasks.some((task) => task.role === 'reviewer') || tasks.some((task) => task.reviewBy === 'reviewer')
    if (!hasReviewer) {
      throw new Error('flow-stage: en etapa 5, un run con tareas de ejecución/revisión exige reviewer (una tarea de rol "reviewer" o reviewBy: "reviewer"); despacho rechazado.')
    }
  }
  const builders = tasks.filter((task) => task.role === 'builder')
  if (builders.length > 1 && !tasks.some((task) => task.role === 'integrator')) {
    throw new Error(
      `flow-stage: en etapa 5 hay ${builders.length} builders y se exige una tarea de rol "integrator" `
      + '(más de un builder / trabajo paralelo o solapado); despacho rechazado.',
    )
  }
}

/** Read the state and validate the dispatched tasks; returns the state for the caller. */
export function assertFlowStageDispatch(ctx: LookupContext, agent: unknown, tasks: readonly TaskSpec[]): FlowStageState {
  const state = readFlowStage(ctx, agent)
  validateFlowStageTasks(state, tasks)
  return state
}
