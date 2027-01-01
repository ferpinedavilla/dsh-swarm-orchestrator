# Fork local de dsh-swarm-orchestrator

> **DSH 0.3.0-rc.5 (2026-12-23, versión 0.6.42).** Se integró upstream
> `v0.6.41` (visibilidad de DSH 0.3.0-rc.3) en la rama `local/roles` mediante
> la rama `compat/0.3.0-rc.5`. Se conservan los parches locales (T2.1, T2.2,
> T2.4, T2.7 y el fallback de proveedor del 2026-12-21). Ajustes propios de
> 0.3.0-rc.5: `engines.dsh >=0.3.0-rc.5 <0.4.0`, devDependencies de DSH
> `0.3.0-rc.5`, `permissionPreset` en la autoridad delegada,
> `Context`/slots/React 19 en el cliente y rotación de candidatos combinada
> con el fallback de proveedor. Suite: 42 archivos, 1098 tests pasan y 1
> omitido; build de host/cliente y `verify:build` en verde. Prueba viva en un
> perfil aislado: run Swarm con builder + reviewer `completed`, captura del
> dictamen del reviewer y gate de etapa leído del `flowStage` real.

- **Repositorio de origen:** https://github.com/linkbag/dsh-swarm-orchestrator
- **Tag de origen:** `v0.6.36`
- **Commit de origen:** `4483626fc76a74233b67e49524a634de4315bab5`
- **Fecha de clonado:** 2026-12-14
- **Rama local:** `local/roles`
- **Remotos:** `origin` y `upstream` apuntan al repositorio de origen (para rebases/PR).
- **Licencia:** se conserva `LICENSE` (MIT, copyright 2026 linkbag). Los cambios locales también se ofrecen bajo MIT.

## Cambios locales

### T2.1 — Read-only por rol, J10 y evidencia

- `src/config.ts`: nueva opción `readOnlyPresets` (por defecto `swarm-architect`, `swarm-planner`, `swarm-reviewer`, `swarm-security`, `swarm-researcher`), lista configurable de `agentPreset` read-only.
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
- `tests/flow-stage-gate.test.ts`: T2.7 (mapa completo/abreviado, reviewer/integrator/security, servicio ausente/estado indefinido, sesión).
- `tests/service.test.ts`: T2.7 integración por la herramienta real (rechazo sin run/child, etapa 5, etapa 4, servicio ausente).

## T2.7 — Validación dura de rol contra etapa/modo (implementada)

Se usa el servicio real del bundle `../dsh-flow-stage`: `ctx.get('flowStage')?.get(sessionId)` devuelve `{ mode, stage }` congelado o `undefined`. No se modificó `dsh-flow-stage` ni se instaló nada en `~/.dsh`.

### Cambios

- `src/flow-stage.ts` (nuevo):
  - tipos `FlowStageState`/`FlowStageService` y el mapa de README §3.7 (`FLOW_STAGE_ROLES`);
  - `dispatchingSessionId(agent)` toma el id de la sesión del Lead que llama a la herramienta (`agent.session.id`, con respaldo en `session.header.id`/`agent.id`, nunca una constante);
  - `readFlowStage(ctx, agent)` resuelve `ctx.get('flowStage')` en el momento del despacho, valida la forma y convierte servicio ausente, `get` que falla, `undefined` o valor inválido en rechazo conservador;
  - `validateFlowStageTasks(state, tasks)` valida cada rol y cada `reviewBy` contra el mapa, y en etapa 5 exige reviewer y (con más de un builder) integrator; además, en etapa 5 el planner solo se admite como rol único de su run y nunca como `reviewBy`;
  - `assertFlowStageDispatch(ctx, agent, tasks)` hace lectura + validación.
