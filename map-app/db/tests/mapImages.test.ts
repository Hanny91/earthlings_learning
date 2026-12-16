// Aerial photos (008/009): who can upload, see and change them, the
// 10-per-organisation limit, and the alignment checks that build the footprint.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  actAs,
  addTeam,
  attempt,
  connect,
  fakeJpegBase64,
  IN_TEST_BOX,
  type Db,
  type Team,
} from './db';

const UPLOAD = `select public.upload_map_image($1, 'Test photo', null, $2, 400, 300) as id`;

// Corners inside the test box: top-left, top-right, bottom-right, bottom-left.
const CORNERS = [
  { lng: 0.4, lat: 0.6 },
  { lng: 0.6, lat: 0.6 },
  { lng: 0.6, lat: 0.4 },
  { lng: 0.4, lat: 0.4 },
];
const POINTS = [
  { px: 0, py: 0, lng: 0.4, lat: 0.6 },
  { px: 400, py: 0, lng: 0.6, lat: 0.6 },
  { px: 400, py: 300, lng: 0.6, lat: 0.4 },
];

async function upload(db: Db, orgId: string, base64 = fakeJpegBase64()) {
  return attempt(db, UPLOAD, [orgId, base64]);
}

async function align(db: Db, id: unknown, points: unknown = POINTS, corners: unknown = CORNERS) {
  return attempt(db, `update public.map_images set control_points = $1, corners = $2 where id = $3 returning id`, [
    JSON.stringify(points),
    JSON.stringify(corners),
    id,
  ]);
}

describe('aerial photos', () => {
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
    team = await addTeam(db);
    return async () => {
      await db.query('rollback');
    };
  });

  describe('uploading', () => {
    it.each(['owner', 'admin'] as const)('lets an %s upload, and returns the new ID', async (who) => {
      await actAs(db, team[who]);
      const result = await upload(db, team.orgId);
      expect(result.error).toBeUndefined();
      expect(Number(result.rows[0].id)).toBeGreaterThan(0);
    });

    it.each(['member', 'outsider'] as const)('refuses an ordinary %s', async (who) => {
      await actAs(db, team[who]);
      expect((await upload(db, team.orgId)).error?.code).toBe('42501');
    });

    it('refuses signed-out visitors', async () => {
      await actAs(db, null);
      expect((await upload(db, team.orgId)).error?.code).toBe('42501');
    });

    it('refuses data that isn’t a JPEG', async () => {
      await actAs(db, team.owner);
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]).toString('base64');
      expect((await upload(db, team.orgId, png)).error?.code).toBe('23514');
    });

    it('stops at 10 photos per organisation with the photo_limit hint', async () => {
      await actAs(db, team.owner);
      for (let i = 0; i < 10; i++) {
        expect((await upload(db, team.orgId)).error, `photo ${i + 1}`).toBeUndefined();
      }
      const eleventh = await upload(db, team.orgId);
      expect(eleventh.error?.code).toBe('P0001');
      expect(eleventh.error?.hint).toBe('photo_limit');
    });
  });

  describe('seeing and downloading', () => {
    let photoId: string;

    beforeEach(async () => {
      await actAs(db, team.owner);
      photoId = String((await upload(db, team.orgId)).rows[0].id);
    });

    it('shows the photo to every member of its organisation', async () => {
      for (const who of ['owner', 'admin', 'member'] as const) {
        await actAs(db, team[who]);
        const { rows } = await db.query(`select id from public.map_images where id = $1`, [photoId]);
        expect(rows, who).toHaveLength(1);
      }
    });

    it('hides it from people outside the organisation', async () => {
      await actAs(db, team.outsider);
      expect((await db.query(`select id from public.map_images where id = $1`, [photoId])).rows).toHaveLength(0);
    });

    it('gives signed-out visitors no access to photos at all', async () => {
      // anonymous has no grant on map_images, so this is a permission error, not an empty list.
      await actAs(db, null);
      expect((await attempt(db, `select id from public.map_images`)).error?.code).toBe('42501');
    });

    it('downloads the same bytes that were uploaded, as base64 with no line breaks', async () => {
      await actAs(db, team.owner);
      const original = fakeJpegBase64(500);
      const id = (await upload(db, team.orgId, original)).rows[0].id;
      await actAs(db, team.member);
      const { rows } = await db.query(`select public.map_image_base64($1) as data`, [id]);
      expect(rows[0].data).toBe(original);
    });

    it('records the photo’s size in bytes', async () => {
      await actAs(db, team.member);
      const { rows } = await db.query(`select byte_size from public.map_images where id = $1`, [photoId]);
      expect(rows[0].byte_size).toBe(200);
    });

    it('raises P0002 (a 404 through the Data API) for a photo the caller can’t see', async () => {
      await actAs(db, team.outsider);
      expect((await attempt(db, `select public.map_image_base64($1)`, [photoId])).error?.code).toBe('P0002');
    });

    it('doesn’t let a photo’s bytes be replaced after upload', async () => {
      await actAs(db, team.owner);
      const result = await attempt(db, `update public.map_images set data = decode($1, 'base64') where id = $2`, [
        fakeJpegBase64(),
        photoId,
      ]);
      expect(result.error?.code).toBe('42501');
    });

    it('lets owners and admins delete it, but not ordinary members', async () => {
      await actAs(db, team.member);
      expect((await attempt(db, `delete from public.map_images where id = $1 returning id`, [photoId])).rowCount).toBe(0);
      await actAs(db, team.admin);
      expect((await attempt(db, `delete from public.map_images where id = $1 returning id`, [photoId])).rowCount).toBe(1);
    });
  });

  describe('lining up', () => {
    let photoId: string;

    beforeEach(async () => {
      await actAs(db, team.owner);
      photoId = String((await upload(db, team.orgId)).rows[0].id);
    });

    it('saves the points and corners and builds the footprint', async () => {
      await actAs(db, team.admin);
      expect((await align(db, photoId)).rowCount).toBe(1);
      const { rows } = await db.query(
        `select ST_IsValid(footprint) as valid, ST_NPoints(footprint) as points from public.map_images where id = $1`,
        [photoId],
      );
      expect(rows[0]).toEqual({ valid: true, points: 5 });
    });

    it('lists the aligned photo in the map view, editable for owners and admins only', async () => {
      await actAs(db, team.owner);
      await align(db, photoId);
      for (const [who, editable] of [['admin', true], ['member', false]] as const) {
        await actAs(db, team[who]);
        const { rows } = await db.query(`select id, can_edit from public.map_images_in_bbox${IN_TEST_BOX}`);
        expect(rows, who).toEqual([{ id: photoId, can_edit: editable }]);
      }
      await actAs(db, team.outsider);
      expect((await db.query(`select id from public.map_images_in_bbox${IN_TEST_BOX}`)).rows).toEqual([]);
    });

    it('leaves photos that aren’t lined up off the map', async () => {
      await actAs(db, team.owner);
      expect((await db.query(`select id from public.map_images_in_bbox${IN_TEST_BOX}`)).rows).toEqual([]);
    });

    it('refuses corners that cross over each other', async () => {
      await actAs(db, team.owner);
      const crossed = [CORNERS[0], CORNERS[2], CORNERS[1], CORNERS[3]];
      const result = await align(db, photoId, POINTS, crossed);
      expect(result.error?.code).toBe('23514');
      expect(result.error?.message).toMatch(/cross over/);
    });

    it.each([
      ['a point outside the photo', [...POINTS.slice(0, 2), { px: 401, py: 0, lng: 0.5, lat: 0.5 }]],
      ['a point that isn’t a number', [...POINTS.slice(0, 2), { px: '1', py: 0, lng: 0.5, lat: 0.5 }]],
      ['more than 50 points', Array.from({ length: 51 }, () => POINTS[0])],
    ])('refuses %s', async (_, points) => {
      await actAs(db, team.owner);
      expect((await align(db, photoId, points)).error?.code).toBe('23514');
    });

    it('refuses corners without at least 3 points', async () => {
      await actAs(db, team.owner);
      expect((await align(db, photoId, POINTS.slice(0, 2))).error?.code).toBe('23514');
    });

    it('doesn’t let ordinary members line photos up', async () => {
      await actAs(db, team.member);
      expect((await align(db, photoId)).rowCount).toBe(0);
    });
  });
});

