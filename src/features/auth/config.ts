import Constants from 'expo-constants';

export interface DemoServer {
  url: string;
  username: string;
  password: string;
}

interface AuthExtra {
  defaultServerUrl: string;
  demoServer: DemoServer | null;
}

function readExtra(): AuthExtra {
  const extra = (Constants.expoConfig?.extra ?? {}) as Record<string, unknown>;
  const defaultServerUrl = typeof extra.defaultServerUrl === 'string' ? extra.defaultServerUrl : '';
  const demo = extra.demoServer as Partial<DemoServer> | undefined;
  const demoServer =
    demo && typeof demo.url === 'string' && typeof demo.username === 'string' && typeof demo.password === 'string'
      ? { url: demo.url, username: demo.username, password: demo.password }
      : null;
  return { defaultServerUrl, demoServer };
}

/** Build-time auth configuration from app.config.ts `extra`. */
export const authConfig: AuthExtra = readExtra();

/** Route params accepted by /(auth)/login (pure parsing lives in loginParams.ts). */
export type { LoginMode } from './loginParams';