- `src/tools/index.ts`: `swarm_dispatch` llama a `assertFlowStageDispatch(ctx, exec.agent, tasks)` **antes** de `service.dispatch`; un rechazo no crea run ni child. El flujo no inyecta nunca una revisión automática de `architect`: el Lead despacha una tarea `architect` explícita solo para una consulta acotada; `architectReview: true` se rechaza en cualquier etapa (en la 5, porque no hay architect). La descripción de la herramienta anuncia el gate. No se agregó herramienta para cambiar etapa/modo.
- Tests: `tests/flow-stage-gate.test.ts` (18 casos puros: resolución del servicio, sesión, mapa, `reviewBy`, reviewer/integrator/security, planner acotado en etapa 5, ausencia/undefined/inválido) y 4 casos de integración en `tests/service.test.ts` por la herramienta real y el servicio real (rechazo sin run ni child, sesión usada, servicio ausente/estado indefinido, roles válidos, etapa 4, etapa 5, supresión de architect). `tests/tool-contracts.test.ts` se adaptó al gate.

### Interpretaciones resueltas

- **Etapa 5 y reviewer**: se exige reviewer/reviewBy cuando el run contiene tareas de ejecución/revisión (`builder`, `integrator` o `reviewer`); un run solo de `security` no se considera ejecución/revisión. El reviewer puede ser una tarea de rol `reviewer` o cualquier tarea con `reviewBy: "reviewer"`. Esto sigue README §3.7 (“reviewer obligatorio en las tareas de ejecución/revisión”).
- **Integrator**: se exige con más de un `builder` (el caso de trabajo paralelo/solapado del mapa). Con un solo builder no se exige. Un integrator presente con un solo builder no se rechaza (T2.7 pide “no exigirlo”, no prohíbe invocarlo).
- **Security**: se permite en etapa 5 y nunca se exige.
- **Mapa**: modo `completo` admite etapas 0–6 con los roles de README §3.7; modo `abreviado` solo admite etapas 0 y 5; etapa 0 de abreviado no despacha roles; `architect`/`planner` quedan rechazados en abreviado. En `completo` etapa 5 el planner se admite solo como rol único de su run (plan del tramo siguiente o enmienda de plan) y no como `reviewBy`; un run solo de planner no exige reviewer.
- **Fuente única**: solo el estado leído del servicio de la sesión; no hay fallback a `completo`/`abreviado`, ni configuración que lo sustituya.
- **Inyección de architect**: `swarm_dispatch` no inyecta nunca esa tarea en el flujo. El servicio conserva `requireArchitectReview` para llamadas directas fuera de la herramienta. `architectReview: true` se rechaza en cualquier etapa; el Architect solo se despacha como tarea explícita en las etapas 2 y 4, con 1–3 preguntas cerradas y sin revisión abierta del plan.

### Extensión 2026-12-20 — plan por tramos y contingencias de etapa 5

- **Mapa**: modo `completo`, etapa 5, suma `planner`. El planner se admite solo como rol único de su run; el run no mezcla builder, reviewer, integrator ni security. Un run solo de planner no exige reviewer. El planner no puede ser `reviewBy` de ninguna tarea en etapa 5. La etapa 5 sigue rechazando `architect` y `architectReview: true`; la inyección automática de architect sigue suprimida.
- **Plan por tramos**: el número de tramos y su plan no viven en el estado del fork ni en un contador; los dicta el planner según el plan director y los criterios de corte, y el Lead los transcribe y commitea. La etapa 5 puede dictar el plan del tramo siguiente dentro del director aprobado o hasta dos enmiendas acotadas del plan vigente por plan director. La aprobación del plan director por el operador autoriza esas convocatorias acotadas. (Actualizado 2026-12-28: ver la extensión siguiente.)
- **Tests**: `tests/flow-stage-gate.test.ts` cubre planner solo permitido, mezcla planner+ejecución/revisión rechazada, planner con `reviewBy` rechazado y planner como `reviewBy` rechazado; `tests/service.test.ts` cubre por la herramienta real el run solo de planner en etapa 5 y el rechazo de los casos mezclados antes de crear run. `tests/flow-stage-gate.test.ts` conserva los casos de mapa, reviewer, integrator, security, servicio ausente e inválido.

### Extensión 2026-12-28 — reviewer en etapa 4 y cupo por versión del plan del tramo

