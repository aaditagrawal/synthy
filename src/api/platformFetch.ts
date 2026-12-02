/** Browser/Bun fetch enforces redirect mode. Native resolves platformFetch.native.ts. */
export const platformFetch: typeof fetch = globalThis.fetch.bind(globalThis);