// Two uploads at once can't both take the 10th place: the advisory lock in
// map_images_limit makes the second wait and then count the first. This needs
// two real connections, so its data is committed and deleted afterwards.
describe('the photo limit with two uploads at once', () => {
  it('lets only one of two simultaneous uploads take the 10th place', async () => {
    const setup = await connect();
    const first = await connect();
    const second = await connect();
    let team: Team | undefined;
    try {
      team = await addTeam(setup, 'Concurrency Rangers');
      // actAs only lasts for a transaction, so the 9 existing photos are added in one.
      await setup.query('begin');
      await actAs(setup, team.owner);
      for (let i = 0; i < 9; i++) await setup.query(UPLOAD, [team.orgId, fakeJpegBase64()]);
      await setup.query('commit');

      await first.query('begin');
      await actAs(first, team.owner);
      await first.query(UPLOAD, [team.orgId, fakeJpegBase64()]);

      // The second upload waits on the first's lock...
      await second.query('begin');
      await actAs(second, team.admin);
      const secondUpload = second.query(UPLOAD, [team.orgId, fakeJpegBase64()]).then(
        () => undefined,
        (error: { code?: string; hint?: string }) => error,
      );
      await new Promise((resolve) => setTimeout(resolve, 1000));
      // ...then counts it once it's committed, and is refused.
      await first.query('commit');
      const error = await secondUpload;
      await second.query('rollback');

      expect(error?.hint).toBe('photo_limit');
      const { rows } = await setup.query(`select count(*)::int as photos from public.map_images where organisation_id = $1`, [
        team.orgId,
      ]);
      expect(rows[0].photos).toBe(10);
    } finally {
      // A failed step leaves a transaction open and aborted; end it so the cleanup can run.
      await setup.query('rollback').catch(() => {});
      await first.query('rollback').catch(() => {});
      await second.query('rollback').catch(() => {});
      if (team) {
        await setup.query(`delete from public.map_images where organisation_id = $1`, [team.orgId]);
        await setup.query(`delete from neon_auth.member where "organizationId"::text = $1`, [team.orgId]);
        await setup.query(`delete from neon_auth.organization where id::text = $1`, [team.orgId]);
        await setup.query(`delete from neon_auth."user" where id::text = any($1)`, [
          [team.owner, team.admin, team.member, team.outsider],
        ]);
      }
      await Promise.all([setup.end(), first.end(), second.end()]);
    }
  });
});
