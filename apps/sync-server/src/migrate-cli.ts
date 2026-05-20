#!/usr/bin/env node
import 'dotenv/config';
import { createDb } from './db/client.js';
import { runMigrations } from './db/migrate.js';

const databaseUrl = process.env.DATABASE_URL ?? 'file:./data/sync.db';
const db = createDb(databaseUrl);
await runMigrations(db);
console.info(`zyke-sync: migrations applied to ${databaseUrl}`);
