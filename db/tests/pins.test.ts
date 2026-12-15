// Pins: who sees, adds, edits and deletes them (003/007), the rate limit
// (004), pins_in_bbox (011) and how the security rules are evaluated.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  actAs,
  actAsOwner,
  addMember,
  addPin,
  addTeam,
  addUser,
  attempt,
  connect,
  IN_TEST_BOX,
  type Db,
  type Team,
} from './db';

describe('pins', () => {
  let db: Db;
  let team: Team;
  let pins: { publicPin: number; orgPin: number; outsiderPrivate: number };

  beforeAll(async () => {
    db = await connect();
  });

  afterAll(async () => {
    await db?.end();
  });

  // Every test starts a fresh transaction with the same fixtures, and rolls it back.
  beforeEach(async () => {
    await db.query('begin');
    team = await addTeam(db);
    // An organisation the outsider created a pin in, then left.
    const otherOrg = (await addTeam(db, 'Other Rangers')).orgId;
    pins = {
      publicPin: await addPin(db, { createdBy: team.member, title: 'Public' }),
      orgPin: await addPin(db, { createdBy: team.member, organisationId: team.orgId, visibility: 'org_only', title: 'Org only' }),
      outsiderPrivate: await addPin(db, {
        createdBy: team.outsider,
        organisationId: otherOrg,
        visibility: 'org_only',
        title: 'Outsider’s other org',
      }),
    };
    return async () => {
      await db.query('rollback');
    };
  });

  async function visibleTitles(): Promise<string[]> {
    const { rows } = await db.query(`select title from public.pins_in_bbox${IN_TEST_BOX} order by title`);
    return rows.map((r) => r.title);
  }

  describe('seeing pins', () => {
    it('shows signed-out visitors public pins only', async () => {
      await actAs(db, null);
      expect(await visibleTitles()).toEqual(['Public']);
    });

    it('shows members their organisation’s org-only pins too', async () => {
      await actAs(db, team.owner);
      expect(await visibleTitles()).toEqual(['Org only', 'Public']);
    });

    it('hides org-only pins from people outside the organisation', async () => {
      await actAs(db, team.admin);
      expect(await visibleTitles()).not.toContain('Outsider’s other org');
    });

    it('always shows creators their own pins, even in an organisation they’ve left', async () => {
      await actAs(db, team.outsider);
      expect(await visibleTitles()).toContain('Outsider’s other org');
    });
  });

  describe('pins_in_bbox', () => {
    it('names each pin’s creator', async () => {
      await actAs(db, null);
      const { rows } = await db.query(`select created_by_name, created_by_email from public.pins_in_bbox${IN_TEST_BOX}`);
      expect(rows[0].created_by_name).toBe('Mo Member');
      expect(rows[0].created_by_email).toMatch(/@example\.test$/);
    });

    it('returns no name or email when the creator matches no account', async () => {
      await addPin(db, { createdBy: 'no-such-user', title: 'Orphan' });
      await actAs(db, null);
      const { rows } = await db.query(
        `select created_by_name, created_by_email from public.pins_in_bbox${IN_TEST_BOX} where title = 'Orphan'`,
      );
      expect(rows[0]).toEqual({ created_by_name: null, created_by_email: null });
    });

    async function canEdit(title: string): Promise<boolean | undefined> {
      const { rows } = await db.query(`select can_edit from public.pins_in_bbox${IN_TEST_BOX} where title = $1`, [title]);
      return rows[0]?.can_edit;
    }

    it.each([
      ['its creator', 'member', true],
      ['the organisation’s owner', 'owner', true],
      ['the organisation’s admin', 'admin', true],
    ] as const)('marks an organisation pin editable for %s', async (_, who, expected) => {
      await actAs(db, team[who]);
      expect(await canEdit('Org only')).toBe(expected);
    });

    it('marks a pin with no organisation editable for its creator only', async () => {
      await actAs(db, team.member);
      expect(await canEdit('Public')).toBe(true);
      await actAsOwner(db);
      await actAs(db, team.owner);
      expect(await canEdit('Public')).toBe(false);
    });

    it('marks nothing editable for signed-out visitors', async () => {
      await actAs(db, null);
      const { rows } = await db.query(`select can_edit from public.pins_in_bbox${IN_TEST_BOX}`);
      expect(rows.every((r) => r.can_edit === false)).toBe(true);
    });
  });

  describe('adding pins', () => {
    const insert = `insert into public.pins (organisation_id, visibility, geom, title)
                    values ($1, $2, 'SRID=4326;POINT(0.5 0.5)', 'New pin') returning id, created_by`;

    it('adds a pin as the signed-in user, with an ID from the identity column', async () => {
      await actAs(db, team.outsider);
      const result = await attempt(db, insert, [null, 'public']);
      expect(result.error).toBeUndefined();
      expect(Number(result.rows[0].id)).toBeGreaterThan(0);
      expect(result.rows[0].created_by).toBe(team.outsider);
    });

    it('lets members add pins to their organisation', async () => {
      await actAs(db, team.member);
      expect((await attempt(db, insert, [team.orgId, 'org_only'])).error).toBeUndefined();
    });

    it('refuses pins for an organisation the user isn’t in', async () => {
      await actAs(db, team.outsider);
      expect((await attempt(db, insert, [team.orgId, 'org_only'])).error?.code).toBe('42501');
    });

    it('refuses signed-out visitors', async () => {
      await actAs(db, null);
      expect((await attempt(db, insert, [null, 'public'])).error?.code).toBe('42501');
    });

    it('doesn’t let anyone add a pin in someone else’s name', async () => {
      await actAs(db, team.outsider);
      const result = await attempt(
        db,
        `insert into public.pins (created_by, geom, title) values ($1, 'SRID=4326;POINT(0.5 0.5)', 'Forged')`,
        [team.owner],
      );
      expect(result.error?.code).toBe('42501');
    });

    it('stops at 30 pins an hour with the rate_limit hint', async () => {
      // Someone with no pins yet: the fixtures already gave the team's users some.
      const newcomer = await addUser(db);
      await actAs(db, newcomer);
      for (let i = 0; i < 30; i++) {
        const result = await attempt(db, insert, [null, 'public']);
        expect(result.error, `pin ${i + 1}`).toBeUndefined();
      }
      const thirtyFirst = await attempt(db, insert, [null, 'public']);
      expect(thirtyFirst.error?.code).toBe('P0001');
      expect(thirtyFirst.error?.hint).toBe('rate_limit');
      expect(thirtyFirst.error?.message).toMatch(/^Rate limit reached/);
    });
  });

  describe('editing and deleting pins', () => {
    const update = `update public.pins set title = 'Changed' where id = $1 returning id`;
    const remove = `delete from public.pins where id = $1 returning id`;

    it.each([
      ['its creator', 'member'],
      ['the organisation’s owner', 'owner'],
      ['the organisation’s admin', 'admin'],
    ] as const)('lets %s edit and delete an organisation pin', async (_, who) => {
      await actAs(db, team[who]);
      expect((await attempt(db, update, [pins.orgPin])).rowCount).toBe(1);
      expect((await attempt(db, remove, [pins.orgPin])).rowCount).toBe(1);
    });

    it('changes nothing, without an error, for someone who isn’t allowed', async () => {
      // The app turns these empty results into "no permission" (pinsApi.ts).
      await actAs(db, team.outsider);
      const edited = await attempt(db, update, [pins.publicPin]);
      const deleted = await attempt(db, remove, [pins.publicPin]);
      expect(edited).toEqual({ rows: [], rowCount: 0 });
      expect(deleted).toEqual({ rows: [], rowCount: 0 });
    });

    it('doesn’t let ordinary members edit other members’ organisation pins', async () => {
      await actAsOwner(db);
      const anotherMember = await addUser(db);
      await addMember(db, team.orgId, anotherMember, 'member');
      await actAs(db, anotherMember);
      expect((await attempt(db, update, [pins.orgPin])).rowCount).toBe(0);
    });

    it('doesn’t let a pin be moved into an organisation the user isn’t in', async () => {
      await actAs(db, team.outsider);
      const own = await attempt(db, `select id from public.pins where created_by = $1`, [team.outsider]);
      const result = await attempt(db, `update public.pins set organisation_id = $1, visibility = 'org_only' where id = $2`, [
        team.orgId,
        own.rows[0].id,
      ]);
      expect(result.error?.code).toBe('42501');
    });

    it('doesn’t let created_by be changed', async () => {
      await actAs(db, team.member);
      const result = await attempt(db, `update public.pins set created_by = $1 where id = $2`, [team.owner, pins.publicPin]);
      expect(result.error?.code).toBe('42501');
    });

    it('keeps created_by and created_at on every edit, whoever makes it', async () => {
      // (updated_at can't be checked here: now() stays the same for a whole transaction.)
      await actAsOwner(db);
      const before = (await db.query(`select created_by, created_at, updated_at from public.pins where id = $1`, [pins.publicPin])).rows[0];
      await db.query(`update public.pins set created_by = 'someone-else', created_at = '2000-01-01' where id = $1`, [pins.publicPin]);
      const after = (await db.query(`select created_by, created_at, updated_at from public.pins where id = $1`, [pins.publicPin])).rows[0];
      expect(after.created_by).toBe(before.created_by);
      expect(after.created_at).toEqual(before.created_at);
    });
  });

  describe('how the rules are evaluated', () => {
    it('runs the membership checks once per query (an InitPlan), not once per row', async () => {
      await actAs(db, team.owner);
      const { rows } = await db.query(`explain select * from public.pins where geom && ST_MakeEnvelope(0, 0, 1, 1, 4326)`);
      const plan = rows.map((r) => r['QUERY PLAN']).join('\n');
      expect(plan).toMatch(/InitPlan/);
    });
  });
});

