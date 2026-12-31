/** Tool PII metadata is separate from application data; server validates it. */
export type PIIMode = 'none' | 'optional' | 'required';
import type { ToolPIIPolicy } from './generated.js';
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
export function validatePIIPolicy(value: unknown): asserts value is ToolPIIPolicy {
  if (!object(value) || Object.keys(value).some(k => k !== 'input' && k !== 'output')) throw new TypeError('Invalid tool PII policy');
  for (const rules of Object.values(value)) {
    if (!object(rules) || Object.keys(rules).length>256) throw new TypeError('Invalid tool PII fields');
    for (const [path, mode] of Object.entries(rules))
      if (!/^\/(?:[^~]|~[01])*$/.test(path) || Buffer.byteLength(path,'utf8')>512 || path.split('/').length>33 || !['none', 'optional', 'required'].includes(String(mode)) || typeof mode !== 'string')
        throw new TypeError('Invalid tool PII rule');
  }
}
export class PIIToolOutput {
  constructor(readonly value: unknown, readonly piiFields: readonly string[] = []) {}
}
export function selectedPIIFields(value: PIIToolOutput, policy?: ToolPIIPolicy): string[] {
  const fields = [...value.piiFields];
  if (new Set(fields).size !== fields.length || fields.some(p => typeof p !== 'string' || !Object.hasOwn(policy?.output ?? {}, p) || policy?.output?.[p] !== 'optional'))
    throw new TypeError('Only declared optional output paths may be selected');
  return fields;
}
