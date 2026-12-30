import { createHash } from 'node:crypto';
import { request as httpRequest, Agent as HttpAgent } from 'node:http';
import { request as httpsRequest, Agent as HttpsAgent } from 'node:https';
import { Readable } from 'node:stream';
import { ProtocolError, TransportError, LocalUnsupportedError, privateError } from './errors.js';
import { validateHttpRequest, validateHttpResponse, validateHttpHeaders } from './contract.js';
import { extendedOperations } from './operations.js';
import type { Fetch, Operation } from './http.js';
import { GeneratedHumanSessionClient, GeneratedPublicCallbackClient, GeneratedInternalServiceClient, GeneratedBillingServiceClient } from './generated.js';

export interface ExtendedRequestOptions { signal?: AbortSignal; }
export interface ExtendedClientOptions { baseUrl: string; fetch?: Fetch; requestTimeoutMs?: number; }
export interface SessionRequestContext { readonly origin: string; readonly path: string; }
export interface SessionCookies {
  readonly origin: string;
  cookie(context: SessionRequestContext): string | undefined;
  csrfToken(context: SessionRequestContext): string | undefined;
  acceptSetCookies(cookies: readonly string[], context: SessionRequestContext): void;
}
export interface HumanSessionOptions extends ExtendedClientOptions { session: SessionCookies; }
export interface InternalServiceOptions extends ExtendedClientOptions { serviceBearer: string; allowPrivateHttp?: boolean; }
export interface BillingSigningInput { readonly method: string; readonly path: string; readonly bodySha256: string; }
export interface BillingSignature { audience: 'envai-billing'; timestamp: string; nonce: string; signature: string; }
export interface BillingServiceOptions extends ExtendedClientOptions { allowPrivateHttp?: boolean; sign: (input: BillingSigningInput) => BillingSignature | Promise<BillingSignature>; }
type Auth = { mode: 'human'; session: SessionCookies } | { mode: 'callback' } | { mode: 'internal'; serviceBearer: string; allowPrivateHttp?: boolean } | { mode: 'billing'; allowPrivateHttp?: boolean; sign: BillingServiceOptions['sign'] };
export interface ExtendedOperation extends Operation { readonly auth: Auth['mode']; readonly session: boolean; }

const registry = new Map<string, ExtendedOperation>(Object.entries(extendedOperations).map(([id, op]) => [id, structuredClone(op)]));
const identityChanges = new Set(['login', 'logout', 'resetPassword', 'registerUser', 'registerFromInvitation']);
const projectPaidOnly = new Set(['createImageGeneration', 'uploadImage']);
const keyManagement = new Set(['createApiKey', 'listApiKeys', 'deleteApiKey', 'getApiKeySpendLimit', 'updateApiKeySpendLimit']);
const projectCollections = new Set(['/agents', '/teams', '/workspaces', '/tools', '/api-keys']);
const rawJson = new Set(['receiveStripeBillingWebhook', 'handleProviderWebhook']);
const signedHeaders = ['X-Envai-Billing-Audience', 'X-Envai-Billing-Timestamp', 'X-Envai-Billing-Nonce', 'X-Envai-Billing-Signature'] as const;