- **Mapa**: modo `completo`, etapa 4, suma `reviewer` junto a `planner` y `architect` (consulta técnica). El reviewer se admite como tarea propia y como `reviewBy` de una tarea de planner; `builder` sigue rechazado. El gate no exige el reviewer en la etapa 4: no hay estado que distinga un plan inicial de una revisión. La skill de etapa 4 lo hace obligatorio al revisar un plan ya aprobado y opcional en el primer plan.
- **Cupo**: sigue siendo dos enmiendas efectivas por plan, pero por versión aprobada del plan del tramo vigente y no por plan director. El plan del tramo siguiente es una versión nueva con su propio cupo. Al agotarlo se vuelve a la etapa 4; la versión nueva se verifica por el reviewer y, con la vuelta a la etapa 5 aprobada por el operador, arranca con cupo nuevo. No hay contador en el estado del fork ni en el gate.
- **Tests**: `tests/flow-stage-gate.test.ts` actualiza el caso de etapa 4 (planner, architect y reviewer permitidos; builder rechazado; planner con `reviewBy: reviewer` permitido). `tests/service.test.ts` no cambia.

### Extensión 2026-12-29 — reviewer acotado al delta y sin gate sobre el reviewer

- **Gate**: una tarea de rol `reviewer` no admite `reviewBy` en ninguna etapa (rechazo en `validateFlowStageTasks`); su veredicto es el artefacto que el Lead verifica y transcribe. Antes se podía despachar una tarea `reviewer` con `reviewBy: reviewer`, que creaba una segunda sesión de Claude/Sonnet sobre el mismo veredicto.
- **Prompt de revisión** (`buildReviewPrompt`): incluye los resultados de evidencia ya registrados por el dispatcher (comando, exit code y cola acotada) y declara el alcance delta (diff de los archivos del contrato); pide verificar sólo el delta y no re-ejecutar toda la evidencia. El veredicto agrupa todos los bloqueantes en una pasada.
- **Fallback de cuota**: un rechazo de arranque (`start`) se atribuye al candidato que falló; la escalera de esfuerzo reintenta ese candidato y no cae a `chain[0]`, por lo que un fallback con esfuerzo no vuelve a golpear al primario con cuota agotada.
- **Skills y prompt de etapa**: prohíben `reviewBy` en tareas de reviewer, exigen verificar el delta y, tras dos NO APROBADO consecutivos, no despachar otra versión sin la vuelta de etapa/consulta técnica.
- **Tests**: `tests/flow-stage-gate.test.ts` cubre el rechazo; `tests/failures.test.ts` cubre el fallback con rechazo de esfuerzo; `tests/artifacts-policy.test.ts` cubre el prompt de revisión con evidencia registrada y alcance delta.

### Límite conocido

El gate se aplica en la herramienta `swarm_dispatch` (camino del Lead). El comando humano `/swarm <goal>` de `src/command.ts` es otro camino directo al servicio y no se modificó en T2.7; su DAG fijo `architect`+`builder` no encaja en un único estado del mapa de README §3.7.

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
# exit 0 — version 0.6.36, 65 inputs, 57 outputs, 7 tools

pnpm run typecheck
# exit 0

pnpm test
# baseline antes de los cambios: 1029 passed, 1 failed intermitente
#   tests/store-ownership.test.ts > rejects a contender while an old owner is paused...
#   SyntaxError: Unexpected end of JSON input al leer un archivo de handshake parcial;
#   el reintento aislado del archivo pasó (23/23).
# después de T2.1/T2.2/T2.4: 40 files, 1050 tests passed, exit 0.
# después de T2.7: 41 files, 1071 tests passed, exit 0.
```

Remotos: `origin` y `upstream` = `https://github.com/linkbag/dsh-swarm-orchestrator` (fetch y push).
`git describe --tags --always` antes de los commits locales: `v0.6.36`.

Commits locales sobre `4483626` (`v0.6.36`):

- `f0e0730` — T2.1/T2.2/T2.4: role read-only, quota fallback, honest live labels.
- `0b9c3e2` — docs: fork provenance and T2.7 stage/mode handoff.
- `904a09f` — docs: record install, build and test commands (this section).
- Commits posteriores de empaquetado (`FORK.md`/`NOTICE` en `package.json`) se ven con `git log`.

