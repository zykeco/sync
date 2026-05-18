import 'dotenv/config';

export interface Env {
  port: number;
  databaseUrl: string;
  readSecret: string;
  writeSecret: string;
}

export function loadEnv(): Env {
  const port = Number(process.env.PORT ?? 3000);
  const databaseUrl = process.env.DATABASE_URL ?? 'file:./data/sync.db';
  const readSecret = required('READ_SECRET');
  const writeSecret = required('WRITE_SECRET');
  return { port, databaseUrl, readSecret, writeSecret };
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return value;
}