function originFor(options: ExtendedClientOptions, auth: Auth): string {
  let url: URL;
  try { url = new URL(options.baseUrl); } catch { throw new TypeError('Invalid extended client base URL'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const serviceNetwork = (auth.mode === 'billing' || auth.mode === 'internal') && auth.allowPrivateHttp === true && url.hostname === 'control-plane';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && (loopback || serviceNetwork)) || url.username || url.password || url.search || url.hash || !['/', '/api/v1', '/api/v1/'].includes(url.pathname)) throw new TypeError('Extended client requires a fixed HTTPS origin (or explicit loopback/private control-plane HTTP)');
  return url.origin;
}
const directServiceFetch: Fetch = async (input, init) => {
  if (!(input instanceof URL) || typeof init?.body !== 'string') throw new ProtocolError('Internal transport requires exact JSON bytes and a fixed URL');
  const secure = input.protocol === 'https:';
  const agent = secure ? new HttpsAgent({ keepAlive: false }) : new HttpAgent({ keepAlive: false });
  return new Promise<Response>((resolve, reject) => {
    const request = (secure ? httpsRequest : httpRequest)(input, { method: init.method, headers: Object.fromEntries(new Headers(init.headers)), signal: init.signal ?? undefined, agent }, message => {
      const status = message.statusCode ?? 500;
      const headers = new Headers();
      for (let i = 0; i < message.rawHeaders.length; i += 2) headers.append(message.rawHeaders[i]!, message.rawHeaders[i + 1]!);
      if ([204, 205, 304].includes(status)) { message.resume(); resolve(new Response(null, { status, headers })); }
      else resolve(new Response(Readable.toWeb(message) as ReadableStream<Uint8Array>, { status, headers }));
    });
    request.once('error', reject);
    request.end(init.body);
  });
};
function nonemptyHeader(value: unknown): string {
  if (typeof value !== 'string' || value.trim() !== value || !value || /[\r\n\0]/.test(value)) throw new TypeError('Missing or invalid credential/header');
  return value;
}
function jsonSnapshot(value: unknown): { parsed: unknown; bytes: string } {
  try {
    const bytes = JSON.stringify(value, (_key, item: unknown) => { if (typeof item === 'number' && !Number.isFinite(item)) throw Error(); return item; });
    if (bytes === undefined) throw Error();
    return { parsed: JSON.parse(bytes), bytes };
  } catch { throw new ProtocolError('Request body is not serializable JSON'); }
}
function rawJsonSnapshot(value: unknown): { parsed: unknown; bytes: Blob } {
  if (!(value instanceof Uint8Array)) throw new ProtocolError('Signed JSON callback requires exact raw Uint8Array bytes');
  const copy = Uint8Array.from(value);
  try { return { parsed: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(copy)), bytes: new Blob([copy]) }; }
  catch { throw new ProtocolError('Invalid raw JSON callback'); }
}
function multipartSnapshot(value: unknown): { parsed: Record<string, unknown>; bytes: FormData } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ProtocolError('Invalid multipart body');
  const parsed = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, Array.isArray(item) ? [...item] : item]));
  const bytes = new FormData();
  for (const [key, item] of Object.entries(parsed)) {
    if (item instanceof Blob) bytes.append(key, item);
    else if (Array.isArray(item) && item.length > 0 && item.every(part => part instanceof Blob)) for (const part of item) bytes.append(key + '[]', part);
    else if (item !== undefined && item !== null) bytes.append(key, typeof item === 'string' ? item : jsonSnapshot(item).bytes);
  }
  return { parsed, bytes };
}
export class ExtendedTransport {
  readonly #origin: string;
  readonly #auth: Auth;
  readonly #fetch: Fetch;
  readonly #timeout: number;
  #humanPending = 0;
  #exclusiveHuman = false;
  #csrfRefreshRequired = false;
  #expectedCsrf: string | undefined;
  constructor(options: ExtendedClientOptions, auth: Auth) {
    this.#origin = originFor(options, auth);
    if (auth.mode === 'human' && (auth.session?.origin !== this.#origin || typeof auth.session.cookie !== 'function' || typeof auth.session.csrfToken !== 'function' || typeof auth.session.acceptSetCookies !== 'function')) throw new TypeError('Session adapter must belong to this exact configured origin');
    this.#auth = auth;
    this.#fetch = options.fetch ?? (auth.mode === 'internal' || auth.mode === 'billing' ? directServiceFetch : globalThis.fetch);
    this.#timeout = options.requestTimeoutMs ?? 30_000;
    if (!Number.isFinite(this.#timeout) || this.#timeout <= 0) throw new RangeError('Invalid request timeout');
    if (auth.mode === 'internal' && (!nonemptyHeader(auth.serviceBearer) || auth.serviceBearer.startsWith('envai_sk_') || /\s/.test(auth.serviceBearer))) throw new TypeError('An internal service bearer distinct from project keys is required');
  }
  async request<T>(declared: ExtendedOperation, input: object, options: ExtendedRequestOptions): Promise<T> {
    const operation = registry.get(declared.id);
    if (!operation || operation.auth !== this.#auth.mode) throw new ProtocolError('Operation not available for this credential mode');
    if (this.#auth.mode === 'human' && projectPaidOnly.has(operation.id)) throw new LocalUnsupportedError('Paid image operations require a project API key; human sessions are not supported');
    const human = this.#auth.mode === 'human';
    const identityChange = human && identityChanges.has(operation.id);
    const csrfBootstrap = human && operation.id === 'getAuthCsrf';
    const exclusive = identityChange || csrfBootstrap;
    if (human && (this.#exclusiveHuman || exclusive && this.#humanPending > 0)) throw new ProtocolError('Session identity or CSRF refresh is already in progress');
    if (!options || Object.keys(options).some(key => key !== 'signal')) throw new TypeError('Extended requests do not accept arbitrary headers');
    options.signal?.throwIfAborted();
    const params = Object.fromEntries(Object.entries(input));
    const pathParams = operation.parameters.filter(p => p.in === 'path');
    let path = operation.path;
    for (const p of pathParams) {
      const value = params[p.name];
      if (typeof value !== 'string' && typeof value !== 'number' || value === '' || value === '.' || value === '..') throw new ProtocolError('Missing or invalid path parameter');
      path = path.replace(`{${p.name}}`, encodeURIComponent(String(value)));
    }
    const url = new URL((operation.origin ? '' : '/api/v1') + path, this.#origin);
    for (const p of operation.parameters.filter(p => p.in === 'query')) {
      const value = params[p.name];
      if (Array.isArray(value)) for (const item of value) url.searchParams.append(p.name, String(item));
      else if (value !== undefined) url.searchParams.set(p.name, String(value));
    }
    const context: SessionRequestContext = Object.freeze({ origin: url.origin, path: url.pathname });
    const headers = new Headers({ accept: operation.mode === 'binary' ? '*/*' : 'application/json' });
    for (const p of operation.parameters.filter(p => p.in === 'header')) {
      if (params[p.name] !== undefined) {
        if (this.#auth.mode === 'billing') throw new TypeError('Billing headers are provided only by the configured signer');
        if (p.name === 'X-Envai-Contract-Version') throw new TypeError('Contract version is selected by the extended client');
        if (/^(authorization|cookie|x-csrf-token|host)$/i.test(p.name)) throw new ProtocolError('Reserved request header');
        headers.set(p.name, nonemptyHeader(params[p.name]));
      }
    }
    const allowed = new Set(['body', ...operation.parameters.map(p => p.name)]);
    if (Object.keys(params).some(key => !allowed.has(key))) throw new ProtocolError('Unknown request parameter');
    let body: BodyInit | undefined;
    if (params.body !== undefined) {
      if (!operation.bodyMime) throw new ProtocolError('Operation does not accept a body');
      if (rawJson.has(operation.id)) { const snapshot = rawJsonSnapshot(params.body); params.body = snapshot.parsed; body = snapshot.bytes; }
      else if (operation.bodyMime === 'application/octet-stream') {
        if (!(params.body instanceof Blob)) throw new ProtocolError('Binary callback requires exact raw Blob');
        body = params.body;
      } else if (operation.bodyMime === 'multipart/form-data') { const snapshot = multipartSnapshot(params.body); params.body = snapshot.parsed; body = snapshot.bytes; }
      else { const snapshot = jsonSnapshot(params.body); params.body = snapshot.parsed; body = snapshot.bytes; }
      if (operation.bodyMime !== 'multipart/form-data') headers.set('content-type', operation.bodyMime);
      if (operation.id === 'testGenerateImage') { const files = (params.body as { files?: unknown }).files; if (!Array.isArray(files) || files.length < 1 || files.length > 4 || files.some(file => !(file instanceof Blob) || file.size > 10_240 * 1024)) throw new ProtocolError('Diagnostic images require 1..4 Blob files, each at most 10240 KiB'); }
    }
    validateHttpRequest(operation.id, params, 3);
    if (this.#auth.mode === 'human') {
      if (this.#auth.session.origin !== this.#origin) throw new ProtocolError('Session adapter origin changed');
      let cookie: string | undefined, csrf: string | undefined;
      try { cookie = this.#auth.session.cookie(context); csrf = this.#auth.session.csrfToken(context); } catch { throw new ProtocolError('Session credentials unavailable'); }
      if (cookie !== undefined) headers.set('cookie', nonemptyHeader(cookie));
      if (operation.session && !cookie) throw new TypeError('Human session cookie required');
      if (operation.method !== 'GET' && operation.method !== 'HEAD') {
        if (!cookie) throw new TypeError('Bootstrap the human session with getAuthCsrf first');
        if (this.#csrfRefreshRequired || this.#expectedCsrf !== undefined && csrf !== this.#expectedCsrf) throw new ProtocolError('Refresh and store the current CSRF token with getAuthCsrf before mutating');
        headers.set('X-CSRF-TOKEN', nonemptyHeader(csrf));
      }
      if ((keyManagement.has(operation.id) || projectCollections.has(operation.path) || ['getProjectUsage','getProjectLogs'].includes(operation.id)) && !headers.has('X-Envai-Project-Id')) throw new TypeError('Human project scope header required');
      if (/\/completions(?:\/|$)/.test(operation.path)) headers.set('X-Envai-Contract-Version', '3');
    } else if (this.#auth.mode === 'internal') headers.set('authorization', `Bearer ${this.#auth.serviceBearer}`);
    else if (this.#auth.mode === 'billing') {
      if (typeof body !== 'string' || Buffer.byteLength(body) > 131072 || url.search) throw new ProtocolError('Billing signature requires bounded exact JSON bytes without query');
      const digest = createHash('sha256').update(body).digest('hex');
      let proof: BillingSignature;
      try { proof = await this.#auth.sign(Object.freeze({ method: operation.method, path: url.pathname, bodySha256: digest })); }
      catch { throw new ProtocolError('Billing signing failed'); }
      if (!proof || typeof proof !== 'object') throw new ProtocolError('Invalid billing signature metadata');
      const { audience, timestamp, nonce, signature } = proof;
      if (audience !== 'envai-billing' || typeof timestamp !== 'string' || !/^\d{1,12}$/.test(timestamp) || Math.abs(Date.now()/1000 - Number(timestamp)) > 60 || typeof nonce !== 'string' || !/^[0-9a-f]{32}$/.test(nonce) || typeof signature !== 'string' || !/^[0-9a-f]{64}$/.test(signature)) throw new ProtocolError('Invalid billing signature metadata');
      headers.set(signedHeaders[0], audience); headers.set(signedHeaders[1], timestamp); headers.set(signedHeaders[2], nonce); headers.set(signedHeaders[3], signature);
    }
    validateHttpHeaders(operation.id, headers, 3);
    options.signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(this.#timeout);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    if (human) {
      this.#humanPending++;
      this.#exclusiveHuman = exclusive;
      if (identityChange) { this.#csrfRefreshRequired = true; this.#expectedCsrf = undefined; }
    }
    try {
      let response: Response;
      try { response = await this.#fetch(url, { method: operation.method, headers, body, signal, redirect: 'manual', cache: 'no-store', credentials: 'omit' }); }
      catch { options.signal?.throwIfAborted(); throw new TransportError(); }
      if (response.status >= 300 && response.status < 400) { await response.body?.cancel(); throw new ProtocolError('Redirect refused'); }
      if (human && [401, 419].includes(response.status)) { this.#csrfRefreshRequired = true; this.#expectedCsrf = undefined; }
      if (this.#auth.mode === 'human') {
        const cookies = response.headers.getSetCookie();
        if (cookies.length) { try { this.#auth.session.acceptSetCookies(Object.freeze(cookies), context); } catch { await response.body?.cancel(); throw new ProtocolError('Session cookie update failed'); } }
      }
      if (!response.ok) { await response.body?.cancel(); throw privateError(response.status); }
      if (/\/completions(?:\/|$)/.test(operation.path) && response.headers.get('X-Envai-Contract-Version') !== '3') { await response.body?.cancel(); throw new ProtocolError('Missing contract acknowledgment'); }
      if (operation.mode === 'binary' || operation.mode === 'stream' || operation.mode === 'empty') {
        validateHttpResponse(operation.id, response.status, undefined, 3);
        if (operation.mode === 'empty') { await response.body?.cancel(); return undefined as T; }
        return response as T;
      }
      let result: unknown;
      try { result = await response.json(); } catch { throw new ProtocolError('Invalid JSON response'); }
      validateHttpResponse(operation.id, response.status, result, 3);
      if (csrfBootstrap) {
        const token = (result as { data: { csrf_token: string } }).data.csrf_token;
        this.#expectedCsrf = nonemptyHeader(token);
        this.#csrfRefreshRequired = false;
      }
      return (operation.unwrap ? (result as { data: unknown }).data : result) as T;
    } finally {
      if (human) { this.#humanPending--; if (exclusive) this.#exclusiveHuman = false; }
    }
  }
}
export class HumanSessionClient extends GeneratedHumanSessionClient {
  constructor(options: HumanSessionOptions) { super(new ExtendedTransport(options, { mode: 'human', session: options.session })); }
}
export class PublicCallbackClient extends GeneratedPublicCallbackClient {
  constructor(options: ExtendedClientOptions) { super(new ExtendedTransport(options, { mode: 'callback' })); }
}
export class InternalServiceClient extends GeneratedInternalServiceClient {
  constructor(options: InternalServiceOptions) { super(new ExtendedTransport(options, { mode: 'internal', serviceBearer: options.serviceBearer, allowPrivateHttp: options.allowPrivateHttp })); }
}
export class BillingServiceClient extends GeneratedBillingServiceClient {
  constructor(options: BillingServiceOptions) { super(new ExtendedTransport(options, { mode: 'billing', sign: options.sign, allowPrivateHttp: options.allowPrivateHttp })); }
}
