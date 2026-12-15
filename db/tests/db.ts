// Shared helpers for the database tests. They connect to the Neon "dev"
// branch as its owner, then act as a Data API user inside a transaction that
// is always rolled back, so nothing is left behind. See tests.md.

import { randomUUID } from 'node:crypto';
import pg from 'pg';

// vitest.db.config.ts refuses to run without it.
const url = process.env.DEV_DATABASE_URL;

export type Db = pg.Client;

/**
 * A connection that has already called auth.user_id() once, as the owner, so
 * Neon's pg_session_jwt library is loaded before any test acts as a user.
 *
 * Without this, the first lookup on a new connection, if it happens inside a
 * SECURITY DEFINER helper (all of app_private's are), loses the caller's ID
 * (see neon#12988 and "the caller's ID on a fresh connection" in
 * pins.test.ts). Warming up keeps that known problem out of every other test,
 * so they check the security rules themselves.
 */
export async function connect(): Promise<Db> {
  const client = await connectCold();
  await client.query('select auth.user_id()');
  return client;
}

/** A brand-new connection with nothing loaded, as the Data API's would be. */
export async function connectCold(): Promise<Db> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  return client;
}

/** Runs fn in a transaction that is rolled back afterwards, whatever happens. */
export async function rolledBack<T>(db: Db, fn: () => Promise<T>): Promise<T> {
  await db.query('begin');
  try {
    return await fn();
  } finally {
    await db.query('rollback');
  }
}

/**
 * Acts as a Data API caller for the rest of the transaction: `authenticated`
 * with the given user ID, or `anonymous` for null.
 *
 * ASSUMPTION (the probe checks it): Neon's auth.user_id() reads the caller's ID
 * from the request.jwt.claims setting, as PostgREST sets it.
 */
export async function actAs(db: Db, userId: string | null): Promise<void> {
  const role = userId ? 'authenticated' : 'anonymous';
  const claims = userId ? { sub: userId, role } : { role };
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
  await db.query(`set local role ${role}`);
}

/** Back to the owner role, e.g. to add more fixtures part-way through a test. */
export async function actAsOwner(db: Db): Promise<void> {
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', '', true)`);
}

interface Column {
  name: string;
  type: string;
}

/** Columns that must be given a value: not null and no default. */
export async function requiredColumns(db: Db, schema: string, table: string): Promise<Column[]> {
  const { rows } = await db.query<Column>(
    `select column_name as name, data_type as type
     from information_schema.columns
     where table_schema = $1 and table_name = $2
       and is_nullable = 'NO' and column_default is null and is_identity = 'NO'
     order by ordinal_position`,
    [schema, table],
  );
  return rows;
}

function placeholder(type: string): unknown {
  if (type === 'uuid') return randomUUID();
  if (type === 'boolean') return false;
  if (type.startsWith('timestamp') || type === 'date') return new Date();
  if (['integer', 'bigint', 'smallint', 'numeric', 'double precision', 'real'].includes(type)) return 0;
  if (type === 'jsonb' || type === 'json') return '{}';
  return `test-${randomUUID().slice(0, 8)}`;
}

/**
 * Inserts a row, filling any required column not in `values` with a
 * placeholder of the right type. Neon Auth's tables are Better Auth's, and
 * their exact columns aren't confirmed, so fixtures name only the columns the
 * app relies on and let this fill the rest. Returns the inserted row.
 */
export async function insertRow(
  db: Db,
  schema: string,
  table: string,
  values: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const row = { ...values };
  for (const column of await requiredColumns(db, schema, table)) {
    if (!(column.name in row)) row[column.name] = placeholder(column.type);
  }
  const names = Object.keys(row);
  const { rows } = await db.query(
    `insert into ${schema}.${pg.escapeIdentifier(table)} (${names.map((n) => pg.escapeIdentifier(n)).join(', ')})
     values (${names.map((_, i) => `$${i + 1}`).join(', ')})
     returning *`,
    Object.values(row),
  );
  return rows[0];
}

