import { CompatibilityError, validateHttpRequest } from './contract.js';
import { ProtocolError } from './errors.js';

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** Validate the exact submitted JSON rather than mutable application inputs. */
export function prepareMessagePrivacy(wire: string | undefined, requested: unknown, params: Record<string, unknown>): boolean {
  const submitted = wire === undefined ? undefined : object(JSON.parse(wire));
  if (object(requested)?.anonymize === true && submitted?.anonymize !== true) {
    throw new ProtocolError('Message serialization did not preserve the privacy request');
  }
  if (!submitted || (!Object.hasOwn(submitted, 'anonymize') && !Object.hasOwn(submitted, 'dictionary'))) return false;
  try {
    validateHttpRequest('sendChatMessage', { ...params, body: submitted }, 3);
  } catch {
    // AJV can include placeholder names; do not retain validation details or raw bodies here.
    throw new ProtocolError('Invalid message privacy options');
  }
  const enabled = submitted.anonymize === true;
  if (Object.hasOwn(submitted, 'dictionary')) {
    const values = Object.values(object(submitted.dictionary)!);
    if (values.length > 0 && !enabled) throw new ProtocolError('A nonempty dictionary requires anonymize: true');
    let runes = 0;
    for (const value of values) {
      for (const _ of value as string) if (++runes > 1_048_576) throw new ProtocolError('Message dictionary exceeds the aggregate size limit');
    }
  }
  if (enabled && Array.isArray(submitted.attachment_ids) && submitted.attachment_ids.length) {
    throw new ProtocolError('Anonymized turns do not support native original attachments');
  }
  return enabled;
}

export function assertPrivacyAcceptance(status: number, value: unknown): void {
  if (status !== 202 || object(value)?.anonymize !== true) {
    throw new CompatibilityError('Message acceptance did not confirm protection; mutation outcome may be unknown');
  }
}

export function assertDictionaryScope(value: unknown, params: Record<string, unknown>): void {
  const result = object(value);
  if (!result || result.chat_id !== params.chat_id ||
      (params.turn_id === undefined ? 'turn_id' in result : result.turn_id !== params.turn_id)) {
    throw new ProtocolError('Dictionary response does not match the requested scope');
  }
}
