# Fork local de dsh-swarm-orchestrator

- **Repositorio de origen:** https://github.com/linkbag/dsh-swarm-orchestrator
- **Tag de origen:** `v0.6.36`
- **Commit de origen:** `4483626fc76a74233b67e49524a634de4315bab5`
- **Fecha de clonado:** 2026-12-14
- **Rama local:** `local/roles`
- **Remotos:** `origin` y `upstream` apuntan al repositorio de origen (para rebases/PR).
- **Licencia:** se conserva `LICENSE` (MIT, copyright 2026 linkbag). Los cambios locales también se ofrecen bajo MIT.

## Cambios locales

### T2.1 — Read-only por rol, J10 y evidencia

- `src/config.ts`: nueva opción `readOnlyPresets` (por defecto `swarm-architect`, `swarm-planner`, `swarm-reviewer`, `swarm-security`), lista configurable de `agentPreset` read-only.
- `src/domain/duty-table.ts`: helper `roleIsReadOnly(role, readOnlyPresets)`; el criterio es el `agentPreset` del rol, no la autoridad del run.
- `src/service.ts`:
  - el prompt de tarea/revisión recibe el criterio read-only por rol, además del read-only de la autoridad del run;
  - el arquitecto inyectado no recibe archivo de plan si su rol es read-only, aunque la autoridad del run sea `workspace-write`;
  - una tarea de rol read-only con `evidence.commands` se rechaza al despachar, antes de crear el run, con un error explícito (el ejecutor de evidencia usa la autoridad del run);
  - se mantiene el prompt J10 y el archivo de plan para roles de escritura.
- `src/dispatch/spawn.ts`:
  - prompts de tarea/revisión read-only sin J10 ni archivo de plan, pidiendo el artefacto/revisión completo en la respuesta final;
  - el prompt de revisión read-only no ofrece el reporte en disco del hijo.
- La autoridad capturada del run no se modifica por el criterio de rol.

### T2.2 — Cuota/flex que recorre la cadena antes de pausar

- `src/dispatch/spawn.ts`: una falla de candidato por `QUOTA` (clasificador existente) intenta el siguiente candidato de la cadena dentro del mismo intento; si se agota la cadena, el resultado viaja con `chainExhausted: true`. Se agregan `isFlexCandidate()` e `isExhaustingCandidateFailure()`: un `TIMEOUT` de un candidato flex (provider/model con `flex`) también agota ese candidato en el intento. `RATE_LIMIT` y otros transitorios mantienen su reintento normal. El walk de esfuerzo no se ejecuta cuando la cadena quedó agotada.
- `src/service.ts`: una cadena agotada es terminal (no consume `maxRetries` repitiendo el mismo flex); con run policy se marca `humanHold` y se pausa el run. El evento `task/model-fallback` conserva el motivo (`unavailable`/`quota`/`timeout`). Se pausa solo al agotar la cadena o por la política existente.

### T2.4 — Textos del badge y de la tarjeta

- `client/badge.ts`: `badgeLine()` solo agrega el estado del stream cuando no es `live`; un run fallido ya no se muestra como `failed · live`.
- `client/index.ts`: usa `badgeLine()`.
- `client/ToolDispatchCard.tsx`: `dispatchCardLabelKey()` usa `card.live` solo para runs `running`/`planning`; los terminales usan `card.viewRun`/`card.runLink`, sin “live progress”.
- `client/locale.ts`: claves nuevas `card.viewRun` y `card.runLink` en inglés y chino. No se agregó español: el cliente registra diccionarios completos y no existe hoy un catálogo `es` (traducir las ~250 claves queda fuera de esta tarea).

## Tests agregados / actualizados

- `tests/failures.test.ts`: T2.2 (cuota + fallback OK, cuota agotada en toda la cadena, cuota en rechazo de start, flex TIMEOUT sin bucle por effort rungs, `RATE_LIMIT` no agota) y helpers del clasificador.
- `tests/service.test.ts`: T2.2 integración (cuota + fallback, todos agotados → pausa, cuota + flex TIMEOUT → pausa sin reintentos) y T2.1 (prompt read-only sin J10, escritura con J10, rechazo de `evidence.commands`, revisión read-only, autoridad del run intacta, arquitecto read-only sin plan).
- `tests/artifacts-policy.test.ts`: contratos de prompts T2.1.
- `tests/config.test.ts`: default/override de `readOnlyPresets`.
- `tests/badge.test.ts` y `tests/client-state.test.ts`: etiquetas T2.4.

## T2.7 (NO implementado) — contrato esperado con `dsh-flow-stage`

