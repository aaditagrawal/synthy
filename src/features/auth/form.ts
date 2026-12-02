/**
 * Pure login-form helpers (validation, server address handling). No React Native imports.
 * Address rules come from the api module's normalizeServerUrl so the form and the probe agree.
 */
import { normalizeServerUrl, serverLabel } from '@/api/authCore';

export interface LoginFields {
  server: string;
  username: string;
  password: string;
}

export type LoginFieldErrors = Partial<Record<keyof LoginFields, string>>;

/** Field-level validation before any network call. Returns null when the form can be submitted. */
export function validateLoginFields(fields: LoginFields): LoginFieldErrors | null {
  const errors: LoginFieldErrors = {};
  const server = normalizeServerUrl(fields.server);
  if (!server.ok) errors.server = server.error;
  if (!fields.username.trim()) errors.username = 'Enter your username.';
  if (!fields.password) errors.password = 'Enter your password.';
  return Object.keys(errors).length ? errors : null;
}

/** Short name used in error copy ("Unable to reach {name}."). */
export function serverDisplayName(input: string): string {
  const server = normalizeServerUrl(input);
  return server.ok ? serverLabel(server.url) : 'the server';
}

/**
 * The Navidrome web UI for a server address (opened for password resets and account requests).
 * Navidrome serves its UI under `/app/` below the base path.
 */
export function webUiUrl(input: string): string | null {
  const server = normalizeServerUrl(input);
  return server.ok ? `${server.url}/app/` : null;
}

/** Chip label for a saved server ("demo · demo.navidrome.org"). */
export function savedServerLabel(server: { baseUrl: string; username: string }): string {
  return `${server.username} · ${serverDisplayName(server.baseUrl)}`;
}
