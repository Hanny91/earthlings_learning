// The probe: checks the three things every other database test depends on,
// and prints what it finds so a failure says what to change. Run it first,
// on its own: npm run test:db -- probe
//
// 1. The owner can act as the Data API roles (anonymous, authenticated).
// 2. auth.user_id() returns the ID set in request.jwt.claims.
// 3. The owner can add users, organisations, members and invites to neon_auth.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  actAs,
  addMember,
  addOrganisation,
  addUser,
  connect,
  insertRow,
  requiredColumns,
  rolledBack,
  type Db,
} from './db';

describe('probe', () => {
  let db: Db;

  beforeAll(async () => {
    db = await connect();
  });

  afterAll(async () => {
    await db?.end();
  });

  it('connects to the dev branch', async () => {
    const { rows } = await db.query(`select current_user as "user", current_database() as database`);
    console.log('Connected as', rows[0].user, 'to database', rows[0].database);
  });

  describe('1. acting as the Data API roles', () => {
    it('finds the anonymous and authenticated roles', async () => {
      const { rows } = await db.query(
        `select rolname from pg_roles where rolname in ('anonymous', 'authenticated') order by rolname`,
      );
      expect(rows.map((r) => r.rolname)).toEqual(['anonymous', 'authenticated']);
    });

    it.each(['authenticated', 'anonymous'])('can switch to %s', async (role) => {
      await rolledBack(db, async () => {
        await db.query(`set local role ${role}`);
        const { rows } = await db.query('select current_user as "user"');
        expect(rows[0].user).toBe(role);
      });
    });
  });

  describe('2. setting the caller’s ID', () => {
    it('shows how auth.user_id() reads the caller', async () => {
      // Printed for reference: this is what decides how actAs() must work.
      const { rows } = await db.query(
        `select p.proname, pg_get_function_result(p.oid) as returns,
                case when p.proname = 'user_id' then pg_get_functiondef(p.oid) end as definition
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'auth'
         order by p.proname`,
      );
      console.log('Functions in the auth schema:', rows.map((r) => `${r.proname} → ${r.returns}`).join(', '));
      const userId = rows.find((r) => r.proname === 'user_id');
      expect(userId, 'auth.user_id() should exist').toBeDefined();
      console.log('auth.user_id():\n' + userId!.definition);
    });

    it('returns the ID from request.jwt.claims, as the owner and as authenticated', async () => {
      const id = randomUUID();
      await rolledBack(db, async () => {
        await db.query(`select set_config('request.jwt.claims', $1, true)`, [
          JSON.stringify({ sub: id, role: 'authenticated' }),
        ]);
        const asOwner = await db.query('select auth.user_id() as id');
        expect(asOwner.rows[0].id, 'auth.user_id() as the owner').toBe(id);

        await db.query('set local role authenticated');
        const asCaller = await db.query('select app_private.current_user_id() as id');
        expect(asCaller.rows[0].id, 'app_private.current_user_id() as authenticated').toBe(id);
      });
    });

    it('returns null for anonymous', async () => {
      await rolledBack(db, async () => {
        await actAs(db, null);
        const { rows } = await db.query('select app_private.current_user_id() as id');
        expect(rows[0].id).toBeNull();
      });
    });
  });

  describe('3. adding Neon Auth fixtures', () => {
    it('lists the columns each table needs', async () => {
      for (const table of ['user', 'organization', 'member', 'invitation']) {
        const columns = await requiredColumns(db, 'neon_auth', table);
        console.log(`neon_auth.${table} needs:`, columns.map((c) => `${c.name} (${c.type})`).join(', ') || 'nothing');
      }
    });

    it('can add a user, an organisation and a membership that the security helpers see', async () => {
      await rolledBack(db, async () => {
        const userId = await addUser(db);
        const orgId = await addOrganisation(db, 'Probe Rangers');
        await addMember(db, orgId, userId, 'owner');

        await actAs(db, userId);
        const { rows } = await db.query(
          `select app_private.my_org_ids() as orgs, app_private.my_managed_org_ids() as managed,
                  app_private.org_name($1) as name`,
          [orgId],
        );
        expect(rows[0]).toEqual({ orgs: [orgId], managed: [orgId], name: 'Probe Rangers' });
      });
    });

    it('can add an invite', async () => {
      // organisations.test.ts checks the 30-day expiry.
      await rolledBack(db, async () => {
        const userId = await addUser(db);
        const orgId = await addOrganisation(db);
        await addMember(db, orgId, userId, 'owner');
        const invite = await insertRow(db, 'neon_auth', 'invitation', {
          id: randomUUID(),
          organizationId: orgId,
          inviterId: userId,
          email: 'invitee@example.test',
          role: 'member',
          status: 'pending',
          expiresAt: new Date(Date.now() + 48 * 3600_000),
        });
        expect(invite.status).toBe('pending');
      });
    });
  });
});