T2.7 no se implementó en este fork. Para activarlo se espera un servicio host-only del bundle `dsh-flow-stage` (sin tipos de evento de sesión nuevos), accesible desde el contexto del plugin de Swarm, con una lectura síncrona o awaitable por `sessionId` de la sesión que despacha. Contrato mínimo esperado:

```ts
interface FlowStageService {
  // Estado fijado/aprobado por el operador para ESTA sesión.
  // undefined/null = no hay estado válido (no asumir completo ni abreviado).
  getStage(sessionId: string):
    | { modo: 'completo' | 'abreviado'; etapa: 0 | 1 | 2 | 3 | 4 | 5 | 6; updatedAt?: number; approvedBy?: string }
    | undefined
    | Promise<...>
}
```

Qué habría que tocar en el fork (fuera de alcance hoy):

1. `src/config.ts` / servicio de `dsh-flow-stage`: nombre de servicio o mecanismo de lectura configurable; si no hay servicio o no hay estado, comportamiento conservador (rechazar despacho de roles de Swarm).
2. `src/service.ts` (`dispatch`, antes de `run/created`): leer el estado de la sesión que despacha usando el `sessionId` capturado; validar cada tarea y `reviewBy` contra el mapa de etapa/modo (README §3.7), rechazando roles fuera del mapa y runs de etapa 5 sin reviewer; validar integrator solo con más de un builder/paralelo/solapado; permitir security sin exigirlo. El `RunDispatchContext` o un campo del run conviene que registre la etapa/modo observados para auditoría (sin inventar tipos de evento de sesión).
3. `src/tools/index.ts` y `src/service.ts`: devolver el error de validación en `swarm_dispatch` antes de crear el run/child; no agregar una herramienta para que el Lead cambie etapa/modo.
4. `src/domain/types.ts`: tipos del estado leído (si no viven en el bundle de etapa) y, si se audita en el run, el snapshot etapa/modo.
5. `src/dispatch/spawn.ts`: sin cambios obligatorios para la validación; no convertir el estado en un prompt del rol ni modificar la autoridad del run.
6. Tests: rol fuera de etapa rechazado antes de crear child, rol válido permitido, consulta técnica de etapa 4 permitida, abreviado sin architect/planner, etapa 5 sin reviewer rechazada, multi-builder sin integrator rechazado, un solo builder no exige integrator, security permitido/no exigido, sin estado → rechazo conservador.

Bloqueos conocidos para T2.7: el servicio de `dsh-flow-stage` y su nombre/API aún no existen en este checkout; no se tocó ese bundle.

## Instalación, build y tests ejecutados (2026-12-14)

El entorno de esta sesión tenía `/run/user/1000` en solo lectura para el sandbox, por lo que pnpm 12.26.0 necesita dirigir su runtime/caché/store dentro del checkout. Se usaron directorios temporales dentro del repo (eliminados después; no quedan en git):

```sh
XDG_RUNTIME_DIR="$PWD/.runtime" XDG_CACHE_HOME="$PWD/.cache" \
XDG_STATE_HOME="$PWD/.state" XDG_DATA_HOME="$PWD/.data" \
pnpm install --frozen-lockfile --store-dir "$PWD/.pnpm-store"
# exit 0 — 144 paquetes, prepare/build OK (esbuild 0.28.2)

pnpm run build
# exit 0 — lib + client bundle (v0.6.36)

pnpm run verify:build
# exit 0 — version 0.6.36, 64 inputs, 55 outputs, 7 tools

pnpm run typecheck
# exit 0

pnpm test
# baseline antes de los cambios: 1029 passed, 1 failed intermitente
#   tests/store-ownership.test.ts > rejects a contender while an old owner is paused...
#   SyntaxError: Unexpected end of JSON input al leer un archivo de handshake parcial;
#   el reintento aislado del archivo pasó (23/23).
# después de los cambios: 40 files, 1050 tests passed, exit 0.
```

Remotos: `origin` y `upstream` = `https://github.com/linkbag/dsh-swarm-orchestrator` (fetch y push).
`git describe --tags --always` antes de los commits locales: `v0.6.36`.

Commits locales sobre `4483626` (`v0.6.36`):

- `f0e0730` — T2.1/T2.2/T2.4: role read-only, quota fallback, honest live labels.
- `0b9c3e2` — docs: fork provenance and T2.7 stage/mode handoff.
- `904a09f` — docs: record install, build and test commands (this section).
- Commits posteriores de empaquetado (`FORK.md`/`NOTICE` en `package.json`) se ven con `git log`.
