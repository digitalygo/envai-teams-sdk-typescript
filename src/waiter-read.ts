/**
 * Authorization for the waiter-only raw detached-task read. This module is internal: the package
 * entry point never re-exports it, so no public options object can carry the token that selects
 * the raw read and a caller cannot forge a symbol it was never given.
 */
export type WaiterTaskReadCapability = 'independent_jobs' | 'delegated_job_lifecycle';
export const waiterTaskReadToken: unique symbol = Symbol('envai.waiterTaskRead');

/** Shared by capability and snapshot GETs, including transport retries. */
export const assertWaiterLive: unique symbol = Symbol('envai.assertWaiterLive');
