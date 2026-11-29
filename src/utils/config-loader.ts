import * as path from 'path';
import * as dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../../config/.env') });

const DEFAULTS = {
  baseUrl: 'https://blazedemo.com',
  timeout: 60000,
  stepDelay: 0,
} as const;

function readString(name: string, fallback: string): string {
  const raw = process.env[name];
  return raw !== undefined && raw.trim() !== '' ? raw.trim() : fallback;
}

function readNumber(name: string, fallback: number, isValid: (n: number) => boolean): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const parsed = Number(raw.trim());
  return Number.isFinite(parsed) && isValid(parsed) ? parsed : fallback;
}

export interface FrameworkConfig {
  readonly baseUrl: string;
  readonly timeout: number;
  readonly stepDelay: number;
}

export const config: FrameworkConfig = Object.freeze({
  baseUrl: readString('BASE_URL', DEFAULTS.baseUrl),
  timeout: readNumber('TIMEOUT', DEFAULTS.timeout, (n) => n > 0),
  stepDelay: readNumber('STEP_DELAY', DEFAULTS.stepDelay, (n) => n >= 0),
});
