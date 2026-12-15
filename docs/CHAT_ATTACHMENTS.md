# Chat attachments

This unreleased feature requires a matching backend advertising `chat_attachments` for attachment mutations and messages containing attachment IDs, plus `chat_attachment_originals` before any native multipart upload. Contract-3 capabilities may advertise these names as a homogeneous positive string list or as a strict boolean map with exact `true` values. The SDK checks them before mutation and never falls back to sending the text alone or converting originals through OCR.

Upload one immutable original with an upload idempotency key, poll its readiness, then send ordered attachment IDs with a separate stable message idempotency key. A message acknowledgment must contain those same IDs. Native originals become ready without conversion: `conversion.status` is `not_required` and `derived` is null. Pending or failed selected files block the whole turn; explicitly retry a permitted legacy conversion or remove that file before sending. Native retries return `409 attachment_retry_not_permitted` and the SDK does not resubmit them. Successful legacy conversions are reused. Poll timeouts cancel only the local wait. Mutations are never automatically retried, even with a key: reconcile an uncertain response before explicitly replaying the same payload/key.

Native chat uploads accept `.md`, `.txt`, `.csv`, `.pdf`, `.mp3`, and `.mp4`, retain originals without OCR, transcription, or document conversion, and deliver them as model-native content parts. New native uploads reject `.xlsx` and `.docx`, while existing legacy converted records for `.md`, `.txt`, `.csv`, `.xlsx`, `.pdf`, `.docx`, `.mp3`, and `.mp4` remain usable. In the legacy conversion path, PDF/DOCX used Mistral OCR, MP3 and the mixed audio tracks of MP4 used direct ElevenLabs Scribe without analyzing MP4 visual frames, workbook conversion did not execute formulas, and converted text had no model-specific multimodal routing. There is no automatic Wiki indexing, guaranteed Office editing/export, or automatic mounting of original files in tools.

For legacy conversions, the complete textual projection must fit the server and model context budgets; oversized input fails explicitly and the converted attachment stays available. No silent truncation occurs. Originals and derivatives remain private and scoped to the owning user, workspace and chat. Forked/restored text does not grant access to originals. Status/list/download/retry/delete are separate operations. Download selects `kind=original` or `kind=derived`.

Draft retention defaults to 24 hours; accepted attachments and input snapshots default to 14 days. Idempotent replay is guaranteed while the retained input snapshot exists. Withdrawal blocks new reads immediately; physical cleanup may wait for live conversion leases. Deletion does not erase already accepted conversation content.

Conversion cost is exposed in the attachment's `usage_cost`; inference is attributed to the turn. Missing tariffs and uncertain outcomes stay pending with null totals. An explicit conversion retry creates a linked accounting cycle, preserving previous cost evidence. Wiki file outcomes may now include `deferred` for infrastructure failures; applications should display that outcome without describing the original document as defective.

```ts
import { EnvaiClient, uploadAttachmentFile, waitForAttachment } from '@digitalygo/envai-client';

const client = new EnvaiClient({ baseUrl, apiKey });
const uploaded = await uploadAttachmentFile(client, workspaceId, chatId, './invoice.pdf', 'upload-invoice-1');
const ready = await waitForAttachment(client, workspaceId, chatId, uploaded.attachment_id, { timeoutMs: 600_000, signal });
if (ready.lifecycle !== 'ready' || !['completed', 'not_required'].includes(ready.conversion.status)) throw new Error('Resolve or remove the failed attachment before sending');
const result = await client.sendAndWait(chatId, { message: 'Summarize the invoice.', attachment_ids: [ready.attachment_id] }, { idempotencyKey: 'message-invoice-1', signal });
```

The multipart upload body accepts one optional `mode` part with the pinned contract values `native` and
`protected_text`; omitting it is the native default and an explicit `native` is byte-equivalent in outcome.
Any other value is refused before the request. `protected_text` is deprecated and digital-PDF only: a
protected answer adds the optional response field `mode: "protected_text"` and reports `conversion.status`
`completed`, which is bounded local PDF validation and never OCR or analysis. A native answer omits `mode`
and stays `not_required`. A disabled protected-text capability answers `426 chat_attachments_unavailable`
and a non-PDF protected upload answers `422 protected_text_requires_pdf`; both are surfaced as API errors and
the upload is never replayed with another mode. Protected OCR and direct-text attachments are turn-level
requirements, not upload modes: a protected attachment is only usable on an `anonymize: true` turn.

An explicit `mode: "protected_text"` upload is sent only when the advertisement also carries
`chat_attachment_protected_text`; without it the SDK refuses after negotiation and no multipart POST is sent.
The capability alone is not enough, because an older control plane ignores the `mode` field: the upload is
confirmed only when the answer echoes exactly `mode: "protected_text"` on the uploaded resource. A missing,
different or malformed echo is an unconfirmed mutation that is never retried and never downgraded to a native
upload. Omitting `mode` and an explicit `native` keep the native behavior and are unchanged.

An `anonymize: true` turn that carries attachment IDs is admitted only when the advertisement carries
`chat_attachments` and `pii_anonymization` plus a protected attachment resolver for turns
(`chat_attachment_protected_text`, `chat_attachment_ocr_pii` or `chat_attachment_direct_text_pii`). Without
one the SDK refuses the turn after negotiation and never sends it unprotected. The acceptance must be HTTP
202, must confirm `anonymize: true` and must echo the same attachment IDs; anything else is an uncertain
mutation that is never retried or downgraded.

Low-level methods are grouped under `client.attachments`: `upload`, `list`, `get`, `retry`, `delete`, `download`. `sendChatMessage` takes `idempotencyKey`; stream helpers take it in `TurnOptions`. Keep keys stable across deliberate network recovery. `waitForAttachment` accepts bounded polling and an `AbortSignal`, returns `not_required` only once the lifecycle is `ready`, and returns terminal failure for explicit handling.

See the matching backend [attachment guide](https://github.com/digitalygo/envai-teams/blob/7192fc05ebec817bddc705186c8f195cc0dc5ec5/docs/guides/chat-attachments.md) for limits, operator settings, and retention. Publishing this SDK does not deploy the backend.

With a stable message key, turn helpers retain the initial replay until the acknowledgment identifies the accepted turn. A previously completed turn can therefore finish from retained events without another inference call. The pre-send replay buffer is limited to 16 MiB; exceeding it fails before submitting the message. Resume a known turn with its event cursor when the retained stream is larger or a replay gap is reported.
