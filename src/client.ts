import { GeneratedClient, type ChatMessageRequest, type ImageGenerationRequest, type TeamDelegationRequest, type TeamDelegationReceipt, type DetachedTaskSnapshot, type ListCompletionsParams, type CompletionCollection, type Completion, type UsageReportCollection, type UsageReportDay, type ProjectLogCollection, type ProjectLogEntry, type ProjectActivityAnalytics, type ProjectActivityAnalyticsResource, type ProjectEventTypeFilters, type ProjectEventTypeFiltersResource } from './generated.js';
import { HttpTransport, delay, positive, type ClientOptions, type RequestOptions } from './http.js';
import { assertWaiterLive, waiterTaskReadToken, type WaiterTaskReadCapability } from './waiter-read.js';
import { projectLogParams, projectUsageParams, type ProjectAnalyticsFilters, type ProjectEventFilters, type ProjectReportIterationOptions, type ProjectTypeCatalogFilters, type ProjectUsageFilters } from './project-resources.js';
import { operations } from './operations.js';
import { EventStream, type StreamOptions } from './stream.js';
import { isEvent, isTerminal } from './events.js';
import { CompatibilityError, hasCapabilityFeature, validateContractValue } from './contract.js';
import { WikiWebhookVerifier } from './wiki-webhooks.js';
import { ProtocolError } from './errors.js';
import type { ATPEvent, KnownEvent } from './event-types.js';
import { ClientToolRunner, type ToolRunnerOptions } from './tools.js';
import { JwksCache, ToolRequestVerifier, type SigningJwks, type JwksSource } from './security.js';
export type CompletionPageParams = ListCompletionsParams;
export interface CompletionIterationOptions extends RequestOptions { maxPages?: number; }
export interface TurnOptions extends StreamOptions { toolRunner?: ClientToolRunner; readyTimeoutMs?: number; idempotencyKey?: string; }
function isToolRequest(event: ATPEvent): boolean {
  return isEvent(event, 'agent.tool.request') || isEvent(event, 'task.event') && event.data.event_type === 'agent.tool.request';
}
function iterationBound(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`${name} must be a positive safe integer`);
  return value;
}
function assertReportPage(meta: UsageReportCollection['meta'] | ProjectLogCollection['meta'], page: number, label: string): void {
  const last = meta.last_page;
  if (meta.current_page !== page || typeof last !== 'number' || !Number.isSafeInteger(last) || last < page) throw new ProtocolError(`${label} pagination did not advance as requested`);
}
async function acceptReplay(events: ATPEvent[], runner?: ClientToolRunner): Promise<void> {
  // Establish all replayed resolution/terminal barriers before admitting any effects.
  for (const event of events) if (!isToolRequest(event)) await runner?.accept(event);
  for (const event of events) if (isToolRequest(event)) await runner?.accept(event);
}
export interface BackgroundOptions extends StreamOptions {
  toolRunner?: ClientToolRunner;
  readyTimeoutMs?: number;
  pollIntervalMs?: number;
  timeoutMs?: number;
}
export interface DelegatedJobResult { receipt: TeamDelegationReceipt; task: DetachedTaskSnapshot; }
/**
 * What a caller knows about a delegated job when it resumes a wait. The receipt is
 * required and is the authority for the delegated target chat; the original request is
 * optional and, when present, makes the snapshot origin turn an enforced expectation.
 * Without the original request the origin turn is not a known expectation and is never invented.
 */
