import { defineTool } from '@deepseek-ai/dsh-tools'
import type { Context } from '@deepseek-ai/cordis'
import type { SwarmService } from '../service.js'
import type { TaskSpec } from '../domain/types.js'
import type { TaskPolicy } from '../policy.js'
import type { WaitMode } from '../wait.js'
import type { RequestBudget } from '../request-ledger.js'
import { assertFlowStageDispatch } from '../flow-stage.js'

const taskObservationSchema = {
  type: 'object' as const, additionalProperties: false,
  description: 'Required for new policy runs: copy the attempt/state/revocation from swarm_status; refresh after a stale decision.',
  properties: { attemptId: { type: 'string' as const }, status: { type: 'string' as const, required: true as const }, attemptRevoked: { type: 'boolean' as const } },
}
const policyFields = {
  evidence: { type: 'string' as const, enum: ['advisory', 'required'], description: 'Advisory records artifact warnings; required holds invalid artifacts.' },
  review: { type: 'string' as const, enum: ['off', 'warn', 'strict'], description: 'Warn preserves unavailable/exhausted verdicts; strict holds them for human decision.' },
  isolation: { type: 'string' as const, enum: ['advisory', 'strict'], description: 'Strict is refused unless enforced read, write and descendant confinement is certified.' },
}
const artifactSchema = {
  type: 'object' as const, additionalProperties: false,
  properties: {
    path: { type: 'string' as const, required: true as const },
    format: { type: 'string' as const, required: true as const, enum: ['json', 'jsonl', 'text', 'binary'] },
    sha256: { type: 'string' as const },
    requiredKeys: { type: 'array' as const, items: { type: 'string' as const } },
    schemaVersion: { oneOf: [{ type: 'string' as const }, { type: 'number' as const }] as const },
    minRecords: { type: 'integer' as const, description: 'Minimum 1 record when supplied; validated by the artifact contract.' },
    maxBytes: { type: 'integer' as const, description: 'Byte cap 1–16777216; default 1048576 for structural contracts.' },
  },
}

const taskItemSchema = {
  type: 'object' as const,
  additionalProperties: true,
  properties: {
    id: { type: 'string' as const, required: true as const, description: 'Short unique task id (kebab-case)' },
    subject: { type: 'string' as const, required: true as const, description: 'One-line task subject' },
    description: { type: 'string' as const, required: true as const, description: 'Full task brief for the task agent' },
    role: { type: 'string' as const, required: true as const, description: 'Duty-table role (architect | builder | reviewer | integrator, or a custom role)' },
    blockedBy: { type: 'array' as const, items: { type: 'string' as const }, description: 'Task ids that must complete before this one starts' },
    reviewBy: { type: 'string' as const, description: 'Role that reviews this task\'s output after completion (e.g. reviewer); rejections loop back with feedback up to reviewLoops times' },
    reviewGate: { type: 'string' as const, description: '\'agent\' (default) or \'human\' — human routes the verdict to dashboard Approve/Reject buttons' },
    writes: { type: 'array' as const, items: { type: 'string' as const }, description: 'Advisory write scopes, not a filesystem lock. Overlaps produce a dispatch warning.' },
    policy: { type: 'object' as const, additionalProperties: false, properties: policyFields, description: 'Per-task policy may strengthen but cannot weaken the run policy floor.' },
    model: {
      type: 'object' as const,
      additionalProperties: true,
      description: 'Optional { provider, model, reasoningEffort } for this task. Locked role pins take precedence.',
      properties: {
        provider: { type: 'string' as const, required: true as const },
        model: { type: 'string' as const, required: true as const },
        reasoningEffort: { type: 'string' as const, description: 'Optional effort override for this task (for example low for a low-risk review).' },
      },
    },
    evidence: {
      type: 'object' as const,
      additionalProperties: true,
      description: 'Artifact checks are advisory by default, mandatory with policy.evidence=required. Commands must exit zero and run at the workspace root through pwsh on Windows, bash elsewhere (not cmd.exe). Structural validity is not domain or clinical approval.',
      properties: {
        files: { type: 'array' as const, items: { type: 'string' as const }, description: 'Workspace-relative nonempty artifact paths; enforced only in required mode.' },
        artifacts: { type: 'array' as const, items: artifactSchema, description: 'Bounded structural/digest contracts; maximum 16 MiB per artifact.' },
        commands: { type: 'array' as const, items: { type: 'string' as const }, description: 'Commands that must exit 0. Run by pwsh on Windows (bash elsewhere), from the workspace root. Example: "npm run check" or "if (Test-Path app/build.gradle.kts) { exit 0 } else { exit 1 }". Do NOT use cmd.exe-only syntax.' },
      },
    },
  },
}