### Extensión 2026-12-21 — fallback de proveedor para DeepSeek Flash

Regla exacta, aprobada por el operador:

- Solo en runs de Swarm, en la cadena de candidatos de un rol o de un override
  de tarea. Si un candidato es `neuralwatt/deepseek-v4.1-flash`, el siguiente
  candidato es `opencode-go/deepseek-v4.1-flash`; si el fallback ya aparece más
  adelante, se mueve a esa posición y se elimina la ocurrencia anterior (sin
  duplicar). Si ya está inmediatamente después, la cadena no cambia.
- No aplica a `deepseek-account`, `neuralwatt-flex`, Sonnet, GLM 5.3, Kimi ni
  OpenCode Go de otros modelos. La cadena de security (Kimi) y la de
  architect/reviewer (Sonnet → GLM 5.3 Flex) quedan como estaban.
- No se agrega fallback a `subagent_planner` ni a ningún otro tool fijo: esos
  tools no tienen cadena de fallback. El Lead lo elige el operador en cada chat
  y no se cambia por esta política. El `agentPreset` read-only del rol y la
  autoridad capturada del run no cambian.

Implementación:

- `src/domain/provider-fallback.ts` (nuevo): función pura
  `applyProviderFallback(chain)` y helpers
  `isNeuralwattDeepSeekFlash`/`isOpenCodeGoDeepSeekFlash`. Preserva los objetos
  de candidato y es idempotente; no muta la entrada.
- `src/service.ts`: `resolveCandidates` aplica la regla después de armar la
  cadena, tanto en el camino de override de tarea como en la cadena del rol y
  en el route capturado del run (incluido el dispatch de revisión, que usa el
  mismo método). No se tocaron `src/dispatch/spawn.ts` ni la selección de
  autoridad.

Pruebas (sin saldo real: fake provider con fallos tipados):

- `tests/provider-fallback.test.ts` (11 casos): alta del fallback, inserción
  entre primario y siguiente, no duplicado, reposición desde más adelante,
  override al frente, cadenas sin DeepSeek Flash intactas, exclusión de
  GLM/Kimi/Sonnet/DeepSeek Account, identidad de objetos e idempotencia.
- `tests/service.test.ts` (4 casos nuevos de integración): builder
  `neuralwatt/deepseek-v4.1-flash` sin fallback en el rol que falla con
  `ACCOUNT_QUOTA` (402) y completa en `opencode-go/deepseek-v4.1-flash`
  registrando `task/model-fallback`; override de tarea a Neuralwatt DeepSeek
  Flash con OpenCode Go inmediatamente después; cadena Sonnet → GLM sin
  OpenCode Go; fallback OpenCode Go ya presente sin duplicarse.
- El clasificador existente (`src/failures.ts`) ya reconoce los códigos con
  `QUOTA`, `CREDITS_EXHAUSTED` e `INSUFFICIENT_BALANCE` como `quota`; los tests
  usan `QUOTA` (429) y `ACCOUNT_QUOTA` (402). No se consumió saldo y no se
  amplió la política de fallos transitorios. Un 402 con un código desconocido
  que no contenga esas señales sigue clasificándose como fallo permanente y no
  recorre la cadena; si el proveedor real devuelve ese caso, es un mapeo
  acotado posterior.

Comandos ejecutados (2026-12-21):

```sh
cd dsh-swarm-orchestrator
pnpm test -- tests/provider-fallback.test.ts tests/service.test.ts
# 1086 passed, 1 failed de bundle-freshness porque las fuentes cambiaron y
# todavía faltaba el build; se corrió el build y volvió a verde.
pnpm run build
# exit 0 — lib + client bundle (v0.6.36)
pnpm run typecheck
# exit 0
pnpm run verify:build
# exit 0 — version 0.6.36, 66 inputs, 59 outputs, 7 tools
pnpm test
# 42 files, 1087 tests passed, exit 0
```

El build actualiza `lib/` (ignorado por git), que es lo que carga el perfil. Un
host en ejecución no ve el `lib` nuevo hasta **reiniciar el host**; el smoke
post-reinicio corresponde al operador o a una sesión nueva.
