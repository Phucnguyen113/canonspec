// Entry point of the realtime process (systemd `screen-spec-realtime`; `pnpm --filter web
// dev:realtime` in development). Reads REALTIME_PORT (default 3401), NEXTAUTH_URL,
// NEXT_PUBLIC_BASE_PATH and DATABASE_URL, from the environment or apps/web/.env.
// Relative imports only. Never logs DATABASE_URL, cookies or session tokens.
import path from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';
import { createRealtimeServer } from './app';

const DEFAULT_PORT = 3401;

function loadEnv(): void {
  // Variables already set (systemd EnvironmentFile, the shell) win: loadEnvFile never overrides.
  try {
    process.loadEnvFile(path.join(import.meta.dirname, '..', '.env'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

async function main(): Promise<void> {
  loadEnv();
  const nextAuthUrl = process.env.NEXTAUTH_URL;
  if (!nextAuthUrl) throw new Error('NEXTAUTH_URL is not set');
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is not set');
  const port = Number(process.env.REALTIME_PORT || DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('REALTIME_PORT must be a port number');

  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
  const server = await createRealtimeServer({
    port,
    db,
    nextAuthUrl,
    basePath: process.env.NEXT_PUBLIC_BASE_PATH,
    databaseUrl,
  });
  console.log(`[realtime] listening on 127.0.0.1:${server.port}`);

  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[realtime] ${signal}: closing connections`);
    await server.close();
    await db.$disconnect();
    process.exit(0);
  };
  const onSignal = (signal: string) =>
    stop(signal).catch((err: unknown) => {
      console.error('[realtime] shutdown failed:', err instanceof Error ? err.name : 'unknown error');
      process.exit(1);
    });
  process.on('SIGTERM', () => void onSignal('SIGTERM'));
  process.on('SIGINT', () => void onSignal('SIGINT'));
}

main().catch((err: unknown) => {
  console.error('[realtime] failed to start:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