// On a brand-new connection, the first auth.user_id() call used to lose the
// caller's ID when it happened inside a SECURITY DEFINER function, as every
// helper in app_private is (found 2026-12-15; github.com/neondatabase/neon/issues/12988).
// Migration 012 reads the ID from request.jwt.claims instead. Each test here
// uses its own new connection, so its lookup really is the first.
const LOOKUPS = [
  ['app_private.current_user_id()', (team: Team) => team.owner],
  ['app_private.my_org_ids()', (team: Team) => [team.orgId]],
  ['app_private.my_managed_org_ids()', (team: Team) => [team.orgId]],
] as const;

describe('the caller’s ID on a fresh connection', () => {
  it.each(LOOKUPS)('%s sees the caller on the connection’s first lookup', async (call, expected) => {
    const fresh = await connect();
    try {
      await fresh.query('begin');
      const team = await addTeam(fresh);
      await actAs(fresh, team.owner);
      const { rows } = await fresh.query(`select ${call} as result`);
      expect(rows[0].result).toEqual(expected(team));
    } finally {
      await fresh.query('rollback').catch(() => {});
      await fresh.end();
    }
  });

  it('gives no caller for a token without a sub, such as an anonymous one', async () => {
    const fresh = await connect();
    try {
      await fresh.query('begin');
      await actAs(fresh, null);
      const { rows } = await fresh.query('select app_private.current_user_id() as id, app_private.my_org_ids() as orgs');
      expect(rows[0]).toEqual({ id: null, orgs: [] });
    } finally {
      await fresh.query('rollback').catch(() => {});
      await fresh.end();
    }
  });
});