/** A Neon Auth user. Returns their ID. */
export async function addUser(db: Db, name = 'Test User'): Promise<string> {
  const id = randomUUID();
  await insertRow(db, 'neon_auth', 'user', { id, name, email: `${id.slice(0, 8)}@example.test` });
  return id;
}

/** A Neon Auth organisation. Returns its ID. */
export async function addOrganisation(db: Db, name = 'Test Organisation'): Promise<string> {
  const id = randomUUID();
  await insertRow(db, 'neon_auth', 'organization', { id, name, slug: `test-${id.slice(0, 8)}` });
  return id;
}

export async function addMember(db: Db, organisationId: string, userId: string, role: 'owner' | 'admin' | 'member') {
  await insertRow(db, 'neon_auth', 'member', { id: randomUUID(), organizationId: organisationId, userId, role });
}

/** An organisation with one user in each role, plus an outsider who belongs to none. */
export interface Team {
  orgId: string;
  owner: string;
  admin: string;
  member: string;
  outsider: string;
}

export async function addTeam(db: Db, name = 'Test Rangers'): Promise<Team> {
  const orgId = await addOrganisation(db, name);
  const team = {
    orgId,
    owner: await addUser(db, 'Olive Owner'),
    admin: await addUser(db, 'Adam Admin'),
    member: await addUser(db, 'Mo Member'),
    outsider: await addUser(db, 'Otto Outsider'),
  };
  await addMember(db, orgId, team.owner, 'owner');
  await addMember(db, orgId, team.admin, 'admin');
  await addMember(db, orgId, team.member, 'member');
  return team;
}

/**
 * Where test pins and photos go: a patch of sea off West Africa, far from any
 * real survey, so the real pins on the dev branch never show up in results.
 */
export const TEST_BOX = { minLng: 0, minLat: 0, maxLng: 1, maxLat: 1 };

/** pins_in_bbox / map_images_in_bbox over the test box. */
export const IN_TEST_BOX = `(${TEST_BOX.minLng}, ${TEST_BOX.minLat}, ${TEST_BOX.maxLng}, ${TEST_BOX.maxLat})`;

interface PinFixture {
  createdBy: string;
  organisationId?: string | null;
  visibility?: 'public' | 'org_only';
  title?: string;
}

/** Adds a pin as the owner role, bypassing the security rules. Returns its ID. */
export async function addPin(db: Db, pin: PinFixture): Promise<number> {
  const { rows } = await db.query(
    `insert into public.pins (created_by, organisation_id, visibility, geom, title)
     values ($1, $2, $3, 'SRID=4326;POINT(0.5 0.5)', $4)
     returning id`,
    [pin.createdBy, pin.organisationId ?? null, pin.visibility ?? 'public', pin.title ?? 'Test pin'],
  );
  return Number(rows[0].id);
}

export interface Attempt {
  rows: Record<string, unknown>[];
  rowCount: number;
  /** The database error, or undefined if the query worked. */
  error?: pg.DatabaseError;
}

/**
 * Runs a query that may fail without spoiling the rest of the transaction: a
 * failed statement normally aborts it, so this wraps the query in a savepoint.
 */
export async function attempt(db: Db, sql: string, params: unknown[] = []): Promise<Attempt> {
  await db.query('savepoint attempt');
  try {
    const result = await db.query(sql, params);
    await db.query('release savepoint attempt');
    return { rows: result.rows, rowCount: result.rowCount ?? 0 };
  } catch (error) {
    await db.query('rollback to savepoint attempt');
    if (error instanceof pg.DatabaseError) return { rows: [], rowCount: 0, error };
    throw error;
  }
}

/** Base64 of a fake JPEG: the JPEG start bytes the table checks for, then filler. */
export function fakeJpegBase64(bytes = 200): string {
  const data = Buffer.alloc(bytes, 0x42);
  data.set([0xff, 0xd8, 0xff, 0xe0]);
  return data.toString('base64');
}
