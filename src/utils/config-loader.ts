import * as path from 'path';
import * as dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../../config/.env') });

const DEFAULT_BASE_URL = 'https://blazedemo.com';
const DEFAULT_TIMEOUT = 60000;
const DEFAULT_STEP_DELAY = 0;

function parseNumber(raw: string | undefined, fallback: number, isValid: (n: number) => boolean): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && isValid(value) ? value : fallback;
}

function parseString(raw: string | undefined, fallback: string): string {
  return raw === undefined || raw.trim() === '' ? fallback : raw.trim();
}

export interface FrameworkConfig {
  baseUrl: string;
  timeout: number;
  stepDelay: number;
}

export const config: FrameworkConfig = {
  baseUrl: parseString(process.env.BASE_URL, DEFAULT_BASE_URL),
  timeout: parseNumber(process.env.TIMEOUT, DEFAULT_TIMEOUT, (n) => n > 0),
  stepDelay: parseNumber(process.env.STEP_DELAY, DEFAULT_STEP_DELAY, (n) => n >= 0),
};
