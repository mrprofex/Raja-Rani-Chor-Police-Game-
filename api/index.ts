import app from '../server/neonApi.js';

/**
 * Vercel Node.js Serverless Function entry point for all `/api/*` routes.
 * Routes through Express backed exclusively by Neon PostgreSQL + Drizzle ORM.
 */
export default app;
