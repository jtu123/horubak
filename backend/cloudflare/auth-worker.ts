import { DurableObject } from 'cloudflare:workers';
import { httpServerHandler } from 'cloudflare:node';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { DATABASE_SCHEMA, migrateDatabase } from '../src/database-contract.js';
import type { Database, SqlValue } from '../src/database-contract.js';
import { createApp } from '../src/server.js';
import { configureSocialProviders } from '../src/social-providers.js';
import { PROJECT_PURGE_INTERVAL_MS, purgeArchivedProjects, retentionDays } from '../src/project-purge.js';

interface Env {
  APP_ORIGIN: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  ANALYSIS_BASE_URL?: string;
  ANALYSIS_SERVICE_TOKEN?: string;
  FULL_TRACKING_ENABLED?: string;
  PROJECT_RETENTION_DAYS?: string;
  AUTH_STORE: DurableObjectNamespace<HorubakAuthStore>;
}

function cloudDatabase(storage: DurableObjectStorage): Database {
  const db: Database = {
    prepare(sql) {
      const rows = (values: SqlValue[]) => storage.sql.exec(sql, ...values);
      return {
        get: (...values) => rows(values).toArray()[0],
        all: (...values) => rows(values).toArray(),
        run: (...values) => { rows(values).toArray(); },
      };
    },
    transaction: run => storage.transactionSync(run),
  };
  migrateDatabase(db);
  storage.sql.exec(DATABASE_SCHEMA);
  return db;
}

export class HorubakAuthStore extends DurableObject<Env> {
  private readonly ready: Promise<ReturnType<typeof httpServerHandler>>;
  private database?: Database;

  constructor(state: DurableObjectState, env: Env) {
    super(state, env);
    this.ready = state.blockConcurrencyWhile(async () => {
      const database = cloudDatabase(state.storage);
      this.database = database;
      // 삭제된 프로젝트의 영구 정리는 알람으로 주기 실행한다(로컬 파일은 없고 AI 저장소와 DB만 정리).
      if (retentionDays(env.PROJECT_RETENTION_DAYS) > 0 && await state.storage.getAlarm() === null) await state.storage.setAlarm(Date.now() + 60_000);
      const app = await createApp(database, {
        origin: env.APP_ORIGIN,
        secureCookies: new URL(env.APP_ORIGIN).protocol === 'https:',
        trustProxy: true,
        analysis: { baseUrl: env.ANALYSIS_BASE_URL, serviceToken: env.ANALYSIS_SERVICE_TOKEN, fullTrackingEnabled: env.FULL_TRACKING_ENABLED === '1' },
        socialProviders: configureSocialProviders(env.APP_ORIGIN, new URL(env.APP_ORIGIN).protocol === 'https:', {
          GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET: env.GOOGLE_CLIENT_SECRET,
        }),
      });
      return httpServerHandler(createServer(app));
    });
  }

  async fetch(request: Request) {
    const handler = await this.ready;
    return handler.fetch(request);
  }

  async alarm() {
    await this.ready;
    const days = retentionDays(this.env.PROJECT_RETENTION_DAYS);
    if (days <= 0 || !this.database) return;
    try {
      await purgeArchivedProjects(this.database, { retentionDays: days, analysis: this.analysis() });
    } finally {
      await this.ctx.storage.setAlarm(Date.now() + PROJECT_PURGE_INTERVAL_MS);
    }
  }

  private analysis() {
    return { baseUrl: this.env.ANALYSIS_BASE_URL, serviceToken: this.env.ANALYSIS_SERVICE_TOKEN, fullTrackingEnabled: this.env.FULL_TRACKING_ENABLED === '1' };
  }
}

export default {
  fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    if (url.origin !== env.APP_ORIGIN || !url.pathname.startsWith('/api/')) {
      return new Response(null, { status: 404 });
    }
    const headers = new Headers(request.headers);
    // Only trust the visitor IP supplied by Cloudflare at the Pages boundary.
    const visitorIp = headers.get('cf-connecting-ip');
    headers.delete('x-forwarded-for');
    if (visitorIp && isIP(visitorIp)) headers.set('x-forwarded-for', visitorIp);
    const store = env.AUTH_STORE.getByName('horubak');
    return store.fetch(new Request(request, { headers }));
  },
};
