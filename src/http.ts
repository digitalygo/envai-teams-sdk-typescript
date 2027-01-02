import { createHash } from 'node:crypto';
import { canonicalize } from './security.js';
import { validateChoiceRequest, validateNativeCorrelation } from './native-contract.js';
import type { ChoiceClassificationRequest } from './generated.js';
import { CompatibilityError, hasCapabilityFeature, validateBackgroundRequest, validateResponse, validateHttpRequest, validateHttpResponse, type ContractVersion } from './contract.js';
import { apiError, EnvaiError, privateError, ProtocolError, TransportError } from './errors.js';
import { assertDictionaryScope, assertPrivacyAcceptance, prepareMessagePrivacy } from './privacy.js';
import { isProjectResourceOperation, prepareProjectLogResponse, validateProjectResourceRequest } from './project-resources.js';
import { assertWaiterLive, waiterTaskReadToken, type WaiterTaskReadCapability } from './waiter-read.js';
export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
export interface RequestOptions { signal?: AbortSignal; headers?: HeadersInit; }
const repeatedQueryParameters = new Set(['types[]', 'workspace_ids[]', 'api_key_ids[]']);
/**
 * The attachment ids of the exact serialized body, as an immutable snapshot. The value comes from
 * the parsed wire bytes and never from the caller's own array, so a caller that mutates its array
 * while a request is in flight cannot change what was sent, what was admitted or what an
 * acceptance has to echo.
 */
function submittedAttachmentIds(wire: string | undefined): readonly string[] {
  const submitted = wire === undefined ? undefined : (JSON.parse(wire) as { attachment_ids?: unknown } | null)?.attachment_ids;
  return (Array.isArray(submitted) ? Object.freeze([...submitted]) : submitted ?? Object.freeze([])) as readonly string[];
}
/** The exact protected mode echo of the uploaded resource, with the envelope the operation declares. */
function confirmedProtectedUpload(operation: Operation, data: unknown): boolean {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return false;
  const resource = operation.unwrap ? (data as { data?: unknown }).data : data;
  return resource !== null && typeof resource === 'object' && !Array.isArray(resource) && (resource as { mode?: unknown }).mode === 'protected_text';
}
export type SourceProcessing = 'convert' | 'original';
export function sourceProcessing(value: unknown): SourceProcessing {
  if (value === undefined || value === 'convert') return 'convert';
  if (value === 'original') return 'original';
  throw new TypeError('Source processing must be convert or original');
}
export interface Observation {
  kind: 'request.start' | 'request.end' | 'request.retry' | 'stream.open' | 'stream.close' | 'stream.reconnect' | 'event' | 'tool.start' | 'tool.end';
  operation?: string; method?: string; status?: number; requestId?: string; durationMs?: number; attempt?: number;
  eventType?: string; eventId?: string; seq?: number; chatId?: string; turnId?: string | null; callId?: string;
}
export interface ClientOptions {
  apiKey?: string; baseUrl: string;
  /** Validate all canonical HTTP requests and successful JSON envelopes. Defaults to false for legacy compatibility. */
  strictValidation?: boolean;
  /** Contract 2 permits only historical reads. Contract 3 is the default. */
  contractVersion?: ContractVersion;
  /** Opt in to native detached-task events and model diagnostics. Requires contract 3. */
  nativeTasks?: boolean; jwksUrl?: string; fetch?: Fetch;
  requestTimeoutMs?: number; streamConnectTimeoutMs?: number;
  retry?: { maxRetries?: number; baseDelayMs?: number; maxDelayMs?: number };
  onObservation?: (event: Observation) => void;
}
export interface Operation {
  readonly id: string; readonly method: string; readonly path: string; readonly public: boolean; readonly origin: boolean;
  readonly parameters: readonly { readonly name: string; readonly in: string; readonly required: boolean }[];
  readonly bodyMime?: string; readonly bodyRequired: boolean; readonly mode: string; readonly unwrap: boolean;
}
export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const done = () => { signal?.removeEventListener('abort', abort); resolve(); };
    const timer = setTimeout(done, ms);
    const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(signal?.reason); };
    signal?.addEventListener('abort', abort, { once: true });
  });
}
export function positive(value: number, name: string, allowZero = false): number {
  if (!Number.isFinite(value) || value < (allowZero ? 0 : 1)) throw new RangeError(`Invalid ${name}`);
  return value;
}
export function retryAfterMs(header: string | null, now = Date.now()): number | undefined {
  if (!header) return;
  const seconds = Number(header);
  const result = /^\d+(\.\d+)?$/.test(header) ? seconds * 1000 : Date.parse(header) - now;
  return Number.isFinite(result) ? Math.max(0, result) : undefined;
}
type ProtectedContextErrorCode = 'protected_context_unavailable' | 'invalid_protected_context' | 'protected_context_conflict';
async function readProtectedContextErrorCode(response: Response, recovery: boolean, send: boolean): Promise<ProtectedContextErrorCode | null> {
  const expected: ProtectedContextErrorCode | null = recovery && [409,503].includes(response.status) ? 'protected_context_unavailable'
    : send && response.status === 422 ? 'invalid_protected_context'
    : send && response.status === 409 ? 'protected_context_conflict' : null;
  if (!expected || !response.body) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body.getReader();
  try {
    const bytes = new Uint8Array(8192);
    let used = 0;
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      if (used + value.length > bytes.length) { await reader.cancel(); return null; }
      bytes.set(value, used); used += value.length;
    }
    const value: unknown = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes.subarray(0, used)));
    const code = (value as {error?:{code?:unknown}} | null)?.error?.code;
    return code === expected ? expected : null;
  } catch {
    return null;
  } finally { reader.releaseLock(); }
}

