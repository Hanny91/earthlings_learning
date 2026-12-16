import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A stand-in for Better Auth's client. Each test sets the replies it needs.
const fake = vi.hoisted(() => ({
  $fetch: vi.fn(),
  getSession: vi.fn(),
  token: vi.fn(),
  signOut: vi.fn(),
  signIn: { email: vi.fn() },
  organization: { list: vi.fn(), getFullOrganization: vi.fn(), acceptInvitation: vi.fn() },
}));

vi.mock('better-auth/client', () => ({ createAuthClient: () => fake }));
vi.mock('better-auth/client/plugins', () => ({
  organizationClient: () => ({}),
  jwtClient: () => ({}),
  emailOTPClient: () => ({}),
}));

const USER = { id: 'user-1', name: 'Sam', email: 'sam@example.test' };
const NOW = new Date('2026-12-01T12:00:00Z').getTime();

/** A JWT-shaped token; only the payload matters, because the client doesn't verify it. */
function jwt(payload: object): string {
  const encode = (part: object) =>
    btoa(JSON.stringify(part)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${encode({ alg: 'EdDSA' })}.${encode(payload)}.signature`;
}

/** What /token/anonymous gives: a token with the anonymous role and no user. */
const ANONYMOUS = jwt({ role: 'anonymous', exp: NOW / 1000 + 900 });

// auth.ts keeps the session and caches in module state, so each test gets a fresh copy.
async function freshAuth() {
  vi.resetModules();
  return import('./auth');
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  fake.getSession.mockResolvedValue({ data: { user: USER } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe('getAccessToken', () => {
  it('waits for the first session check instead of going out without a token', async () => {
    const auth = await freshAuth();
    fake.token.mockResolvedValue({ data: { token: jwt({ exp: NOW / 1000 + 900 }) }, error: null });

    let settled = false;
    const pending = auth.getAccessToken().then((token) => {
      settled = true;
      return token;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    await auth.loadSession();
    await expect(pending).resolves.toMatch(/\.signature$/);
  });

  it('reuses a token with an exp claim until 30 seconds before it expires', async () => {
    const auth = await freshAuth();
    await auth.loadSession();
    const first = jwt({ exp: NOW / 1000 + 900 });
    const second = jwt({ exp: NOW / 1000 + 1800 });
    fake.token
      .mockResolvedValueOnce({ data: { token: first }, error: null })
      .mockResolvedValueOnce({ data: { token: second }, error: null });

    expect(await auth.getAccessToken()).toBe(first);
    vi.setSystemTime(NOW + 869_000); // 31 s before expiry
    expect(await auth.getAccessToken()).toBe(first);
    vi.setSystemTime(NOW + 871_000); // 29 s before expiry
    expect(await auth.getAccessToken()).toBe(second);
    expect(fake.token).toHaveBeenCalledTimes(2);
  });

  it('fetches a fresh token every time when the token has no exp claim', async () => {
    const auth = await freshAuth();
    await auth.loadSession();
    fake.token.mockResolvedValue({ data: { token: jwt({ sub: USER.id }) }, error: null });
    await auth.getAccessToken();
    await auth.getAccessToken();
    expect(fake.token).toHaveBeenCalledTimes(2);
  });

  it('fetches a fresh token every time when the token can’t be read', async () => {
    const auth = await freshAuth();
    await auth.loadSession();
    fake.token.mockResolvedValue({ data: { token: 'not-a-jwt' }, error: null });
    await expect(auth.getAccessToken()).resolves.toBe('not-a-jwt');
    await auth.getAccessToken();
    expect(fake.token).toHaveBeenCalledTimes(2);
  });

  it('fails readably instead of sending no token when /token fails', async () => {
    const auth = await freshAuth();
    await auth.loadSession();
    fake.token.mockResolvedValue({ data: null, error: { message: 'Unauthorized' } });
    await expect(auth.getAccessToken()).rejects.toThrow(/couldn't get an access token/);
  });

  it('forgets the user’s token on sign-out and switches to an anonymous one', async () => {
    const auth = await freshAuth();
    await auth.loadSession();
    fake.token.mockResolvedValue({ data: { token: jwt({ exp: NOW / 1000 + 900 }) }, error: null });
    await auth.getAccessToken();
    fake.signOut.mockResolvedValue({});
    await auth.signOut();
    fake.$fetch.mockResolvedValue({ data: { token: ANONYMOUS }, error: null });
    await expect(auth.getAccessToken()).resolves.toBe(ANONYMOUS);
  });
});

describe('getAccessToken when signed out', () => {
  async function signedOut() {
    fake.getSession.mockResolvedValue({ data: null });
    const auth = await freshAuth();
    await auth.loadSession();
    return auth;
  }

  it('asks Neon Auth for an anonymous token, since the Data API refuses requests without one', async () => {
    const auth = await signedOut();
    fake.$fetch.mockResolvedValue({ data: { token: ANONYMOUS, expires_at: NOW / 1000 + 900 }, error: null });
    await expect(auth.getAccessToken()).resolves.toBe(ANONYMOUS);
    expect(fake.$fetch).toHaveBeenCalledWith('/token/anonymous', { method: 'GET' });
    expect(fake.token).not.toHaveBeenCalled();
  });

  it('reuses the anonymous token until 30 seconds before it expires', async () => {
    const auth = await signedOut();
    const second = jwt({ role: 'anonymous', exp: NOW / 1000 + 1800 });
    fake.$fetch
      .mockResolvedValueOnce({ data: { token: ANONYMOUS }, error: null })
      .mockResolvedValueOnce({ data: { token: second }, error: null });

    expect(await auth.getAccessToken()).toBe(ANONYMOUS);
    vi.setSystemTime(NOW + 869_000); // 31 s before expiry
    expect(await auth.getAccessToken()).toBe(ANONYMOUS);
    vi.setSystemTime(NOW + 871_000); // 29 s before expiry
    expect(await auth.getAccessToken()).toBe(second);
    expect(fake.$fetch).toHaveBeenCalledTimes(2);
  });

  it('shares one request between requests made at the same moment', async () => {
    const auth = await signedOut();
    fake.$fetch.mockResolvedValue({ data: { token: ANONYMOUS }, error: null });
    const tokens = await Promise.all([auth.getAccessToken(), auth.getAccessToken()]);
    expect(tokens).toEqual([ANONYMOUS, ANONYMOUS]);
    expect(fake.$fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['refuses', () => fake.$fetch.mockResolvedValueOnce({ data: null, error: { status: 404 } })],
    ['can’t be reached', () => fake.$fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))],
  ])('goes without a token when Neon Auth %s, and asks again next time', async (_, fail) => {
    const auth = await signedOut();
    fail();
    await expect(auth.getAccessToken()).resolves.toBeNull();
    fake.$fetch.mockResolvedValueOnce({ data: { token: ANONYMOUS }, error: null });
    await expect(auth.getAccessToken()).resolves.toBe(ANONYMOUS);
  });

  it('uses the user’s own token, not the anonymous one, once signed in', async () => {
    const auth = await signedOut();
    fake.$fetch.mockResolvedValue({ data: { token: ANONYMOUS }, error: null });
    await auth.getAccessToken();
    const userToken = jwt({ sub: USER.id, exp: NOW / 1000 + 900 });
    fake.signIn.email.mockResolvedValue({ data: { user: USER }, error: null });
    fake.getSession.mockResolvedValue({ data: { user: USER } });
    fake.token.mockResolvedValue({ data: { token: userToken }, error: null });
    await auth.signIn(USER.email, 'password');
    await expect(auth.getAccessToken()).resolves.toBe(userToken);
  });
});

describe('signIn', () => {
  it('turns EMAIL_NOT_VERIFIED into a "verify your email" error, keeping the code', async () => {
    const auth = await freshAuth();
    fake.signIn.email.mockResolvedValue({ data: null, error: { message: 'Email not verified', code: 'EMAIL_NOT_VERIFIED' } });
    const error = await auth.signIn('sam@example.test', 'password1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(auth.AuthError);
    expect((error as InstanceType<typeof auth.AuthError>).code).toBe(auth.EMAIL_NOT_VERIFIED);
    expect((error as Error).message).toBe('Please verify your email address first.');
  });

  it('passes other sign-in errors through with the server’s message', async () => {
    const auth = await freshAuth();
    fake.signIn.email.mockResolvedValue({ data: null, error: { message: 'Invalid email or password', code: 'INVALID_EMAIL_OR_PASSWORD' } });
    await expect(auth.signIn('sam@example.test', 'wrong')).rejects.toThrow('Invalid email or password');
  });
});

describe('listMyOrganisations', () => {
  it('is empty when logged out, without asking the server', async () => {
    fake.getSession.mockResolvedValue({ data: null });
    const auth = await freshAuth();
    await auth.loadSession();
    await expect(auth.listMyOrganisations()).resolves.toEqual([]);
    expect(fake.organization.list).not.toHaveBeenCalled();
  });

  it('shares one request between the map and the Organisations dialog', async () => {
    const auth = await freshAuth();
    await auth.loadSession();
    fake.organization.list.mockResolvedValue({ data: [{ id: 'org-1', name: 'Truro Rangers', slug: 'x' }], error: null });
    const [a, b] = await Promise.all([auth.listMyOrganisations(), auth.listMyOrganisations()]);
    expect(a).toEqual([{ id: 'org-1', name: 'Truro Rangers' }]);
    expect(b).toBe(a);
    expect(fake.organization.list).toHaveBeenCalledOnce();
  });

  it('asks again after a failure, and after accepting an invite', async () => {
    const auth = await freshAuth();
    await auth.loadSession();
    fake.organization.list
      .mockResolvedValueOnce({ data: null, error: { message: 'Network error' } })
      .mockResolvedValue({ data: [], error: null });
    await expect(auth.listMyOrganisations()).rejects.toThrow('Network error');
    await auth.listMyOrganisations();

    const changed = vi.fn();
    auth.onOrganisationsChange(changed);
    fake.organization.acceptInvitation.mockResolvedValue({ data: {}, error: null });
    await auth.acceptInvite('invite-1');
    await auth.listMyOrganisations();

    expect(changed).toHaveBeenCalledOnce();
    expect(fake.organization.list).toHaveBeenCalledTimes(3);
  });
});

describe('getOrganisationDetails', () => {
  it('lists members and only the pending invites', async () => {
    const auth = await freshAuth();
    fake.organization.getFullOrganization.mockResolvedValue({
      data: {
        id: 'org-1',
        name: 'Truro Rangers',
        members: [{ id: 'm-1', userId: USER.id, role: 'owner', user: { name: 'Sam', email: USER.email } }],
        invitations: [
          { id: 'i-1', email: 'a@example.test', role: 'member', status: 'pending', expiresAt: '2026-12-31T12:00:00Z' },
          { id: 'i-2', email: 'b@example.test', role: 'admin', status: 'accepted', expiresAt: '2026-12-31T12:00:00Z' },
          { id: 'i-3', email: 'c@example.test', role: 'member', status: 'canceled', expiresAt: '2026-12-31T12:00:00Z' },
        ],
      },
      error: null,
    });
    const details = await auth.getOrganisationDetails('org-1');
    expect(details.members).toEqual([{ id: 'm-1', userId: USER.id, name: 'Sam', email: USER.email, role: 'owner' }]);
    expect(details.invites).toEqual([
      { id: 'i-1', email: 'a@example.test', role: 'member', expiresAt: '2026-12-31T12:00:00.000Z' },
    ]);
  });
});