/** The tool registry surface this module uses; mirrors WebServerLike in routes.ts. */
interface ToolsLike {
  register(definition: unknown): () => void
}

/**
 * Register the model-facing swarm tools into the global tools layer.
 *
 * Resolves the registry with ctx.get('tools') rather than the ctx.tools
 * property: this plugin declares no `inject` for its optional services, and
 * cordis throws "cannot get property ... without inject" on property access
 * alone. ctx.get() is the un-guarded lookup, same as registerSwarmRoutes does
 * for webServer.
 */
export function registerSwarmTools(ctx: Context, service: SwarmService): () => void {
  const tools = ctx.get('tools') as unknown as ToolsLike | undefined
  if (tools === undefined) return () => {}
  const definitions: unknown[] = []

  definitions.push(defineTool({
    name: 'swarm_dispatch',
    description:
      'Submit a swarm run: a task DAG executed by parallel role agents (models come from the swarm duty table; check the Swarm dashboard tab). '
      + 'Use ONLY when the human explicitly asks for a swarm / multi-agent run — never as a default way to work a task. '
      + 'Shape: ONE run per goal — put parallel workstreams in the same DAG as concurrent tasks, never in separate runs. '
      + 'The flow never injects an architect review automatically: dispatch an explicit architect task only for a closed technical consultation '
      + '(1–3 questions, never an open plan review); architectReview=true is rejected in the flow. '
      + 'Role/stage gate: the dispatching session\'s approved flow mode/stage (flowStage) must exist and allow every task role and reviewBy before the run is created; '
      + 'no state or no service rejects the dispatch. Stage 5 requires reviewer/reviewBy for execution/review tasks and requires an integrator with more than one builder; '
      + 'Stage 4 allows planner, the technical architect consultation and reviewer (plan or plan-revision verification); the gate allows the reviewer there, while the stage-4 skill sets when that verification is mandatory. '
      + 'architect is not allowed at stage 5 (architectReview=true there is rejected); planner is allowed at stage 5 only as a sole planner run (plan amendment or next-tramo plan) and cannot be mixed with execution/review tasks. '
      + 'IMPORTANT: this returns when the run is CREATED, not finished — a run is finished only when swarm_status/swarm_wait shows it completed; '
      + 'never report a run as done without that. '
      + 'HARD LIMIT: one active run per chat — if this chat already has a running swarm, the dispatch is REJECTED. '
      + 'Sequential runs must wait: call swarm_wait on the active run until it completes (you will get a notification), then dispatch the next. '
      + 'Returns the run id; tasks dispatch once the run is endorsed (the human endorses on the dashboard, or pass endorse=true ONLY when the human already approved spawning).',
    parameters: {
      title: { type: 'string', required: true, description: 'Run title shown on the dashboard' },
      spec: { type: 'string', required: true, description: 'The overall objective handed to every task agent as context' },
      tasks: { type: 'array', required: true, items: taskItemSchema, description: 'Ordered task list; independent tasks run in parallel' },
      policy: { type: 'object', additionalProperties: false, description: 'Versioned acceptance policy; defaults to advisory evidence, warn review, advisory isolation.', properties: { version: { type: 'integer', enum: [1], required: true }, ...policyFields } },
      budget: { type: 'object', additionalProperties: false, description: 'Run-level observed-request budget; hard mode is refused on uncertified hosts. Token/cost values are advisory, not enforced caps.', properties: { mode: { type: 'string', enum: ['advisory', 'hard'], required: true }, maxRequests: { type: 'integer', description: 'Nonnegative observed-reservation limit for this run.' }, maxTokens: { type: 'integer', description: 'Nonnegative advisory token allowance; not a certified cap.' }, maxCostUsd: { type: 'number', description: 'Nonnegative advisory USD allowance; actual cost remains unknown.' } } },
      endorse: { type: 'boolean', description: 'Set true ONLY when the human has explicitly approved spawning this run' },
      architectReview: { type: 'boolean', description: 'Rejected as true in the flow: the Architect is dispatched as an explicit task for 1–3 closed questions; there is no automatic open plan review.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    isConcurrencySafe: () => false,
    execute: async (args, exec) => {
      const tasks = args.tasks as TaskSpec[]
      // T2.7: reject before any run/child exists. The session comes from the
      // caller agent (exec.agent), and the approved mode/stage comes ONLY from
      // the read-only flowStage service for that session.
      const flow = assertFlowStageDispatch(ctx, exec.agent, tasks)
      if (args.architectReview === true) {
        throw new Error(
          flow.stage === 5
            ? 'flow-stage: en etapa 5 no se permite architect; no pidas architectReview=true en este despacho.'
            : 'flow-stage: el flujo no pide una revisión abierta del plan; convocá al Architect como tarea explícita con 1–3 preguntas cerradas (architectReview=true rechazado).',
        )
      }
      // The flow never injects an architect review: the Lead dispatches an
      // explicit architect task only for a closed technical consultation.
      // The service keeps the upstream injection behavior for direct callers.
      const architectReview = false
      const result = service.dispatch(
        {
          title: args.title,
          spec: args.spec,
          // Preserve validated contracts, including unknown fields for the domain
          // validator to reject rather than silently weakening their semantics.
          tasks,
          ...(args.policy !== undefined ? { policy: args.policy as TaskPolicy } : {}),
          ...(args.budget !== undefined ? { budget: args.budget as RequestBudget } : {}),
          ...(args.endorse === true ? { endorse: true } : {}),
          ...(architectReview !== undefined ? { architectReview } : {}),
        },
        exec.agent,
      )
      const status = result.status === 'running'
        ? 'endorsed — dispatching now'
        : 'awaiting human endorsement on the Swarm dashboard'
      return `Run ${result.runId} created with ${result.taskCount} tasks — ${status}. Track with swarm_status or the Swarm tab.`
    },
  }))

  definitions.push(defineTool({
    name: 'swarm_status',
    description: 'Report the current swarm board: runs, task states, models in use, and the latest per-task notes.',
    parameters: {
      runId: { type: 'string', description: 'Limit the report to one run (omit for all recent runs)' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    isConcurrencySafe: () => true,
    execute: async (args) => service.statusText(args.runId),
  }))

  definitions.push(defineTool({
    name: 'swarm_report',
    description:
      'Post an interim progress note from a swarm task agent to the dashboard (one line: what you are doing or just finished). '
      + 'Only the agent executing the tracked task may report; finish your turn to complete the task.',
    parameters: {
      taskId: { type: 'string', description: 'Your task id. Optional — the service resolves it from your session; pass it only to be explicit.' },
      note: { type: 'string', required: true, description: 'One-line progress note' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      if (exec.agent === undefined) throw new Error('swarm_report is only available to swarm task agents')
      return service.report(String(exec.agent.id), args.taskId === undefined ? undefined : String(args.taskId), args.note)
    },
  }))

  definitions.push(defineTool({
    name: 'swarm_interrupt',
    description:
      'Interrupt a stalled or runaway swarm task: aborts its child agent and requeues the task in the SAME run '
      + '(no relief sibling needed). Use when a task has been silent far past its nudge window or is producing '
      + 'nothing. Gated to the run\'s dispatching session.',
    parameters: {
      runId: { type: 'string', required: true, description: 'The run id' },
      taskId: { type: 'string', required: true, description: 'The running/dispatching task to interrupt' },
      observed: taskObservationSchema,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      service.interruptTask(args.runId, args.taskId, exec.agent === undefined ? undefined : String(exec.agent.id), args.observed)
      return `Task ${args.taskId} interrupted and requeued — the dispatcher will relaunch it. Track with swarm_status.`
    },
  }))

  definitions.push(defineTool({
    name: 'swarm_complete',
    description:
      'Mark a swarm task as completed when its work was finished OUTSIDE the swarm (e.g. you rescued it '
      + 'with your own subagents or direct edits). Gated to the run\'s dispatching session; other sessions '
      + 'must use the Swarm dashboard. This updates the run record so downstream tasks can proceed.',
    parameters: {
      runId: { type: 'string', required: true, description: 'The run id' },
      taskId: { type: 'string', required: true, description: 'The task that was completed outside the swarm' },
      observed: taskObservationSchema,
      summary: { type: 'string', description: 'One-line summary of how/where the work was completed' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      service.completeTaskExternally(args.runId, args.taskId, exec.agent === undefined ? undefined : String(exec.agent.id), args.summary ?? '', args.observed)
      return `Task ${args.taskId} marked completed — downstream tasks unblock automatically. Track with swarm_status.`
    },
  }))

  definitions.push(defineTool({
    name: 'swarm_retry',
    description:
      'Requeue a failed, blocked or acceptance-held swarm task for another attempt (recovery after a fix). '
      + 'Gated to the run\'s dispatching session; other sessions must use the Swarm dashboard.',
    parameters: {
      runId: { type: 'string', required: true, description: 'The run id' },
      taskId: { type: 'string', required: true, description: 'The failed/blocked/held task id to requeue' },
      observed: taskObservationSchema,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      service.retryTask(args.runId, args.taskId, exec.agent === undefined ? undefined : String(exec.agent.id), args.observed)
      return `Task ${args.taskId} requeued — the dispatcher will relaunch it when its blockers allow. Track with swarm_status.`
    },
  }))

  definitions.push(defineTool({
    name: 'swarm_wait',
    description:
      'Wait for meaningful swarm progress or a final-state predicate. Returns a bounded board report and durable cursor; pass that cursor next time to avoid missed changes. Heartbeats do not wake the default mode.',
    parameters: {
      runId: { type: 'string', description: 'Only wait for changes in this run (omit for any swarm activity)' },
      timeoutSeconds: { type: 'number', description: 'Max seconds to wait (default 240, max 600)' },
      afterSeq: { type: 'integer', description: 'Nonnegative durable cursor returned by the previous wait.' },
      mode: { type: 'string', enum: ['meaningful', 'any', 'terminal', 'drained', 'any-final'], description: 'Default meaningful; any includes heartbeats; terminal waits for the run, drained also requires resource cleanup; any-final waits for an accepted/failed task.' },
      maxChars: { type: 'integer', description: 'Bounded report size, 512–24000 characters; default 8000.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      const timeoutSeconds = Math.min(Math.max(args.timeoutSeconds ?? 240, 5), 600)
      return service.waitForChange(args.runId, timeoutSeconds * 1000, exec.signal, { ...(args.afterSeq !== undefined ? { afterSeq: args.afterSeq } : {}), ...(args.mode !== undefined ? { mode: args.mode as WaitMode } : {}), ...(args.maxChars !== undefined ? { maxChars: args.maxChars } : {}) })
    },
  }))

  const disposers: Array<() => void> = []
  const dispose = (): void => {
    const errors: unknown[] = []
    for (const remove of disposers.splice(0).reverse()) {
      try { remove() } catch (error) { errors.push(error) }
    }
    if (errors.length > 0) throw new AggregateError(errors, 'swarm tool cleanup failed')
  }
  try {
    for (const definition of definitions) disposers.push(tools.register(definition))
  } catch (error) {
    try { dispose() } catch (cleanup) { throw new AggregateError([error, cleanup], 'swarm tool registration and rollback failed') }
    throw error
  }
  return dispose
}