export class HttpTransport {
  readonly nativeTasks: boolean; readonly strictValidation: boolean;
  readonly baseUrl: string; readonly jwksUrl: string; readonly #contractVersion: ContractVersion;
  readonly #key?: string; readonly #fetch: Fetch; readonly #observe?: ClientOptions['onObservation'];
  readonly #timeout: number; readonly #connectTimeout: number; readonly #retries: number; readonly #baseDelay: number; readonly #maxDelay: number;
  constructor(options: ClientOptions) {
    this.#contractVersion = options.contractVersion ?? 3;
    this.nativeTasks = options.nativeTasks ?? false;
    if(options.strictValidation !== undefined && typeof options.strictValidation !== 'boolean') throw new TypeError('strictValidation must be boolean');
    this.strictValidation = options.strictValidation ?? false;
    if (this.nativeTasks && this.contractVersion !== 3) throw new CompatibilityError('Native tasks require contract 3');
    if (this.contractVersion !== 2 && this.contractVersion !== 3) throw new TypeError('Unsupported contractVersion');
    const base = new URL(options.baseUrl);
    if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) throw new TypeError('baseUrl must be an HTTP(S) URL without credentials, query, or fragment');
    if (base.pathname === '/') base.pathname = '/api/v1';
    this.baseUrl = base.href.replace(/\/+$/, '');
    this.jwksUrl = options.jwksUrl ?? new URL('/.well-known/jwks.json', base.origin).href;
    const jwks = new URL(this.jwksUrl);
    if (!['http:', 'https:'].includes(jwks.protocol) || jwks.username || jwks.password) throw new TypeError('Invalid jwksUrl');
    this.#key = options.apiKey; this.#fetch = options.fetch ?? globalThis.fetch; this.#observe = options.onObservation;
    this.#timeout = positive(options.requestTimeoutMs ?? 30_000, 'requestTimeoutMs');
    this.#connectTimeout = positive(options.streamConnectTimeoutMs ?? 15_000, 'streamConnectTimeoutMs');
    this.#retries = positive(options.retry?.maxRetries ?? 2, 'maxRetries', true);
    if (!Number.isInteger(this.#retries)) throw new RangeError('maxRetries must be an integer');
    this.#baseDelay = positive(options.retry?.baseDelayMs ?? 250, 'baseDelayMs', true);
    this.#maxDelay = positive(options.retry?.maxDelayMs ?? 30_000, 'maxDelayMs', true);
  }
  get contractVersion(): ContractVersion { return this.#contractVersion; }
  async negotiate(options: RequestOptions = {}): Promise<{ features?: string[] }> {
    if (this.contractVersion !== 3) throw new CompatibilityError('Contract 2 cannot start tracked work');
    return this.request<{ features?: string[] }>({ id: 'negotiateContract', method: 'GET', path: '/atp/v3/capabilities', public: false, origin: false, parameters: [], bodyRequired: false, mode: 'json', unwrap: false }, {}, options);
  }
  observe(event: Observation): void { try { this.#observe?.(Object.freeze({ ...event })); } catch { /* Telemetry cannot change protocol behavior. */ } }
  /**
   * Public request. The waiter-only raw read is a separate token-guarded path, so a public options
   * object that names the waiter capability is refused before any wire instead of being honored.
   */
  async request<T>(operation: Operation, params: object, options: RequestOptions = {}): Promise<T> {
    if (options && 'taskReadCapability' in options) throw new TypeError('Reserved request option taskReadCapability');
    return this.#send<T>(operation, params, options);
  }
  /**
   * Raw detached-task read for a job waiter that already negotiated exactly one capability for
   * this read. The internal token, the detached-task GET and a known waiter capability are all
   * required and anything else is refused before any wire. The transport neither negotiates again
   * nor applies the generic detached-task gate, and returns the unvalidated snapshot so the waiter
   * can report the precise identity or status violation before the contract schema is applied.
   */
  async readWaiterTask(operation: Operation, params: object, capability: WaiterTaskReadCapability, options: RequestOptions, token: symbol): Promise<unknown> {
    if (token !== waiterTaskReadToken || operation.id !== 'getDetachedTask' || operation.method !== 'GET'
      || (capability !== 'independent_jobs' && capability !== 'delegated_job_lifecycle')) {
      throw new TypeError('Waiter task read requires the internal waiter token, the detached task GET and a known waiter capability');
    }
    return this.#send<unknown>(operation, params, options, capability);
  }
  async #send<T>(operation: Operation, params: object, options: RequestOptions & { [assertWaiterLive]?: () => void }, waiterCapability?: WaiterTaskReadCapability): Promise<T> {
    if (['createApiKey', 'listApiKeys', 'deleteApiKey'].includes(operation.id)) throw new CompatibilityError('API key management is unsupported by the project-key SDK; use an authenticated human console session with CSRF protection');
    const values = params as Record<string, unknown>;
    const taskReadCapability = operation.id === 'getDetachedTask' ? waiterCapability : undefined;
    const projectResource = isProjectResourceOperation(operation.id);
    const protectedRecovery = operation.id === 'recoverProtectedContext';
    const recovery = operation.id === 'recoverChatDictionary' || protectedRecovery;
    const message = operation.id === 'sendChatMessage';
    const clientTurn = operation.id === 'sendChatMessageWithModel';
    if (recovery && this.contractVersion !== 3) throw new CompatibilityError('Dictionary recovery requires contract 3');
    const wireMessage = message ? JSON.stringify(values.body) : undefined;
    const clientTurnWire = clientTurn ? JSON.stringify(values.body) : undefined;
    const clientTurnBody = clientTurnWire === undefined ? undefined : JSON.parse(clientTurnWire) as Record<string, unknown>;
    const clientTurnDigest = clientTurnBody ? createHash('sha256').update(canonicalize(clientTurnBody.client_turn_context)).digest('hex') : undefined;
    const protectedMessage = message && prepareMessagePrivacy(wireMessage, values.body, values);
    const submittedMessage = message && wireMessage !== undefined ? JSON.parse(wireMessage) as Record<string,unknown> : undefined;
    const hasProtectedContext = submittedMessage !== undefined && (Object.hasOwn(submittedMessage, 'protected_context') || Object.hasOwn(submittedMessage, 'resume_after_seq'));
    if (hasProtectedContext && !protectedMessage) throw new ProtocolError('Protected context requires anonymize=true');
    if (submittedMessage?.protected_context && typeof submittedMessage.resume_after_seq === 'number' && submittedMessage.resume_after_seq < (submittedMessage.protected_context as {source_seq:number}).source_seq) throw new ProtocolError('Resume cursor precedes protected context');
    const policyBody = message ? submittedMessage : values.body;
    const toolPIIRequested = policyBody !== null && typeof policyBody === 'object' && ['pii','pii_fields','tool_pii_fields'].some(k=>Object.hasOwn(policyBody,k));
    // Every attachment decision below reads this snapshot of the exact serialized body: the
    // idempotency requirement, the capability gates and the acceptance correlation.
    const attachmentIds = message ? submittedAttachmentIds(wireMessage) : Object.freeze([] as string[]);
    const privateOperation = protectedMessage || recovery;
    if (projectResource && this.contractVersion === 2) throw new CompatibilityError('Contract 2 is historical read-only; project resources require contract 3');
    if (projectResource) validateProjectResourceRequest(operation.id, values, operation.parameters);
    const recoveryScope = recovery ? { chat_id: values.chat_id, turn_id: values.turn_id } : undefined;
    let protectedUpload = false;
    /**
     * The exact parts of the attachment upload, captured from the caller's body. Each field is
     * read exactly once, here, before strict validation, before the multipart body exists and
     * before any await. Strict validation, the capability gate and the multipart body below all
     * decide on this plain snapshot, and the caller's object is never enumerated or read again. A
     * field the transport cannot see by enumeration (an inherited or non-enumerable getter) and a
     * field that answers differently on a second read therefore cannot pass validation or the
     * capability gate with one value and put another on the wire.
     */
    let attachmentUpload: { readonly file: Blob; readonly mode?: string } | undefined;
    if (operation.id === 'uploadChatAttachment') {
      const upload = values.body as { file?: unknown; mode?: unknown } | undefined;
      const file = upload?.file;
      const mode = upload?.mode;
      if (!(file instanceof Blob) || file.size > 1_000_000_000) throw new TypeError('Source file must be a Blob of at most 1,000,000,000 bytes');
      // The pinned ChatAttachmentUploadRequest admits exactly one file part and one optional mode
      // part. Omitting the mode is the native default; anything outside the contract enum, and any
      // other own part, is refused here and never reaches the wire.
      if (mode !== undefined && (typeof mode !== 'string' || !['native', 'protected_text'].includes(mode))) throw new TypeError('Attachment mode must be native or protected_text');
      if (Object.keys(upload as object).some(key => key !== 'file' && key !== 'mode')) throw new TypeError('Attachment upload admits only the file and mode parts');
      attachmentUpload = mode === undefined ? { file } : { file, mode };
      // The capability gate and the echo check decide on exactly the captured mode that is sent.
      protectedUpload = mode === 'protected_text';
    }
    /**
     * The body every later decision and the wire read: the captured plain attachment parts, or the
     * caller's body for every other operation. Strict validation receives these same parts through
     * a params view whose body is the captured snapshot, so no later step re-reads the caller's
     * body accessors.
     */
    const requestBody: unknown = clientTurnBody ?? attachmentUpload ?? values.body;
    const validationParams: Record<string, unknown> = attachmentUpload || clientTurnBody
      ? Object.defineProperty(Object.create(values), 'body', { value: requestBody, enumerable: true, writable: true, configurable: true })
      : values;
    if (recoveryScope) validateHttpRequest(operation.id, recoveryScope, this.contractVersion);
    if (!protectedMessage && (this.strictValidation || projectResource || clientTurn)) validateHttpRequest(operation.id, validationParams, this.contractVersion);
    validateBackgroundRequest(operation.id, requestBody);
    if (operation.id === "classifyChoice") validateChoiceRequest(requestBody as ChoiceClassificationRequest);
    const sourceMode = operation.id === 'uploadWikiSource' ? sourceProcessing((requestBody as { processing?: unknown } | undefined)?.processing) : undefined;
    let path = operation.path;
    if (operation.id.endsWith('Legacy') && this.contractVersion !== 2) throw new CompatibilityError('Legacy operations require contractVersion: 2');
    const atp = path.startsWith('/chats/') || path.startsWith('/atp/v3/') || path === '/capabilities';
    const wiki = !operation.public && /\/(wiki|files\/sources)(\/|$)/.test(path);
    const attachment = /\/chats\/[^/]+\/attachments(\/|$)/.test(path);
    const backgroundFeature = taskReadCapability ? undefined : ({ deliverWorkflowResult: 'native_deliveries', delegateToTeam: 'cross_team_delegation', getDetachedTask: 'detached_background', cancelDetachedTask: 'detached_background', classifyPhase: 'phase_classification', classifyChoice: 'finite_choice_classification', startIndependentJob: 'independent_jobs' } as Record<string, string>)[operation.id];
    if (!this.nativeTasks && (backgroundFeature || (requestBody as { strict_model?: unknown } | undefined)?.strict_model === true)) throw new CompatibilityError('Create the client with nativeTasks: true to opt in to native-tasks-v1');
    const negotiated = atp || wiki || attachment || /\/completions(\/|$)/.test(path);
    if (this.contractVersion === 2 && (wiki || attachment || operation.method !== 'GET')) throw new CompatibilityError('Contract 2 is historical read-only; wiki requires contract 3');
    if (atp) path = this.contractVersion === 3 ? '/atp/v3' + path.replace(/^\/atp\/v3/, '') : path.replace(/^\/atp\/v3/, '');
    const query = new URLSearchParams();
    const headers = new Headers(options.headers);
    // Neither a hook nor per-call headers may overwrite credentials or smuggle an alternative host.
    if (headers.has('authorization') || headers.has('host') || headers.has('x-envai-contract-version') || headers.has('x-envai-extensions')) throw new TypeError('Reserved request header');
    for (const p of operation.id === 'downloadArtifact' ? [...operation.parameters].sort((a, b) => a.name.localeCompare(b.name)) : operation.parameters) {
      const v = p.in === 'header' ? (p.name === 'Idempotency-Key' ? values.idempotencyKey ?? headers.get(p.name) : p.name === 'X-Envai-Contract-Version' ? this.contractVersion : p.name === 'X-Envai-Extensions' ? (this.nativeTasks ? 'native-tasks-v1' : undefined) : headers.get(p.name)) : values[p.name];
      if (p.required && (v === undefined || v === null || v === '')) throw new TypeError(`Missing ${p.name}`);
      if (v === undefined || v === null) continue;
      if (p.in === 'header') {
        if (p.name === 'Idempotency-Key' && (typeof v !== 'string' || !/^[!-~]{1,255}$/.test(v))) throw new TypeError('Invalid Idempotency-Key');
        if (p.name !== 'X-Envai-Contract-Version') headers.set(p.name, String(v));
      } else if (p.in === 'path') {
        if (String(v) === '.' || String(v) === '..') throw new TypeError('Invalid path segment');
        path = path.replace(`{${p.name}}`, encodeURIComponent(String(v)));
      } else if (p.in === 'query') {
        if (Array.isArray(v)) {
          if (!repeatedQueryParameters.has(p.name) || v.length === 0) throw new TypeError('Invalid repeated query parameter');
          for (const item of v) {
            if (typeof item !== 'string') throw new TypeError('Invalid repeated query value');
            query.append(p.name, String(item));
          }
        } else {
          if (repeatedQueryParameters.has(p.name)) throw new TypeError('Repeated query parameter must be an array');
          query.set(p.name, String(v));
        }
      }
    }
    if (operation.id === 'getWikiCategoryIndex') {
      const all = values.all === true;
      if (all ? values.from !== undefined || values.to !== undefined : !Number.isSafeInteger(values.from) || !Number.isSafeInteger(values.to) || Number(values.from) < 1 || Number(values.to) < Number(values.from)) throw new TypeError('Choose all=true or inclusive positive from/to');
      if (values.type !== undefined && values.type !== 'raw' && values.type !== 'artifact') throw new TypeError('Invalid category entry type');
      if (values.catalog_revision !== undefined && (!Number.isSafeInteger(values.catalog_revision) || Number(values.catalog_revision) < 0)) throw new TypeError('Invalid catalog_revision');
    }
    if (operation.id === 'uploadWikiSource') {
      const file = (values.body as { file?: unknown } | undefined)?.file;
      if (!(file instanceof Blob) || file.size > 1_000_000_000) throw new TypeError('Source file must be a Blob of at most 1,000,000,000 bytes');
    }
    if (operation.id === 'testGenerateImage') {
      const files = (values.body as { files?: unknown } | undefined)?.files;
      if (!Array.isArray(files) || files.length < 1 || files.length > 4 || files.some(file => !(file instanceof Blob) || file.size > 10_240 * 1024)) throw new TypeError('Diagnostic images require 1..4 Blob files, each at most 10240 KiB');
    }
    if (operation.bodyRequired && requestBody === undefined) throw new TypeError('Missing request body');
    let url = operation.id === 'getJwks' ? this.jwksUrl : operation.origin ? new URL(path, new URL(this.baseUrl).origin).href : this.baseUrl + path;
    if (query.size) url += (url.includes('?') ? '&' : '?') + query.toString();
    if (negotiated) {
      headers.set('X-Envai-Contract-Version', String(this.contractVersion));
      if (this.nativeTasks) headers.set('X-Envai-Extensions', 'native-tasks-v1');
    }
    headers.set('accept', operation.mode === 'stream' ? 'text/event-stream' : operation.mode === 'binary' ? '*/*' : 'application/json');
    headers.set('user-agent', `envai-typescript/0.1.0-alpha.1 (node/${process.versions.node})`);
    if (!operation.public && this.#key) headers.set('authorization', `Bearer ${this.#key}`);
    let body: BodyInit | undefined;
    if (attachmentUpload || requestBody !== undefined) {
      if (operation.bodyMime === 'multipart/form-data') {
        const data = new FormData();
        if (attachmentUpload) {
          // Exactly the two validated parts, from the captured values, in the contract order.
          data.append('file', attachmentUpload.file);
          if (attachmentUpload.mode !== undefined) data.append('mode', attachmentUpload.mode);
        } else for (const [key, value] of Object.entries(requestBody as object)) {
          if (operation.id === 'uploadWikiSource' && key === 'processing' && sourceMode === 'convert') continue;
          if (value instanceof Blob) data.append(key, value);
          else if (Array.isArray(value) && value.length > 0 && value.every(item => item instanceof Blob)) for (const file of value) data.append(key + '[]', file);
          else if (value !== undefined && value !== null) data.append(key, typeof value === 'string' ? value : JSON.stringify(value));
        }
        headers.delete('content-type'); body = data;
      } else { headers.set('content-type', 'application/json'); body = clientTurn ? clientTurnWire : message ? wireMessage : JSON.stringify(requestBody); }
    }
    if (clientTurn && !/^[!-~]{1,255}$/.test(headers.get('Idempotency-Key') ?? '')) throw new ProtocolError('Client turn context requires Idempotency-Key');
    if (hasProtectedContext && !headers.has('Idempotency-Key')) throw new ProtocolError('Protected context requires Idempotency-Key');
    if (attachmentIds.length && !headers.has('Idempotency-Key')) throw new TypeError('Attachment messages require Idempotency-Key');
    let independentJobs = false;
    if ((negotiated || toolPIIRequested) && !taskReadCapability && (operation.method !== 'GET' || backgroundFeature || recovery)) {
      const capabilities = await this.negotiate(options);
      independentJobs = hasCapabilityFeature(capabilities.features, "independent_jobs");
      const required = [backgroundFeature];
      if (clientTurn) required.push('client_turn_context_v1');
      if (privateOperation) required.push('pii_anonymization');
      if (protectedRecovery || hasProtectedContext) required.push('protected_client_context_v1');
      if (toolPIIRequested) required.push('tool_pii_policy_v1');
      if (this.nativeTasks && atp) required.push('detached_background');
      const request = requestBody as { strict_model?: boolean; notify_origin?: boolean; origin_turn_id?: string } | undefined;
      if (operation.id === 'deliverWorkflowResult' && !request?.origin_turn_id) required.push('originless_deliveries');
      if (request?.strict_model === true) required.push('strict_model');
      if (operation.id === 'delegateToTeam' && request?.notify_origin === false) required.push('delegation_notify_origin');
      for (const feature of required) if (feature && !hasCapabilityFeature(capabilities.features, feature)) throw new CompatibilityError(`Server does not advertise ${feature}`);
      if (operation.id === 'uploadChatAttachment') {
        if (!hasCapabilityFeature(capabilities.features, 'chat_attachments')) throw new CompatibilityError('Server does not advertise chat_attachments');
        if (!hasCapabilityFeature(capabilities.features, 'chat_attachment_originals')) throw new CompatibilityError('Server does not advertise chat_attachment_originals');
        // An explicit protected_text upload needs its own advertised capability. The SDK never
        // sends one to a server that cannot protect it and never downgrades it to native.
        if (protectedUpload && !hasCapabilityFeature(capabilities.features, 'chat_attachment_protected_text')) throw new CompatibilityError('Server does not advertise chat_attachment_protected_text');
      } else if ((attachment || attachmentIds.length > 0) && !hasCapabilityFeature(capabilities.features, 'chat_attachments')) throw new CompatibilityError('Server does not advertise chat_attachments');
      if (protectedMessage && attachmentIds.length > 0) {
        // A protected turn may carry attachments only when the server advertises a protected
        // attachment resolver for turns. Without one the SDK refuses and never sends the turn
        // unprotected; the resolvers are turn capabilities and never widen the upload modes.
        const resolvers = ['chat_attachment_protected_text', 'chat_attachment_ocr_pii', 'chat_attachment_direct_text_pii'];
        if (!resolvers.some(feature => hasCapabilityFeature(capabilities.features, feature))) throw new CompatibilityError('Server does not advertise a protected attachment resolver');
      }
      if (operation.id === 'uploadWikiSource' && sourceMode === 'original' && !hasCapabilityFeature(capabilities.features, 'wiki_original_sources')) throw new CompatibilityError('Server does not advertise wiki_original_sources');
    }
    const assertLive = options[assertWaiterLive];
    for (let attempt = 0; ; attempt++) {
      options.signal?.throwIfAborted();
      assertLive?.();
      const controller = new AbortController();
      const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
      const timer = setTimeout(() => controller.abort(new DOMException('Request timed out', 'TimeoutError')), operation.mode === 'stream' ? this.#connectTimeout : this.#timeout);
      const start = Date.now();
      let response: Response | undefined;
      this.observe({ kind: 'request.start', operation: operation.id, method: operation.method, attempt });
      try {
        // A start observer can spend the remaining budget before the abort timer runs.
        assertLive?.();
        response = await this.#fetch(url, { method: operation.method, headers, body, signal, redirect: 'manual', ...(privateOperation || operation.id === 'negotiateContract' ? { cache: 'no-store' as const } : {}) });
        if (response.status >= 300 && response.status < 400) { await response.body?.cancel(); throw new ProtocolError('Redirect refused; credentials and signed URLs must not be forwarded'); }
        if (!response.ok) {
          if (privateOperation) {
            // No raw response error survives. Only the exact documented recovery
            // condition for this endpoint/status may accompany the status classification.
            const code = await readProtectedContextErrorCode(response, protectedRecovery, hasProtectedContext);
            const unavailable = response.status === 426 || response.status === 404 && atp && !backgroundFeature && !recovery;
            if (negotiated && unavailable) throw new CompatibilityError('Selected Envai contract is not supported by this server');
            throw privateError(response.status, code);
          }
          let data: unknown;
          try { data = await response.json(); } catch { data = null; }
          const envelope = (data as { error?: { code?: unknown; type?: unknown } } | null)?.error;
          const errorCode = typeof envelope?.code === 'string' ? envelope.code : '';
          const errorType = typeof envelope?.type === 'string' ? envelope.type : '';
          // Only an answer that names the contract itself, or an envelope-less rejection of the
          // negotiated route, means the selected contract is unavailable. A server envelope that
          // names its own condition (a disabled product capability, an unknown chat or task) is
          // the server's answer and is surfaced as an API error.
          const contractUnavailable = errorCode === 'unsupported_contract_version'
            || response.status === 426 && (errorCode === 'contract_upgrade_required' || errorType === 'contract_upgrade_required' || errorCode === '' && errorType === '')
            || response.status === 404 && atp && !backgroundFeature && !recovery && errorCode !== 'task_unknown' && errorCode === '' && errorType === '';
          if (negotiated && contractUnavailable) throw new CompatibilityError('Selected Envai contract is not supported by this server');
          throw apiError(response.status, data, response.headers.get('x-request-id'));
        }
        if (negotiated && response.headers.get('X-Envai-Contract-Version') !== String(this.contractVersion)) { await response.body?.cancel(); throw new CompatibilityError('Missing or mismatched contract acknowledgment; mutation outcome may be unknown'); }
        if (atp && this.nativeTasks && response.headers.get('X-Envai-Extensions') !== 'native-tasks-v1') { await response.body?.cancel(); throw new CompatibilityError('Missing or mismatched native extension acknowledgment; mutation outcome may be unknown'); }
        if (operation.mode === 'stream' || operation.mode === 'binary') return response as T;
        if (operation.mode === 'empty') return undefined as T;
        let data: unknown;
        try { data = await response.json(); } catch { throw new ProtocolError('Invalid JSON response'); }
        if (clientTurn) {
          if (response.status !== 202 || (data as {client_turn_context_digest?:unknown})?.client_turn_context_digest !== clientTurnDigest) throw new ProtocolError('Invalid client turn context acceptance');
          validateHttpResponse(operation.id, response.status, data, this.contractVersion);
        }
        // The capability alone is not enough: an old control plane ignores the mode field, so an
        // explicit protected_text upload is confirmed only when the answer echoes that exact mode.
        // Anything else is an unconfirmed mutation that is never retried and never downgraded.
        if (protectedUpload && !confirmedProtectedUpload(operation, data)) throw new ProtocolError('Protected upload did not confirm mode protected_text; mutation outcome may be unknown');
        // A job waiter applies its own identity and status rules to the raw snapshot first.
        if (taskReadCapability) return data as T;
        if (privateOperation) {
          if (protectedMessage) assertPrivacyAcceptance(response.status, data, attachmentIds);
          try {
            validateHttpResponse(operation.id, response.status, data, this.contractVersion);
          } catch {
            throw new ProtocolError('Invalid protected response; raw payload omitted');
          }
          if (recoveryScope) {
            if (protectedRecovery ? !response.headers.get('Cache-Control')?.split(',').some(v=>v.trim().toLowerCase()==='no-store') : response.headers.get('Cache-Control')?.trim().toLowerCase() !== 'no-store') {
              throw new ProtocolError('Dictionary response did not confirm no-store');
            }
            if (protectedRecovery) {
              if ((data as {turn_id?: unknown}).turn_id !== recoveryScope.turn_id) throw new ProtocolError('Protected context response does not match the requested turn');
            } else assertDictionaryScope(data, recoveryScope);
          }
          return data as T;
        }
        data = prepareProjectLogResponse(operation.id, data, values);
        if(this.strictValidation) validateHttpResponse(operation.id,response.status,data,this.contractVersion);
        if (operation.unwrap) {
          if (!data || typeof data !== 'object' || !('data' in data)) throw new ProtocolError('Missing resource data envelope', data);
          const resource = validateResponse(operation.id, (data as { data: T }).data, this.contractVersion) as T;
          if (['createProjectTool','updateProjectTool'].includes(operation.id) && toolPIIRequested) {
            const canonicalPolicy = (policy: unknown) => JSON.stringify(Object.fromEntries(Object.entries((policy ?? {}) as Record<string,Record<string,unknown>>).filter(([,v])=>Object.keys(v).length).sort().map(([k,v])=>[k,Object.fromEntries(Object.entries(v).sort())])));
            if (canonicalPolicy((resource as {pii?:unknown}).pii) !== canonicalPolicy((policyBody as {pii?:unknown}).pii)) throw new ProtocolError('Tool response did not confirm requested PII policy');
          }
          return resource;
        }
        if (attachmentIds.length && JSON.stringify((data as { attachment_ids?: string[] }).attachment_ids) !== JSON.stringify(attachmentIds)) throw new ProtocolError('Message acceptance omitted or changed attachment IDs', data);
        const validated = validateResponse(operation.id, data, this.contractVersion);
        validateNativeCorrelation(operation.id, validated, values, independentJobs);
        return validated as T;
      } catch (error) {
        options.signal?.throwIfAborted();
        assertLive?.();
        if (controller.signal.aborted) throw controller.signal.reason;
        const transient = error instanceof EnvaiError ? [429,502,503,504].includes(error.httpStatus) : !(error instanceof ProtocolError);
        if (operation.method !== 'GET' || !transient || attempt >= this.#retries) throw error instanceof EnvaiError || error instanceof ProtocolError ? error : new TransportError();
        const wait = Math.min(this.#maxDelay, retryAfterMs(response?.headers.get('retry-after') ?? null) ?? this.#baseDelay * 2 ** attempt * (0.5 + Math.random()));
        this.observe({ kind: 'request.retry', operation: operation.id, method: operation.method, status: response?.status, attempt: attempt + 1 });
        clearTimeout(timer);
        assertLive?.();
        await delay(wait, options.signal);
      } finally {
        clearTimeout(timer);
        this.observe({ kind: 'request.end', operation: operation.id, method: operation.method, status: response?.status, requestId: privateOperation ? undefined : response?.headers.get('x-request-id') ?? undefined, durationMs: Date.now() - start, attempt });
      }
    }
  }
}