export interface DelegatedJobIdentity { receipt: TeamDelegationReceipt; request?: TeamDelegationRequest | null }
const productionTaskStatuses = ['completed', 'failed', 'cancelled'] as const;
export interface TurnResult {
  chatId: string; turnId: string; text: string; lastSeq: number;
  terminal: KnownEvent<'turn.completed' | 'turn.failed' | 'turn.cancelled'>;
  usage: KnownEvent<'turn.completed'>['data']['usage']; cost: number | null;
}
export class EnvaiClient extends GeneratedClient {
  readonly jwks: JwksSource;
  constructor(options: ClientOptions & { jwksCache?: JwksSource; jwksCacheTtlMs?: number }) {
    super(new HttpTransport(options));
    this.jwks = options.jwksCache ?? new JwksCache(async signal => await this.getJwks({}, { signal }) as SigningJwks, options.jwksCacheTtlMs);
  }
  /** Positive numeric page selection from the canonical completion paginator contract. */
  listCompletionPage(params: CompletionPageParams, options: RequestOptions = {}): Promise<CompletionCollection> {
    const page = params.page ?? 1;
    if (!Number.isSafeInteger(page) || page < 1) throw new RangeError('page must be a positive safe integer');
    return this.transport.request(operations.listCompletions, { ...params, page }, options);
  }
  /** Numeric pagination on the configured origin; response links never supply request credentials or filters. */
  async *iterateCompletions(params: CompletionPageParams, options: CompletionIterationOptions = {}): AsyncGenerator<Completion> {
    const maxPages = options.maxPages ?? 1_000;
    if (!Number.isSafeInteger(maxPages) || maxPages < 1) throw new RangeError('maxPages must be a positive safe integer');
    let page = params.page ?? 1;
    const path = operations.listCompletions.path.replace('{workspace_id}', encodeURIComponent(params.workspace_id)).replace('{chat_id}', encodeURIComponent(params.chat_id));
    const current = new URL(this.transport.baseUrl + path);
    for (let count = 0; count < maxPages; count++, page++) {
      const result = await this.listCompletionPage({ ...params, page }, options);
      const last = result.meta.last_page;
      if (result.meta.current_page !== page || !Number.isSafeInteger(last) || last! < page) throw new ProtocolError('Inconsistent completion pagination metadata');
      const next = result.links.next;
      if (next) {
        let link: URL;
        try { link = new URL(next, current); } catch { throw new ProtocolError('Invalid completion next-page URL'); }
        const numbers = link.searchParams.getAll('page');
        if (link.origin !== current.origin || link.pathname !== current.pathname || link.username || link.password || link.hash || numbers.length !== 1 || numbers[0] !== String(page + 1)) throw new ProtocolError('Unsafe or inconsistent completion next-page URL');
      }
      if (Boolean(next) !== (page < last!)) throw new ProtocolError('Completion next link disagrees with pagination metadata');
      for (const completion of result.data) { options.signal?.throwIfAborted(); yield completion; }
      if (!next) return;
    }
    throw new ProtocolError('Completion pagination exceeded maxPages');
  }
  override readonly completions = {
    list: this.listCompletions.bind(this), get: this.getCompletion.bind(this),
    page: this.listCompletionPage.bind(this), iterate: this.iterateCompletions.bind(this),
  };
  override readonly projectReports = {
    usageRequest: this.getProjectUsage.bind(this), logsRequest: this.getProjectLogs.bind(this),
    usage: this.projectUsage.bind(this), usagePage: this.projectUsagePage.bind(this), iterateUsage: this.iterateProjectUsage.bind(this),
    logs: this.projectLogs.bind(this), events: this.projectLogs.bind(this),
    logsPage: this.projectLogsPage.bind(this), eventsPage: this.projectLogsPage.bind(this),
    iterateLogs: this.iterateProjectLogs.bind(this), iterateEvents: this.iterateProjectLogs.bind(this),
    analytics: this.projectAnalytics.bind(this), filters: this.projectFilters.bind(this), eventTypes: this.projectFilters.bind(this),
  };
  createWikiWebhookVerifier(workspaceId: string): WikiWebhookVerifier {
    return new WikiWebhookVerifier(new JwksCache(async signal => await this.getWikiWebhookJwks({}, { signal }) as SigningJwks), workspaceId);
  }
  events(chatId: string, options: StreamOptions = {}): EventStream { return new EventStream(chatId, this.transport, options); }
  createToolRunner(options: Omit<ToolRunnerOptions, 'submit' | 'verifier' | 'onObservation'> & { verifier?: ToolRequestVerifier }): ClientToolRunner {
    return new ClientToolRunner({ ...options, verifier: options.verifier ?? new ToolRequestVerifier(this.jwks), submit: (chatId, body, requestOptions) => this.resolveChatTool({ chat_id: chatId, body }, requestOptions), onObservation: e => this.transport.observe(e) });
  }
  /** Open stream and wait for the first post-subscription ping BEFORE submitting the non-retryable message. */
  async *sendAndStream(chatId: string, message: ChatMessageRequest, options: TurnOptions = {}): AsyncGenerator<ATPEvent> {
    if (this.transport.contractVersion !== 3) throw new CompatibilityError('Contract 2 cannot start a new turn');
    const controller = new AbortController();
    const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
    const protectedTurn = message.anonymize === true;
    const stream = this.events(chatId, {
      ...(protectedTurn ? { maxFrameBytes: 8 * 1024 * 1024 } : {}),
      ...options,
      signal,
    });
    const unsubscribe = options.toolRunner?.onFailure?.(chatId,error=>controller.abort(error));
    const iterator = stream[Symbol.asyncIterator]();
    const replay: ATPEvent[] = [];
    let replayBytes = 0;
    let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => controller.abort(new DOMException('Live subscription ping did not arrive', 'TimeoutError')), positive(options.readyTimeoutMs ?? 30_000, 'readyTimeoutMs'));
    try {
      for (;;) {
        const next = await iterator.next();
        if (next.done) throw new ProtocolError('Stream ended before subscription readiness');
        if (isEvent(next.value, 'ping')) break;
        if (options.idempotencyKey) {
          replayBytes += Buffer.byteLength(JSON.stringify(next.value));
          if (replayBytes > 16 * 1024 * 1024) throw new ProtocolError('Idempotent send replay exceeds 16 MiB; resume the known turn using its cursor');
          replay.push(next.value);
        } else if (options.toolRunner && !isToolRequest(next.value)) await options.toolRunner.accept(next.value);
      }
      clearTimeout(timer); timer = undefined;
      const accepted = await this.sendChatMessage({ chat_id: chatId, body: message, idempotencyKey: options.idempotencyKey }, { signal, headers: options.headers });
      if (!accepted.turn_id) throw new ProtocolError('Message acceptance omitted turn_id');
      const replayCompleted = replay.some(event => event.turn_id === accepted.turn_id && isTerminal(event));
      // The complete replay is known: resolve calls and establish terminal barriers
      // before any historical request can reach a handler. Keep yielded wire order.
      for (const event of replay) if (event.turn_id === accepted.turn_id && !isToolRequest(event)) await options.toolRunner?.accept(event);
      for (;;) {
        const replayed = replay.length > 0;
        const next = replayed ? { done: false, value: replay.shift()! } : await iterator.next();
        if (next.done) throw new ProtocolError('Stream ended before terminal event');
        const event = next.value;
        if (event.turn_id !== accepted.turn_id) continue;
        if (options.toolRunner && (!replayed || !replayCompleted && isToolRequest(event))) {
          if (accepted.anonymize === true && isEvent(event, 'agent.tool.request')) {
            await options.toolRunner.acceptScoped(event, chatId, accepted.turn_id);
          } else {
            await options.toolRunner.accept(event);
          }
        }
        yield event;
        if (isTerminal(event)) return;
      }
    } catch (error) {
      if (protectedTurn && error instanceof ProtocolError && error.raw !== undefined) {
        throw new ProtocolError('Invalid protected turn stream; raw payload omitted');
      }
      throw error;
    } finally { unsubscribe?.(); clearTimeout(timer); stream.close(); await iterator.return?.(); }
  }
  async sendAndWait(chatId: string, message: ChatMessageRequest, options: TurnOptions = {}): Promise<TurnResult> {
    let text = '';
    for await (const event of this.sendAndStream(chatId, message, options)) {
      if (event.agent?.role === 'orchestrator') {
        if (isEvent(event, 'agent.text.delta')) text += event.data.delta;
        if (isEvent(event, 'agent.text.done')) text = event.data.text;
      }
      if (isTerminal(event)) return { chatId, turnId: event.turn_id!, text, lastSeq: event.seq, terminal: event, usage: event.data.usage, cost: event.data.cost };
    }
    throw new ProtocolError('Turn stream ended without terminal event');
  }
  /** Explicit chat-wide subscription: foreground terminal events do not close detached activity. */
  async *taskEvents(chatId: string, options: BackgroundOptions = {}): AsyncGenerator<ATPEvent> {
    if (!this.transport.nativeTasks) throw new CompatibilityError('Create the client with nativeTasks: true to opt in to native-tasks-v1');
    const capability = await this.transport.negotiate(options);
    if (!hasCapabilityFeature(capability.features, 'detached_background')) throw new CompatibilityError('Server does not advertise detached_background');
    const controller = new AbortController();
    const signal = options.signal ? AbortSignal.any([controller.signal,options.signal]) : controller.signal;
    const stream = this.events(chatId, { ...options, signal });
    const unsubscribe = options.toolRunner?.onFailure?.(chatId,error=>controller.abort(error));
    try {
      let live = false, bytes = 0;
      const replay: ATPEvent[] = [];
      for await (const event of stream) {
        if (!live) {
          if (!isEvent(event, 'ping')) {
            bytes += Buffer.byteLength(JSON.stringify(event));
            if (bytes > 16 * 1024 * 1024) throw new ProtocolError('Task replay exceeds 16 MiB; resume with a cursor');
            replay.push(event); continue;
          }
          live = true;
          await acceptReplay(replay, options.toolRunner);
          for (const prior of replay) yield prior;
        }
        await options.toolRunner?.accept(event); yield event;
      }
    }
    finally { unsubscribe?.(); stream.close(); }
  }
  /** Submit once, after target SSE is live; wait for the origin job, never the initial target turn. */
  async delegateAndWait(chatId: string, body: TeamDelegationRequest, options: BackgroundOptions = {}): Promise<DelegatedJobResult> {
    return this.withTargetStream(body.target_chat_id, options, async (signal, replay) => {
      const receipt = await this.delegateToTeam({ chat_id: chatId, body }, { signal, headers: options.headers });
      if (receipt.target_chat_id !== body.target_chat_id) throw new ProtocolError('Delegation receipt changed target chat');
      await replay();
      return { receipt, task: await this.pollDelegatedJob(chatId, receipt, { ...options, signal }, body.origin_turn_id) };
    });
  }
  /** Resume a known receipt without submitting it again. Unknown resident tasks remain errors. */
  async waitForDelegatedJob(chatId: string, receipt: TeamDelegationReceipt, options: BackgroundOptions = {}): Promise<DetachedTaskSnapshot> {
    return this.withTargetStream(receipt.target_chat_id, options, async (signal, replay) => { await replay(); return this.pollDelegatedJob(chatId, receipt, { ...options, signal }); });
  }
  /**
   * Observe an independent job until it reaches a production terminal status. It negotiates
   * independent_jobs only and never requires detached_background, reads the task on the execution
   * chat and requires the snapshot to confirm the requested task, the execution chat as target and
   * an explicitly present empty origin turn. A deadline or a caller cancellation leaves the outcome
   * unknown and never sends a remote cancellation.
   */
  async waitForIndependentJob(chatId: string, taskId: string, options: BackgroundOptions = {}): Promise<DetachedTaskSnapshot> {
    if (!this.transport.nativeTasks) throw new CompatibilityError('Independent jobs require nativeTasks: true');
    return this.waitForJob(options, 120_000, async (read, assertLive) => {
      const capabilities = await this.transport.negotiate(read);
      assertLive();
      if (!hasCapabilityFeature(capabilities.features, 'independent_jobs')) throw new CompatibilityError('Server does not advertise independent_jobs');
      for (;;) {
        const task = await this.readJobSnapshot(chatId, taskId, 'independent_jobs', read);
        assertLive();
        const taskPresent = Object.hasOwn(task, 'task_id'), targetPresent = Object.hasOwn(task, 'target_chat_id'), originPresent = Object.hasOwn(task, 'origin_turn_id');
        if (!taskPresent || task.task_id !== taskId || !targetPresent || task.target_chat_id !== chatId || originPresent && task.origin_turn_id !== '') throw new ProtocolError('Independent job snapshot changed execution identity');
        if (!originPresent) throw new ProtocolError('origin_turn_id must be present and empty');
        const snapshot = this.jobSnapshot(task);
        if (snapshot !== undefined) return snapshot;
        await delay(positive(options.pollIntervalMs ?? 1_000, 'pollIntervalMs'), read.signal);
        assertLive();
      }
    });
  }
  /**
   * Wait for a delegated job that was already admitted. It negotiates delegated_job_lifecycle only,
   * keeps the target-stream path untouched and applies the identity rules of the delegated
   * lifecycle: the snapshot task must match, an omitted snapshot target is accepted because the
   * receipt already fixes it, a conflicting snapshot target is an identity failure, and the origin
   * turn must be nonempty and match the original request when known. A deadline or a caller cancellation
   * leaves the outcome unknown and never sends a remote cancellation.
   */
  async resumeDelegatedJob(chatId: string, taskId: string, identity: DelegatedJobIdentity, options: BackgroundOptions = {}): Promise<DetachedTaskSnapshot> {
    const receipt = identity?.receipt;
    if (!chatId || !taskId) throw new TypeError('Delegated job resume requires a chat and a task id');
    if (!receipt?.task_id || !receipt.target_chat_id) throw new TypeError('Delegated job resume requires the receipt task and target chat');
    if (receipt.task_id !== taskId) throw new TypeError('Delegated job receipt does not match the requested task');
    if (!this.transport.nativeTasks) throw new CompatibilityError('Create the client with nativeTasks: true to opt in to native-tasks-v1');
    const request = identity.request ?? undefined;
    return this.waitForJob(options, 300_000, async (read, assertLive) => {
      const capabilities = await this.transport.negotiate(read);
      assertLive();
      if (!hasCapabilityFeature(capabilities.features, 'delegated_job_lifecycle')) throw new CompatibilityError('Server does not advertise delegated_job_lifecycle');
      for (;;) {
        const task = await this.readJobSnapshot(chatId, taskId, 'delegated_job_lifecycle', read);
        assertLive();
        if (!Object.hasOwn(task, 'task_id') || task.task_id !== taskId) throw new ProtocolError('Task snapshot changed delegated job identity');
        if (Object.hasOwn(task, 'target_chat_id') && task.target_chat_id !== receipt.target_chat_id) throw new ProtocolError('Task snapshot changed delegated job identity');
        // A delegated job always descends from an origin turn: a missing or empty origin is never an accepted snapshot.
        if (!Object.hasOwn(task, 'origin_turn_id') || task.origin_turn_id === '') throw new ProtocolError('Task snapshot changed delegated job identity');
        if (request !== undefined && task.origin_turn_id !== request.origin_turn_id) throw new ProtocolError('Task snapshot changed delegated job identity');
        const snapshot = this.jobSnapshot(task);
        if (snapshot !== undefined) return snapshot;
        await delay(positive(options.pollIntervalMs ?? 1_000, 'pollIntervalMs'), read.signal);
        assertLive();
      }
    });
  }
  /**
   * One bounded wait shared by the job waiters: the deadline and the caller signal never cancel
   * remotely. A terminal snapshot that only arrives after the deadline is not an outcome, because
   * the deadline already owns the wait; the read stays correlated to the polled task and no
   * mutation is sent on either path.
   */
  private async waitForJob(options: BackgroundOptions, defaultTimeoutMs: number, poll: (read: RequestOptions, assertLive: () => void) => Promise<DetachedTaskSnapshot>): Promise<DetachedTaskSnapshot> {
    const timeoutMs = positive(options.timeoutMs ?? defaultTimeoutMs, 'timeoutMs');
    const controller = new AbortController();
    const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
    const deadline = Date.now() + timeoutMs;
    const expired = () => new DOMException('Job outcome remains unknown', 'TimeoutError');
    const timer = setTimeout(() => controller.abort(expired()), timeoutMs);
    // A transport can finish despite cancellation, or before a due timer runs.
    const assertLive = () => {
      signal.throwIfAborted();
      if (Date.now() >= deadline) throw expired();
    };
    try {
      const read = { ...options, signal, [assertWaiterLive]: assertLive };
      assertLive();
      return await poll(read, assertLive);
    } finally {
      clearTimeout(timer);
      // A late failure cannot replace a local stop any more than a late success can.
      assertLive();
    }
  }
  /** Raw detached-task read under the capability the waiter already negotiated for exactly this read. */
  private async readJobSnapshot(chatId: string, taskId: string, capability: WaiterTaskReadCapability, options: RequestOptions): Promise<Record<string, unknown>> {
    // The waiter path is token-guarded and carries only its own capability; a caller option can
    // never select it, so the public getDetachedTask keeps its gate and its contract schema.
    const raw = await this.transport.readWaiterTask(operations.getDetachedTask, { chat_id: chatId, task_id: taskId }, capability, options, waiterTaskReadToken);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ProtocolError('Invalid native response');
    return raw as Record<string, unknown>;
  }
  /** Returns the validated terminal snapshot, or undefined while the job is still running. */
  private jobSnapshot(task: Record<string, unknown>): DetachedTaskSnapshot | undefined {
    if (task.status === 'running') { validateContractValue('DetachedTaskSnapshot', task, this.transport.contractVersion); return undefined; }
    if (!(productionTaskStatuses as readonly unknown[]).includes(task.status)) throw new ProtocolError('unknown task status');
    return validateContractValue<DetachedTaskSnapshot>('DetachedTaskSnapshot', task, this.transport.contractVersion);
  }
  private async pollDelegatedJob(chatId: string, receipt: TeamDelegationReceipt, options: BackgroundOptions, originTurnId?: string): Promise<DetachedTaskSnapshot> {
    for (;;) {
      const task = await this.getDetachedTask({ chat_id: chatId, task_id: receipt.task_id }, options);
      // An omitted snapshot target cannot contradict the receipt, which already fixes the delegated target chat.
      if (task.task_id !== receipt.task_id || task.target_chat_id !== undefined && task.target_chat_id !== receipt.target_chat_id || task.origin_turn_id === '' || originTurnId !== undefined && task.origin_turn_id !== originTurnId) throw new ProtocolError('Task snapshot changed delegated job identity');
      if (task.status !== 'running') return task;
      await delay(positive(options.pollIntervalMs ?? 1_000, 'pollIntervalMs'), options.signal);
    }
  }
  private async withTargetStream<T>(targetChatId: string, options: BackgroundOptions, action: (signal: AbortSignal, replay: () => Promise<void>) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
    const timer = setTimeout(() => controller.abort(new DOMException('Delegated job wait timed out', 'TimeoutError')), positive(options.timeoutMs ?? 300_000, 'timeoutMs'));
    try { return await this.withTargetSubscription(targetChatId, { ...options, signal }, action); }
    finally { clearTimeout(timer); controller.abort(); }
  }
  private async withTargetSubscription<T>(targetChatId: string, options: BackgroundOptions, action: (signal: AbortSignal, replay: () => Promise<void>) => Promise<T>): Promise<T> {
    if (!this.transport.nativeTasks) throw new CompatibilityError('Create the client with nativeTasks: true to opt in to native-tasks-v1');
    const capability = await this.transport.negotiate(options);
    for (const feature of ['cross_team_delegation', 'delegated_job_lifecycle', 'detached_background']) {
      if (!hasCapabilityFeature(capability.features, feature)) throw new CompatibilityError(`Server does not advertise ${feature}`);
    }
    const controller = new AbortController();
    const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
    const readyTimer = setTimeout(() => controller.abort(new DOMException('Target subscription ping did not arrive', 'TimeoutError')), positive(options.readyTimeoutMs ?? 30_000, 'readyTimeoutMs'));
    const stream = this.events(targetChatId, { ...options, signal });
    const unsubscribe = options.toolRunner?.onFailure?.(targetChatId,error=>controller.abort(error));
    let ready!: () => void;
    const readiness = new Promise<void>(resolve => { ready = resolve; });
    let activate!: () => void, replayed!: () => void;
    const activation = new Promise<void>(resolve => { activate = resolve; });
    const replayDone = new Promise<void>(resolve => { replayed = resolve; });
    const pump = (async () => {
      let live = false;
      const pending: ATPEvent[] = [];
      let bytes = 0;
      for await (const event of stream) {
        if (!live) {
          if (!isEvent(event, 'ping')) {
            {
              bytes += Buffer.byteLength(JSON.stringify(event));
              if (bytes > 16 * 1024 * 1024) throw new ProtocolError('Target replay exceeds 16 MiB; resume with a cursor');
              pending.push(event);
            }
            continue;
          }
          live = true; clearTimeout(readyTimer);
          ready();
          await activation;
          signal.throwIfAborted();
          await acceptReplay(pending, options.toolRunner);
          replayed();
        }
        await options.toolRunner?.accept(event);
      }
      throw new ProtocolError('Target tool stream ended before job terminal');
    })();
    // A failed stream is a failed wait, including while the non-retryable POST is in flight.
    try {
      await Promise.race([readiness, pump]);
      return await Promise.race([action(signal, () => { activate(); return Promise.race([replayDone, pump]); }), pump]);
    } finally {
      unsubscribe?.(); clearTimeout(readyTimer);
      controller.abort(); activate(); stream.close();
      await pump.catch(() => {});
    }
  }
  async generateAndWait(body: ImageGenerationRequest, options: RequestOptions & { pollIntervalMs?: number; timeoutMs?: number } = {}) {
    const controller = new AbortController();
    const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
    const timer = setTimeout(() => controller.abort(new DOMException('Image polling timed out', 'TimeoutError')), positive(options.timeoutMs ?? 300_000, 'timeoutMs'));
    try {
      const accepted = await this.createImageGeneration({ body }, { ...options, signal });
      if (!accepted.id) throw new ProtocolError('Image acceptance omitted id');
      for (;;) {
        const result = await this.getImageGeneration({ record: accepted.id }, { ...options, signal });
        if (['succeeded', 'failed', 'cancelled'].includes(String(result.status))) return result;
        await delay(positive(options.pollIntervalMs ?? 1_000, 'pollIntervalMs'), signal);
      }
    } finally { clearTimeout(timer); }
  }
  projectUsage(projectId: string, filters: ProjectUsageFilters = {}, options: RequestOptions = {}): Promise<UsageReportCollection> {
    return this.getProjectUsage(projectUsageParams(projectId, filters), options);
  }
  projectUsagePage(projectId: string, page = 1, filters: ProjectUsageFilters = {}, options: RequestOptions = {}): Promise<UsageReportCollection> {
    return this.getProjectUsage(projectUsageParams(projectId, filters, page), options);
  }
  async projectLogs(projectId: string, filters: ProjectEventFilters = {}, options: RequestOptions = {}): Promise<ProjectLogCollection> {
    return await this.getProjectLogs(projectLogParams(projectId, filters, 'events'), options) as ProjectLogCollection;
  }
  async projectLogsPage(projectId: string, page = 1, filters: ProjectEventFilters = {}, options: RequestOptions = {}): Promise<ProjectLogCollection> {
    return await this.getProjectLogs(projectLogParams(projectId, filters, 'events', page), options) as ProjectLogCollection;
  }
  async projectAnalytics(projectId: string, filters: ProjectAnalyticsFilters = {}, options: RequestOptions = {}): Promise<ProjectActivityAnalytics> {
    const result = await this.getProjectLogs(projectLogParams(projectId, filters, 'analytics'), options) as ProjectActivityAnalyticsResource;
    return result.data;
  }
  async projectFilters(projectId: string, filters: ProjectTypeCatalogFilters = {}, options: RequestOptions = {}): Promise<ProjectEventTypeFilters> {
    const result = await this.getProjectLogs(projectLogParams(projectId, filters, 'filters'), options) as ProjectEventTypeFiltersResource;
    return result.data;
  }
  async *iterateProjectUsage(projectId: string, filters: ProjectUsageFilters = {}, options: ProjectReportIterationOptions = {}): AsyncGenerator<UsageReportDay> {
    const maxPages = iterationBound(options.maxPages ?? 1_000, 'maxPages');
    let page = iterationBound(options.startPage ?? filters.page ?? 1, 'startPage');
    for (let count = 0; count < maxPages; count++, page++) {
      options.signal?.throwIfAborted();
      const result = await this.projectUsagePage(projectId, page, filters, options);
      assertReportPage(result.meta, page, 'Usage');
      for (const item of result.data) { options.signal?.throwIfAborted(); yield item; }
      if (page >= result.meta.last_page!) return;
    }
    throw new ProtocolError('Usage pagination exceeded maxPages');
  }
  async *iterateProjectLogs(projectId: string, filters: ProjectEventFilters = {}, options: ProjectReportIterationOptions = {}): AsyncGenerator<ProjectLogEntry> {
    const maxPages = iterationBound(options.maxPages ?? 1_000, 'maxPages');
    let page = iterationBound(options.startPage ?? filters.page ?? 1, 'startPage');
    for (let count = 0; count < maxPages; count++, page++) {
      options.signal?.throwIfAborted();
      const result = await this.projectLogsPage(projectId, page, filters, options);
      assertReportPage(result.meta, page, 'Project log');
      for (const item of result.data) { options.signal?.throwIfAborted(); yield item; }
      if (page >= result.meta.last_page!) return;
    }
    throw new ProtocolError('Project log pagination exceeded maxPages');
  }
}
