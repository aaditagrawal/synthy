import * as Application from 'expo-application';
import { Platform } from 'react-native';

import { kv } from '@/state/storage';

import { errorReport, readErrorReports, type ErrorReport } from './diagnosticsModel';

const KEY = 'beatly.diagnostics.errors.v1';
let installed = false;

export function recordError(error: unknown, kind: ErrorReport['kind'], fatal = false): void {
  try {
    const report = errorReport(error, kind, fatal, new Date().toISOString());
    const reports = readErrorReports(kv.getSync(KEY));
    const previous = reports.at(-1);
    if (previous?.stack === report.stack && previous.message === report.message && previous.at.slice(0, 16) === report.at.slice(0, 16)) return;
    kv.setSync(KEY, JSON.stringify([...reports, report].slice(-10)));
  } catch { /* Recording must never interfere with error recovery. */ }
}

/** Retain the existing native handler after saving a small, local JavaScript error report. */
export function installErrorReporting(): void {
  if (installed || typeof ErrorUtils === 'undefined') return;
  installed = true;
  const previous = ErrorUtils.getGlobalHandler();
  ErrorUtils.setGlobalHandler((error, fatal) => {
    recordError(error, 'javascript', fatal === true);
    previous(error, fatal);
  });
}

export function diagnosticsText(): string {
  return JSON.stringify({
    version: Application.nativeApplicationVersion,
    build: Application.nativeBuildVersion,
    platform: Platform.OS,
    os: Platform.Version,
    errors: readErrorReports(kv.getSync(KEY)),
  }, null, 2);
}

export function clearErrorReports(): void { kv.removeSync(KEY); }
