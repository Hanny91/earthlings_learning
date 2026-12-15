// Organisation roles (002) and invite expiry (010).

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { actAs, addOrganisation, addTeam, connect, insertRow, type Db, type Team } from './db';

describe('organisations', () => {
  let db: Db;
  let team: Team;

  beforeAll(async () => {
    db = await connect();
  });

  afterAll(async () => {
    await db?.end();
  });

  beforeEach(async () => {
    await db.query('begin');
    team = await addTeam(db, 'Truro Rangers');
    return async () => {
      await db.query('rollback');
    };
  });

  async function orgIds(userId: string | null) {
    await actAs(db, userId);
    const { rows } = await db.query(
      `select app_private.my_org_ids() as all_orgs, app_private.my_managed_org_ids() as managed`,
    );
    return rows[0];
  }

  describe('roles', () => {
    it.each(['owner', 'admin'] as const)('counts an %s as managing the organisation', async (who) => {
      expect(await orgIds(team[who])).toEqual({ all_orgs: [team.orgId], managed: [team.orgId] });
    });

    it('counts an ordinary member as belonging, but not managing', async () => {
      expect(await orgIds(team.member)).toEqual({ all_orgs: [team.orgId], managed: [] });
    });

    it('gives someone outside every organisation empty lists', async () => {
      expect(await orgIds(team.outsider)).toEqual({ all_orgs: [], managed: [] });
    });

    it('gives signed-out visitors empty lists', async () => {
      expect(await orgIds(null)).toEqual({ all_orgs: [], managed: [] });
    });

    it('names organisations for anyone, including signed-out visitors', async () => {
      await actAs(db, null);
      const { rows } = await db.query(`select app_private.org_name($1) as name`, [team.orgId]);
      expect(rows[0].name).toBe('Truro Rangers');
    });
  });

  describe('invites', () => {
    it('has the 30-day trigger on Neon Auth’s invitation table', async () => {
      // Neon could drop it when it updates Neon Auth; this notices if it does.
      const { rows } = await db.query(
        `select tgname from pg_trigger
         where tgrelid = 'neon_auth.invitation'::regclass and not tgisinternal`,
      );
      expect(rows.map((r) => r.tgname)).toContain('extend_invite_expiry');
    });

    it('gives a new invite 30 days, whatever expiry Neon Auth sets', async () => {
      const orgId = await addOrganisation(db);
      const invite = await insertRow(db, 'neon_auth', 'invitation', {
        id: randomUUID(),
        organizationId: orgId,
        inviterId: team.owner,
        email: 'invitee@example.test',
        role: 'member',
        status: 'pending',
        // Neon Auth's own default.
        expiresAt: new Date(Date.now() + 48 * 3600_000),
      });
      const { rows } = await db.query(`select extract(epoch from ($1::timestamptz - now())) / 86400 as days`, [
        invite.expiresAt,
      ]);
      expect(Number(rows[0].days)).toBeCloseTo(30, 1);
    });
  });
});
