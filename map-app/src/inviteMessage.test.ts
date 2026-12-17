import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrgInvite } from './auth';
import { inviteMessage } from './inviteMessage';

// inviteLink comes from auth.ts, which creates a Better Auth client when loaded.
vi.mock('better-auth/client', () => ({ createAuthClient: () => ({}) }));
vi.mock('better-auth/client/plugins', () => ({
  organizationClient: () => ({}),
  jwtClient: () => ({}),
  emailOTPClient: () => ({}),
}));

// The site name comes from VITE_SITE_NAME; set it here so .env files can't change the result.
const site = vi.hoisted(() => ({ name: 'Earthlings Learning' }));
vi.mock('./config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./config')>();
  return {
    config: {
      ...actual.config,
      get siteName() {
        return site.name;
      },
    },
  };
});

const invite: OrgInvite = {
  id: 'f3a1c2d4-0b6e-4c1a-9d2f-7e8b9a0c1d2e',
  email: 'jo.smith+rangers@example.test',
  role: 'member',
  expiresAt: '2027-01-02T12:00:00.000Z',
};

beforeEach(() => {
  vi.stubGlobal('window', { location: { origin: 'https://earthlingslearning.co.uk' } });
});

afterEach(() => {
  vi.unstubAllGlobals();
  site.name = 'Earthlings Learning';
});

/** The link exactly as an invitee would tap it: the rest of its line after "Open this link: ". */
function linkIn(message: string): URL {
  const match = message.match(/Open this link: (\S+)/);
  expect(match).not.toBeNull();
  return new URL(match![1]);
}

describe('inviteMessage', () => {
  it('links to the map app with the invite ID', () => {
    const link = linkIn(inviteMessage('Truro Rangers', invite));
    expect(link.origin).toBe('https://earthlingslearning.co.uk');
    // The app's own path: / by default, /map/ in the website's build.
    expect(link.pathname).toBe(import.meta.env.BASE_URL);
    expect(link.searchParams.get('invite')).toBe(invite.id);
  });

  it('keeps an invite ID with unusual characters intact in the link', () => {
    const link = linkIn(inviteMessage('Truro Rangers', { ...invite, id: 'a b&c=d/e' }));
    expect(link.searchParams.get('invite')).toBe('a b&c=d/e');
  });

  it('follows the link on the same site the inviter is using', () => {
    vi.stubGlobal('window', { location: { origin: 'http://localhost:5173' } });
    expect(linkIn(inviteMessage('Truro Rangers', invite)).origin).toBe('http://localhost:5173');
  });

  it('names the email address the invitee must sign in with, unchanged', () => {
    expect(inviteMessage('Truro Rangers', invite)).toContain(
      'using jo.smith+rangers@example.test. The invite only works with this email address.',
    );
  });

  it('names the organisation in the invite and in the button to choose', () => {
    const name = 'St Piran’s & Friends';
    const message = inviteMessage(name, invite);
    expect(message).toContain(`invited to join ${name} on the Earthlings Learning map`);
    expect(message).toContain(`Choose “Join ${name}”`);
  });

  it('calls it the survey map when no site name is set', () => {
    site.name = '';
    expect(inviteMessage('Truro Rangers', invite)).toContain('invited to join Truro Rangers on the survey map as');
  });
});
