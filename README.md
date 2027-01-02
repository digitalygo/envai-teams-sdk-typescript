# Envai Teams TypeScript SDK

A Node.js 22+ ESM client for the Envai Teams **alpha** API and #50 candidate. It includes typed primitives for the complete **150-operation HTTP contract**, with the original 93-operation project client and separate human, public, internal and billing clients, the pinned ATP event types (verified by the generator), async SSE streams, turn helpers, and opt-in signed client tools.

**Status:** alpha prerelease available as a [GitHub release archive](https://github.com/digitalygo/envai-teams-sdk-typescript/releases/tag/v1.0.0-alpha.1). The package is not currently published to the npm registry. Prerelease APIs may change; review upgrades deliberately. API compatibility limits are described below.

The working tree is based on the `1.0.0-alpha.5` manifest, which is a baseline and not a new release. The project resource additions described under [Project resources](#project-resources) are unreleased source changes; nothing here claims they are pushed or published. The archive links below stay historical and do not contain these features.

- [Installation and configuration](https://github.com/digitalygo/envai-teams-sdk-typescript/blob/alpha/docs/getting-started.md)
- [API and models](https://github.com/digitalygo/envai-teams-sdk-typescript/blob/alpha/docs/api-reference.md) · [reviewed SDK operations](https://github.com/digitalygo/envai-teams-sdk-typescript/blob/alpha/docs/api-inventory.md)
- [Streaming and recovery](https://github.com/digitalygo/envai-teams-sdk-typescript/blob/alpha/docs/streaming.md)
- [Client-tool safety and deployment](https://github.com/digitalygo/envai-teams-sdk-typescript/blob/alpha/docs/client-tools.md)

## Install the release archive

The pinned archive here is the historical pre-Wiki release. Wiki V1 requires an alpha artifact containing the contract-3 changes described in this branch; the old archive does not provide those APIs.

Install the historical GitHub package archive into your application:

```sh
npm install "https://github.com/digitalygo/envai-teams-sdk-typescript/releases/download/v1.0.0-alpha.1/digitalygo-envai-client-1.0.0-alpha.1.tgz"
```

This installs `@digitalygo/envai-client` version `1.0.0-alpha.1` from GitHub, without relying on npm registry publication. Commit your application's lock file. This is a Node-only ESM package; it does not claim browser or CommonJS compatibility.

### Build from source instead

```sh
git clone --branch v1.0.0-alpha.1 https://github.com/digitalygo/envai-teams-sdk-typescript.git
cd envai-teams-sdk-typescript
npm ci --ignore-scripts
npm run build
npm pack
```

After building, install the local `.tgz` filename printed by `npm pack`. Use a reviewed commit or the `v1.0.0-alpha.1` tag for a reproducible source build; the `alpha` branch tracks unreleased work.

## Quick start

```ts
import { EnvaiClient } from '@digitalygo/envai-client';

const client = new EnvaiClient({
  baseUrl: 'https://api.example.com/api/v1',
  apiKey: process.env.ENVAI_API_KEY,
});

// These calls create real resources when you run them.
const workspace = await client.workspaces.create({ body: { name: 'Research' } });
const chat = await client.chats.create({
  workspace_id: workspace.id,
  body: { team_id: 'team_YOUR_EXISTING_TEAM_ID' },
});
const result = await client.sendAndWait(chat.id, { message: 'Hello!' });
console.log(result.text, result.terminal.type, result.lastSeq);
if (result.terminal.type !== 'turn.completed') {
  throw new Error(`Turn ended with ${result.terminal.type}`);
}
```

Provide your own credentials and existing team ID. The constructor reads no environment variables and makes no network calls. A base URL containing only an origin gets `/api/v1`; an explicit path is treated as the complete API prefix. Trailing slashes are removed. Use your deployment’s public API URL and HTTPS in production. HTTP is accepted for local development and is not automatically upgraded to HTTPS.

See [typed quickstart](https://github.com/digitalygo/envai-teams-sdk-typescript/blob/alpha/examples/quickstart.ts), [client tools](https://github.com/digitalygo/envai-teams-sdk-typescript/blob/alpha/examples/client-tools.ts), and the [durable-store adapter example](https://github.com/digitalygo/envai-teams-sdk-typescript/blob/alpha/examples/postgres-tool-store.ts). Examples are typechecked. The supported PostgreSQL adapter is tested with SQL test doubles and disposable PostgreSQL 18 and MySQL 8 services in CI, plus local SQLite. Set ENVAI_TEST_PG_URL to an isolated test database to run database integration tests locally.

## API and generated types

Every operation in the reviewed SDK allowlist is a public method, for example `client.sendChatMessage({ chat_id, body: { message } })`. Service aliases provide `workspaces`, `tools`, `chats`, `chatCrons`, `completions`, `projectSkills`, `projectReports`, `workspaceFiles`, `agents`, `teams`, `apiKeys`, `models`, `images`, and `capabilities`.

- Request fields preserve the contract's snake_case names; runtime options use camelCase.
- Path/query parameters are fields of the parameter object. JSON and multipart input go under `body`.
- Resource and non-paginated collection `{ data: ... }` wrappers are unwrapped. Paginated completion results retain `data`, `links`, and `meta`; model catalogs retain their dedicated envelopes.
- `204` responses return `undefined`. Binary downloads and the low-level `streamChatEvents`/`chats.eventsResponse` return a `Response`, allowing streaming via `response.body` without buffering the whole file.
- Set `require_encryption: '1'` on `client.images.get({ record, require_encryption: '1' })` to require encrypted image status. Omit the option for the original behavior. If encryption is disabled or the generation key is missing, the server returns HTTP 404 (`NotFoundError`).
- Image uploads accept `{ body: { file: new Blob([...], { type: 'image/png' }) } }`. Fetch generates the multipart boundary.
- Optional provider webhook signature headers go in `RequestOptions.headers`. The webhook primitive is exposed for complete contract coverage; the SDK never calls it automatically.
- `downloadArtifact` takes current signed `artifact`, `generation`, optional `expires`, and `signature` query fields, in canonical alphabetical order, without a bearer token. It does not accept the historical `path` parameter. Do not log signed URLs.
- In `EnvaiClient`, API-key create/list/revoke methods remain compatibility stubs that reject before HTTP. Use `HumanSessionClient` with an authenticated cookie session, CSRF token and explicit project header.
- Completion `page` is a typed positive safe integer selector, and `client.completions.iterate` traverses numeric pages.

[Complete operation inventory](https://github.com/digitalygo/envai-teams-sdk-typescript/blob/alpha/docs/api-inventory.md) and generated `*Params`/`*Result` types document the full surface. Authentication headers and host overrides cannot be supplied through per-call headers.

## Streaming and turns

```ts
import { isEvent } from '@digitalygo/envai-client';
const abort = new AbortController();
for await (const event of client.sendAndStream(chat.id, { message: 'Explain it' }, {
  signal: abort.signal,
  maxDurationMs: 120_000,
})) {
  if (isEvent(event, 'agent.text.delta') && event.agent?.role === 'orchestrator') {
    process.stdout.write(event.data.delta);
  }
}
```

`sendAndStream` opens the SSE reader and waits for the first `ping` before it sends the message. HTTP 200 alone does not establish live readiness. Readiness has a 30-second default timeout. Message submission is never automatically retried.

`sendAndWait` returns orchestrator-only text, the terminal event, usage, server cost, chat/turn IDs, and the terminal sequence. `agent.text.done` replaces accumulated orchestrator deltas. Subagent and reasoning content is excluded. A failed or cancelled turn returns its typed terminal event so callers must inspect `terminal.type`.

Low-level use is separate:

```ts
const stream = client.events(chat.id, {
  after: savedSeq,
  resume: 'same-runtime', // Required for nonzero cursors; see limitations below.
  maxReconnects: 5,
  maxDurationMs: 120_000,
});
for await (const event of stream) {
  // Validate/process and commit your own durable checkpoint here.
}
```

A stream permits one consumer. Break iteration or call `stream.close()` for deterministic cleanup. The stream's diagnostic `lastSeq` advances when the consumer requests the next item, after delivery of the preceding item; it may lag the last yielded event if you break. Save `event.seq` only after your application successfully processes it. `ping` uses sequence zero and never advances the cursor.

The parser supports fragmented UTF-8, BOM, CR/LF/CRLF, multi-line data, comments, and unknown SSE fields. It validates full ATP envelopes and known payloads against the pinned JSON Schema. Unknown additive event types remain accessible with `known: false`; use `isEvent` for typed narrowing. `agent.artifact.mutation` is a typed event for `created`, `updated` and `deleted`. Inside a `task.event` wrapper, `taskEventEnvelope(event)` keeps the outer `task_id` and `origin_turn_id` and `taskEventInner(event)` decodes the inner event: a known inner type is validated against its pinned definition and reported `typed: true`, an unknown inner type is preserved verbatim with `typed: false`. Unsupported versions, malformed known payloads, wrong-chat events, inconsistent turn IDs, and unsafe sequence integers fail closed. `ProtocolError.raw` is diagnostic data and can contain private content; do not log it indiscriminately.

V3 duplicate sequence numbers are suppressed; finite legacy replay instead rejects duplicate or backwards sequences atomically. An observable live gap triggers one replay recovery attempt from the delivered cursor; a repeated gap raises `ReplayGapError`. Stream retries are bounded (five reconnects by default), jittered, cancellable, and observable. Fatal protocol/authentication errors stop immediately. The default idle timeout is 45 seconds; connection timeout is 15 seconds; `maxDurationMs` is optional. Low-level `chats.cancel` asks the server to cancel a turn; only `turn.cancelled` confirms completion. Local `AbortSignal` cancellation closes this client's work and does **not** implicitly cancel a server turn.

## Per-turn model selection

Unreleased source, verified with offline tests and fake providers only. The contracts are fixed at `digitalygo/envai-teams` commit `3d0ea93c37c311d37311a352781117978d7c27b7`; that is a source pin, not a claim about any deployed server.

Set `model` in the message body to pin the root orchestrator model for that one turn. `sendChatMessage`, `sendAndStream` and `sendAndWait` all take it:

```ts
const models = await client.listModels();
const model = models.data.find((entry) => entry.type === 'llm' && entry.selectable)?.id;
if (!model) throw new Error('No model reported as selectable');

const result = await client.sendAndWait(
  chat.id,
  { message: 'Summarize the project.', model },
  { idempotencyKey: 'summary-1' },
);
const next = await client.sendAndWait(chat.id, { message: 'And the risks?' });
```

- `models.defaults.orchestrator` and `models.defaults.subagent` are required keys with type `string | null`: `null` means no platform default is configured for that role. The SDK preserves both values, including under `strictValidation: true`, without changing the pinned upstream contract snapshots. Strict validation still rejects missing keys or non-string, non-null values.
- Use an exact, case-sensitive `id` copied from an `llm` entry of `GET /models`. The SDK does not trim, fold case, translate aliases or prefetch the catalog. It has no client-side model list and no allowlist.
- `selectable` is guidance and `selectable: false` is retained as received. It is not a permission gate: the SDK sends the model anyway and the server decides.
- The model applies to that turn's root only. It never changes team, agent, chat or default configuration, and it is not carried to later calls. Omitting `model` returns to the normal configured cascade.
- Omit the property for no selection. A raw `null`, a non-string, an empty or a padded value is never turned into omission or a fallback: it is sent as written and the server answers `422 invalid_model`, or with `strictValidation: true` the SDK throws `ProtocolError` before message submission (no message POST is sent; read requests such as opening the live stream can precede validation).
- An explicit `model` needs no native tasks or `strict_model`. If you also set `strict_model: true`, its existing gates (`nativeTasks` and the advertised `strict_model` feature) apply (`strict_model: false` is not gated). Whether `strict_model` is omitted, `false` or `true`, an explicit `model` is pinned exactly with no fallback.
- `attachment_ids` still require `idempotencyKey` (and the `chat_attachments` feature). On a deliberate retry send the same `model`, `strict_model` and native policy with the same key. A changed or omitted `model` answers `409 idempotency_conflict`. The SDK never resends or falls back to another model automatically.
- Model errors keep their HTTP status and `code` on `EnvaiError`: `422` `invalid_model`, `unknown_model`, `model_unavailable` and `model_incompatible`, and `503` `model_catalog_unavailable`. There is no `model_not_selectable` error.
- `agent.started` data `model` and the agent envelope `model` report the selected logical id. On `agent.done`, `requested_model` (the logical request) and `model` (the provider-reported model) are separate fields and can differ. Their existing native-task gating is unchanged.
- Server restart or eviction loses the resident buffer with no paid rerun; completion terminal snapshot metadata is available only when recorded. Reconcile with the original key and policy.
- Only chat messages select a model. Jobs, delegation, deliveries and wiki endpoints have no model selection.

## Protected turns (ATP v3)

Use `anonymize: true` explicitly. The SDK requires the server's
`pii_anonymization` capability before sending and checks that HTTP 202 explicitly
confirms protection. A missing acknowledgment means the outcome is uncertain:
the SDK does not retry or fall back to an ordinary turn. An opt-in turn may carry
attachment IDs only when the server advertises `chat_attachments` plus a protected
attachment resolver for turns (`chat_attachment_protected_text`,
`chat_attachment_ocr_pii` or `chat_attachment_direct_text_pii`); without one the
turn is refused after negotiation and is never sent unprotected, and the
acceptance must confirm protection and echo the same attachment IDs. This source
is tested against synthetic fixtures for Teams #50; use it only with a compatible
fleet, not a mixed-version rollout that can silently ignore protected request fields.

```ts
const result = await client.sendAndWait(chatId, {
  message: 'Summarize the note for [CITY_1].',
  anonymize: true,
  dictionary: { '[CITY_1]': 'Example city' },
});
const recovered = await client.chats.recoverDictionary({ chat_id: chatId, turn_id: result.turnId });
```

A nonempty dictionary without `anonymize: true` is refused locally with `LocalUnsupportedError`,
before capability discovery or message submission. The server would answer
`422 validation_error/invalid_dictionary` for the same nonempty dictionary without anonymization.
The SDK keeps its local aggregate size bound and checks the exact submitted JSON.

The optional dictionary is a seed overlay, not a substitute for server-side
anonymization. The SDK decodes anonymization start/finish, dictionary deltas,
and terminal privacy fields. Recover either the chat dictionary or one turn's
delta; responses are validated and bound to the exact requested chat and turn.
Dictionaries can contain original personal data. Do not log, expose, or persist
dictionary values without applying your application's privacy policy.

A protected foreground tool request passed to the tracked turn helper uses
scoped verification, with no legacy fallback. Low-level consumers resuming
protected turns can call `runner.acceptScoped(event, chatId, turnId)` for the
foreground tool request and send non-request lifecycle events through
`runner.accept(event)`. Ordinary turns and detached tools retain their existing
behavior. If following a protected turn with a low-level stream, set an
appropriate `maxFrameBytes` for larger dictionary frames.

## Signed client tools

Nothing is executed unless the application explicitly installs a local handler and supplies a state store. No filesystem tools, shell handlers, account discovery, or automatic registry synchronization are installed.

```ts
import { ClientToolRegistry, MemoryToolStateStore } from '@digitalygo/envai-client';
const registry = new ClientToolRegistry().register<{ text: string }>({
  name: 'echo',
  parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  timeoutSeconds: 30,
  handler: async ({ text }, { signal, idempotencyKey }) => {
    signal.throwIfAborted();
    return { text }; // Use idempotencyKey with your own side-effecting service.
  },
});
const runner = client.createToolRunner({
  scope: 'deployment/account-id',
  registry,
  store: new MemoryToolStateStore(), // Explicitly NOT durable: examples/tests only.
});
try {
  const result = await client.sendAndWait(chat.id, { message: 'Use echo' }, { toolRunner: runner });
  await runner.drain();
} finally { runner.close(); }
```

Register account tools deliberately with `client.tools.create({ body: definition })` using `registry.definitions()`. The selected agent must also contain `external_tools_enabled: [{ name: 'echo' }]`. Registration alone does not enable a tool for an agent.

Before invoking a handler, the runner owns a deep event snapshot, validates the event, verifies Ed25519 over `call_id + "\n" + tool_name + "\n" + RFC8785(args)`, validates local arguments, and atomically claims the call in the state store. RFC 8785 includes nested UTF-16 key ordering, ECMAScript number formatting, and rejection of non-finite values, cycles, non-JSON objects, and lone surrogates. JWKS is fetched from the origin-level `/.well-known/jwks.json`, without bearer authentication. Override `jwksUrl` or supply a `JwksSource` if needed. The public-key cache defaults to five minutes and refreshes once for an unknown key or failed verification.

Handlers receive an `AbortSignal` and a stable idempotency key. Concurrency defaults to four actual running handlers and pending admission to 64 calls. The local deadline is 90% of the declared tool timeout, including signature and queue delays, because the server's deadline started earlier. A non-cooperative timed-out handler retains its slot until it settles, so actual concurrency never silently exceeds the bound. JavaScript cannot forcibly undo or terminate an external side effect. Supply a signal to `drain` to bound waiting on non-cooperative handlers.

Local tool schemas default to JSON Schema 2020-12. Explicit `$schema` declarations support drafts 6, 7, 2019-09 and 2020-12 using their standard meta-schema URIs; unsupported dialects fail registration. Each dialect uses the appropriate Ajv compiler, including draft-7 `dependencies`/tuple `items` and modern `dependentRequired`/`prefixItems`. Nested `const` and `enum` objects remain literal JSON values. Registration does no network I/O.

Unknown tools, invalid arguments, handler errors, empty output, and oversized output generate controlled errors. Structured output is JSON-serialized once; the 128 KiB bound is measured in UTF-8 bytes. Empty string output is rejected by the current API despite the schema omitting `minLength`, so the runner converts it to `empty_output`.

### Durable state and reconciliation

`ToolStateStore` is intentionally mandatory. For production side effects, implement atomic, durable `claim`, `get`, and conditional `transition` operations across all application processes. Use a stable, non-secret deployment/account `scope`. The [supported PostgresToolStateStore adapter](https://github.com/digitalygo/envai-teams-sdk-typescript/blob/alpha/examples/postgres-tool-store.ts) accepts a caller-owned database connection; table creation and credentials are never automatic.

The state machine is `claimed → completed → submitted → resolved`, with `ambiguous` and `abandoned` branches. A matching server result creates a durable resolved tombstone even if its request was never seen. Terminal events create durable per-turn admission barriers, including when signature verification or storage operations are still in flight. Claims precede handler effects; all existing calls are skipped on replay. Store failures fail closed. `get` must return `undefined` only for an absent key; malformed JSON, JSON `null`, invalid shapes/states, mismatched call/turn identities, and invalid saved output must raise an error without overwriting the stored record. The runner validates every record it reads and reports `invalid_tool_state` for corrupt values. Adapters must use `assertToolRecord` and atomically preserve valid identity during mutations. The PostgreSQL example validates the complete row, rejects duplicate-row reads from an incorrectly restored table, and uses a compare-and-swap update, so a concurrent change cannot be overwritten. A failed transition to `completed`, including a missing claim after the handler returns, prevents output submission. Protect database permissions and backups; validation cannot make an attacker-controlled store trustworthy.

Never expire, steal, delete, or re-execute a claim automatically. A crash between an external side effect and saving its result is inherently ambiguous. Reconcile using your own transactional/idempotent downstream operation. Persisted output may contain sensitive information: protect the store appropriately. The SDK never persists API keys, arguments, or signature material in the state store.

There is no automatic tool-output resubmission. A dropped response, `409 tool_already_resolved`, `409 tool_timed_out`, or `404` after turn cleanup is not proof of successful delivery. The record remains ambiguous until the corresponding `agent.tool.result` is observed or your application reconciles it. `drain()` exposes job failures through an `AggregateError`. Integrated turn and background helpers also observe chat-scoped runner failures and stop waiting promptly on ambiguous tool-output or storage failures; they do not close a caller-owned shared runner. Feed server result and terminal events to the same runner, even if you do not want to execute requests from that stream. A signature authenticates the call ID, tool name, and canonical arguments. It does not sign the chat, turn, account, timestamp, or freshness. Only feed trusted authenticated stream events to the runner; never treat arbitrary historical requests as fresh work.

## Transport, errors, and observation

Provide `fetch` for a custom transport or mock. The normal request timeout defaults to 30 seconds. JSON bodies are decoded within this timeout; raw binary/SSE bodies remain caller-managed streams, so use a signal while reading. A custom Fetch must honor signals and `redirect: 'manual'`.

Only GETs retry automatically: transient transport failures and 429/502/503/504, with exponential jitter and bounded `Retry-After` handling. Defaults are two retries, 250 ms base delay, 30 s maximum delay. POST/PUT/PATCH/DELETE are never retried. Redirects are refused rather than forwarding bearer credentials or signed query values to another endpoint.

On non-private negotiated routes, non-2xx responses check explicit contract codes before falling
back to status: `CompatibilityError` is raised when `error.code` is `unsupported_contract_version`,
on HTTP 426 when `error.code` or `error.type` is `contract_upgrade_required` or neither is a nonempty
string, or on HTTP 404 for negotiated ATP routes outside background-feature and dictionary-recovery
operations when neither `error.code` nor `error.type` is a nonempty string. The SDK rejects redirects
with `ProtocolError` before examining their bodies. Other HTTP error responses surface as
`EnvaiError`, including envelopes that name another condition (such as
`426 chat_attachments_unavailable` or `404 task_unknown`) and 404s on non-ATP, background-feature,
or dictionary-recovery routes without `unsupported_contract_version`. On 2xx responses, a negotiated
route raises `CompatibilityError` when `X-Envai-Contract-Version` is missing or mismatched, and an
ATP route with `nativeTasks: true` raises `CompatibilityError` when `X-Envai-Extensions` is missing
or not `native-tasks-v1`.

`EnvaiError` includes `httpStatus`, `type`, `code`, `details`, and `requestId`. Subclasses include authentication, payment-required (HTTP 402), access-denied, not-found, conflict, validation, rate-limit, provider, file, and server errors. Branch on `code`, never human message text. Transport errors do not retain request URLs, bodies, or credentials.

For a failed protected message or dictionary recovery, the SDK discards the response body without
reading JSON and classifies the error from the HTTP status alone. On negotiated routes, HTTP 426
raises `CompatibilityError`, as does HTTP 404 on protected message ATP routes. A dictionary
recovery HTTP 404 is an API error. Other private API errors carry the HTTP status and a locally
derived type, without retaining server error text, codes, details, or request IDs.

`onObservation` receives request durations/status, retry/reconnect events, stream lifecycle, ATP IDs/type/sequence, and tool lifecycle. It excludes credentials, arguments, output, text, and URLs. Observer exceptions cannot change runtime behavior. Standard trace headers can be supplied in per-call headers.

## Current alpha limitations

The default client negotiates contract 3 before mutations and validates acknowledgment before decoding. Legacy mode is historical read-only. Unknown costs remain null. See [migration](docs/MIGRATION_V3.md) and [Wiki](docs/WIKI.md).

The bundled contracts describe API 3.0.0 and negotiated ATP v3. Exact source hashes are in `contracts/manifest.json`; using this SDK does not require access to another repository.

- Replay is best-effort, with no durable epoch or cursor-expired response, and sequences can reset after eviction/restart. A reused cursor can silently receive an incomplete tail or only pings. Gap checks cannot detect every reset. Resume is best-effort **within the same resident runtime**; require an application reconciliation policy after known eviction/restart.
- Replay and live subscription are not atomic. Waiting for the first post-subscription ping reduces the new-turn attach race; it cannot restore already lost events or guarantee every interleaving. Subscriber overflow can silently drop events; observable upward gaps trigger recovery.
- Capabilities is positive feature discovery, not a parser allowlist. All pinned, generator-checked ATP event types remain valid even when discovery lists fewer events.
- A successful `steer` acknowledgement does not guarantee changed execution.
- Approval resolution currently responds with HTTP 409 and is unavailable as a completed workflow. The primitive preserves that error.
- Context restore is best-effort. A restore acknowledgement does not guarantee complete or durable history. Reported chat usage can reset and is not a durable billing record.
- Fork requires a separately created empty destination chat in the same owner/workspace, with both chats idle. Restore returns `turn_id: null` and does not start a turn.
- Completion pagination exposes a typed positive `page` selector and a bounded iterator; empty tool output lacks a schema minimum although the gateway rejects it.

## Development and provenance

`npm run generate` deterministically regenerates 252 HTTP models, request/response types, operation primitives, and the pinned event payload types from both pinned contracts. SSE, cryptography, tools, and helpers remain handwritten. `npm run check:generated` fails on drift without rewriting files. The original v2 snapshots retain provenance in `testdata/contracts/provenance.json`; current shared v3/wiki sources are identified in `contracts/manifest.json`. `sources` preserves their original commit/path, byte count, SHA-256 and Git blob SHA. `sdk_fixtures` identifies SDK-authored conformance cases, `derived_artifacts` identifies generated OpenAPI JSON, and `shared_fixtures` identifies upstream fixture copies. Public guides are SDK documentation, not copied contract sources. Tests verify every retained source and fixture hash.

Tests make no live Envai requests and need no credentials. CI typechecks the runtime and examples, verifies generation, tests the reviewed SDK surface plus schema/SSE/signature/state-machine conformance, enforces at least 95% line/function and 90% branch coverage, and smoke-tests the packed archive on Node 22 and 24. Signature fixtures use public RFC 8032 test-key material only, never account credentials or production signing keys.

MIT, copyright 2026 DigItalyGo. Existing license text is preserved.

## Wiki V1 and contract 3

The client defaults to negotiated contract 3, with versioned ATP paths and nullable provider costs. Read [the migration guide](docs/MIGRATION_V3.md) before upgrading a v2 consumer. [Wiki integration](docs/WIKI.md) covers filesystem-backed upload/conversion, explicit inbox/outbox/sync, exhaustive catalog reads, exact-byte Ed25519 webhooks and PostgreSQL atomic receipt/application outbox. Requires Node.js 22+; no browser runtime is claimed.

See [chat attachments](docs/CHAT_ATTACHMENTS.md) for upload, conversion, retry and streaming with files. This surface is unreleased until the matching backend is deployed.

## Background workflows

See [detached tasks and delegated jobs](docs/BACKGROUND.md) for native deliveries, team delegation, task lookup/cancellation, phase classification, signed task tools, and final job waiting. [The phase example](examples/background.ts) shows runner and cancellation ownership. Foreground turn helpers keep their existing terminal behavior.

Portable JSON/Markdown definitions, reviewed plans, explicit synchronization, durable identity stores, and the `envai-definitions` CLI are documented in [Definitions](docs/DEFINITIONS.md). Definition state supports file, PostgreSQL, SQLite and MySQL with caller-owned connections and explicit migrations. No synchronization runs at import or startup.

Set `strictValidation: true` on `EnvaiClient` to validate every canonical HTTP operation's body/path/query before sending and every successful JSON response envelope before unwrapping. This includes ordinary CRUD, required fields, enum/type/length constraints, schema composition and the canonical additional-field policy. The default remains `false` for compatibility with historical callers; native/wiki/attachment/completion validators still run by default. Binary multipart slots validate actual `Blob` values; SSE/binary responses retain their dedicated handling. Errors are `ProtocolError`, and malformed strict requests make no HTTP calls.

### Independent jobs and finite choices

The native surface is pinned to Envai commit `3d0ea93c37c311d37311a352781117978d7c27b7`, the same backend commit as the six bundled shared contracts. Native extensions remain opt-in and default to disabled. Capability discovery is read-only; admission requires `independent_jobs`, choice classification requires `finite_choice_classification`, and delivery without an origin requires `originless_deliveries`. Explicit `strict_model: true` also requires `strict_model`.

`waitForIndependentJob(chatId, taskId, options)` negotiates `independent_jobs` alone and never requires
`detached_background`. It requires the snapshot to confirm the requested task id, a present `target_chat_id`
equal to the execution chat and a present, explicitly empty `origin_turn_id`; an omitted field is not an
empty one. It returns only the production terminal statuses `completed`, `failed` and `cancelled`, surfaces
`404 task_unknown` as the API error and never sends a remote cancellation on a deadline or a caller abort.
The deadline owns the wait: a terminal snapshot that only arrives after it is still a timeout, never a
terminal outcome.

Independent jobs start without a parent turn. Their receipt identifies the initial coordinator; final task `output` and `result_turn_id` identify the completed job. Task snapshots keep the required `origin_turn_id` key with the empty string for independent jobs. Missing origin is invalid. Keep the execution chat’s native SSE subscription and client-tool runner alive while waiting; polling helpers do not execute tools.

Finite-choice requests provide a full non-null JSON context, question, stable request ID and 2–32 exact labels with descriptions. The SDK rejects duplicate or invalid labels and verifies the returned label, request ID, model and invocation ID. An invented label is a protocol error. Classification admission is durable and a duplicate returns 409; uncertain outcomes are never automatically resubmitted. Job and delivery deduplication is only resident: after restart, 404 means unknown, not permission to repeat paid work.

```ts
const client = new EnvaiClient({ baseUrl, apiKey, nativeTasks: true });
const receipt = await client.chats.startJob({ chat_id: chatId, body: {
  workspace_id: workspaceId, request_id: requestId, prompt: "Review the supplied changes", strict_model: true
}});
const result = await client.waitForIndependentJob(chatId, receipt.task_id);
const selected = await client.chats.classifyChoice({ chat_id: chatId, body: {
  request_id: classificationId, context: { output: result.output }, question: "Can this phase continue?",
  choices: [{ label: "CONTINUE", description: "No clarification required" }, { label: "ASK", description: "Owner input required" }]
}});
```

## Project tenancy cutover

The pinned 150-operation server snapshot is fully represented through explicit credential modes. The original 93-operation `EnvaiClient` surface remains compatible: its three human-only API-key methods still throw `CompatibilityError` before HTTP, including without a configured bearer key. Neither an invalid project key nor an invalid human session falls back to another credential. `operations` remains the project-client registry; `extendedOperations` describes the other mode-specific methods and `allOperations` is the union of exactly 150 distinct IDs.

### Human, public and internal clients

`HumanSessionClient` exposes 100 typed operations (98 wire-callable; paid `createImageGeneration` and `uploadImage` deliberately refuse locally because the actual server requires a project API key). Supply a separate caller-managed `SessionCookies` adapter for each exact configured origin; its required `origin` must match the client's normalized origin. `cookie(context)`, `acceptSetCookies(values, context)` and `csrfToken(context)` receive the immutable origin and path of the actual request. Your jar must enforce cookie domain, path, expiry, secure attributes and deletion, process every `Set-Cookie` rotation, and clear invalidated authentication and token state. Start with `getAuthCsrf()`, store its returned `csrf_token`, then call `login()` explicitly. After login, logout, password reset or either registration operation (including uncertain HTTP outcomes), and after any HTTP 401 or 419 from the human client, discard the old CSRF token and call `getAuthCsrf()` again before any further mutation. Registration still does not authenticate the new user; login is separate. the client refuses mutations until this refresh succeeds and the adapter supplies that exact token. Do not mix identity changes or CSRF refresh with in-flight human calls. The SDK does not log in automatically, persist cookies, manage a cookie jar, or invent an authenticated identity. Mutating human requests require the current session cookie and `X-CSRF-TOKEN`; project collections require the explicit `X-Envai-Project-Id` parameter. The server still enforces the person's permissions.

`PublicCallbackClient` exposes nine public operations, including diagnostic and provider endpoints. The signed Stripe and provider JSON callbacks take the exact `Uint8Array` of the original request body and their separately supplied signature headers; the ElevenLabs callback takes the exact raw `Blob` and `ElevenLabs-Signature`. These are explicit calls only; the SDK does not synthesize provider signatures or invoke callbacks automatically. Never reserialize signed payloads.

`InternalServiceClient` exposes the two internal bearer operations and requires the separate deployment service token plus the canonical work provenance in the body. `BillingServiceClient` exposes the four private billing operations and requires an explicit signer that returns `audience`, `timestamp`, `nonce`, and `signature`. The signer receives the exact uppercase method, escaped path and lowercase SHA-256 digest of the bytes that will be sent; calculate the server-defined HMAC over `audience`, `timestamp`, `nonce`, `method`, `path`, and `bodySha256` separated by newlines. Use the actual deployment credentials, never a project API key or session cookie. The private routes are not public edge routes: billing uses root `/internal/v1/...`, not `/api/v1`. Both internal clients default to direct Node HTTP(S) transport without proxy or redirect; supplying a custom `fetch` makes that transport the caller's trust responsibility. All extended clients pin one configured origin (HTTPS, loopback HTTP for tests; `allowPrivateHttp: true` additionally permits the exact `http://control-plane` service origin only in private modes). They validate canonical request and success schemas unconditionally, refuse arbitrary auth/header overrides, never retry mutations, and sanitize errors to avoid exposing credential or signed body contents.

Use a **project API key**. `Workspace`, `Chat`, `Agent`, and `Team` now expose `project_id` and nullable `created_by_user_id`, not a user owner. `Completion` includes immutable `project_id` and `api_key_id`, while `user_id` is nullable audit provenance. Pre-tenancy v3 payloads are intentionally rejected by current strict validation; frozen v2 historical reads retain their older schema.

Tools are now shared within the key's **project**, not across the creator's projects. Prefer `createProjectTool`, `listProjectTools`, `getProjectTool`, `updateProjectTool`, and `deleteProjectTool`. Deprecated `*UserTool*` method/type aliases remain source-compatible and call the same `/tools` routes, with the new project scope. `client.tools` and definition synchronization use the project-scoped endpoints. No session authentication or CSRF bypass is added.

## Project resources

Unreleased source additions add 14 project-key operations: cron (4: list, get, update, delete), project skills (5: list, create, get, update, delete), project usage and logs (2), and chat rename, chat deletion and workspace deletion (3). They use `client.chatCrons`, `client.projectSkills`, `client.projectReports` and the existing `client.chats` and `client.workspaces` groups, and require contract 3 with a project API key.

```ts
const usage = await client.projectUsage(projectId, { from: "2026-10-01", to: "2026-10-10" });
for await (const entry of client.iterateProjectLogs(projectId, { types: ["turn.completed"] }, { startPage: 1, maxPages: 20, signal })) {
  console.log(entry.type);
}
const analytics = await client.projectAnalytics(projectId, { from: "2026-10-01", to: "2026-10-10" });
```

Key behavior: repeated filters are sent as `types[]`, `workspace_ids[]` and `api_key_ids[]`; pagination is local and ignores response links; usage amounts are exact decimal strings and unknown values stay `null`; workspace and chat deletion return `200` with pending cleanup intents, not a physical purge; cron and skill deletion return `204`. Mutations are never retried, and 409, 402 (`PaymentRequiredError`) and 503 (`ServerError`, including provider configuration errors) reach the caller as typed errors. These statements concern the project-key client; human administration and company financial operations use the separate `HumanSessionClient`. See the [API reference](docs/api-reference.md#project-resources) for signatures and validation.

### Client-owned exact-model turns

`client.chats.sendMessageWithModel({chat_id, body, idempotencyKey})` is the ATP v3 helper for `ChatMessageWithModelRequest`. Use a standalone opted-in agent with `client_turn_context_v1: true` and an empty system prompt; pass the exact `ClientTurnContext` and its `ClientTurnTool` declarations. The SDK freezes the submitted context, checks the advertised feature, requires an idempotency key and verifies `client_turn_context_digest` against RFC 8785 SHA-256 before returning the acknowledgement. The existing message helper is unchanged for ordinary/native/attachment/protected flows. This narrow public contract overlay is pinned to Envai Teams commit `4f3257af2b90e408c03dd8a2ed10cc58ea946975`.
