// The embedded database's name, role and address, without loading the database stack: `backup`
// derives the URL of a running server's Postgres from server.json (pgPort, dbPassword).
export const DB_NAME = 'screenspec';
export const DB_USER = 'screenspec';

/** The URL of the embedded Postgres on this port, as startPostgres returns it. */
export function embeddedDatabaseUrl(port, password) {
  return `postgresql://${DB_USER}:${encodeURIComponent(password)}@127.0.0.1:${port}/${DB_NAME}`;
}
