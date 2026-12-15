// The only module that talks to Neon Auth.
//
// ASSUMPTION (verify once Neon Auth is set up): Neon Auth is Better Auth under
// the hood, so the stock Better Auth client works against VITE_AUTH_URL with
// the organization and jwt plugins, and the jwt plugin's token is what the
// Data API accepts as a bearer token. If Neon's own SDK turns out to be
// required, swap the client here and keep the exported functions the same.
//
// Sign-in method is email/password for now; see the TODO in project.md.
// Email verification is on, using codes: Neon Auth emails a code, which the
// user types into the app.
//
// ASSUMPTION (verify): Neon's "Verification code" option is Better Auth's
// email-OTP plugin, so emailOTPClient's verifyEmail and sendVerificationOtp work.
//
// SDK equivalent: with @neon/neon-js, client.auth is this Better Auth client
// (e.g. client.auth.signIn.email()), and the SDK fetches tokens itself,
// including anonymous ones with { auth: { allowAnonymous: true } }.
// https://neon.com/docs/reference/javascript-sdk
//
// Signed-out visitors need a token too: the Data API rejects requests without
// one (401), even for public pins. Neon Auth's GET /token/anonymous gives a
// token whose role is "anonymous", which is what the SDK's allowAnonymous
// fetches (getJWTToken in packages/auth/src/core/adapter-core.ts of
// github.com/neondatabase/neon-js).

import { createAuthClient } from 'better-auth/client';
import { emailOTPClient, jwtClient, organizationClient } from 'better-auth/client/plugins';
import { config } from './config';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
}

export interface Organisation {
  id: string;
  name: string;
}

/** The organisation plugin's built-in roles. Owners and admins can change any of the organisation's pins and manage members. */
export type OrgRole = 'owner' | 'admin' | 'member';

export interface OrgMember {
  /** Membership ID, used to change roles or remove the member. */
  id: string;
  userId: string;
  name: string;
  email: string;
  role: OrgRole;
}

export interface OrgInvite {
  id: string;
  email: string;
  role: OrgRole;
  expiresAt: string;
}

export interface OrganisationDetails extends Organisation {
  members: OrgMember[];
  /** Pending invites only. */
  invites: OrgInvite[];
}

/** What an invitee sees before accepting. */
export interface InviteSummary {
  id: string;
  organisationName: string;
  inviterEmail: string;
  email: string;
  role: OrgRole;
}

export class AuthError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

/** Better Auth's error code for signing in before verifying the email address. */
export const EMAIL_NOT_VERIFIED = 'EMAIL_NOT_VERIFIED';

/** Email verification is on, so sign-up usually waits for the emailed code. */
export type SignUpResult = { status: 'signedIn'; user: AuthUser } | { status: 'verifyEmail' };

type AuthListener = (user: AuthUser | null) => void;

const client = createAuthClient({
  baseURL: config.authUrl,
  fetchOptions: { credentials: 'include' },
  plugins: [organizationClient(), jwtClient(), emailOTPClient()],
});

let currentUser: AuthUser | null = null;
let cachedToken: { value: string; expiresAt: number } | null = null;
// Kept apart from cachedToken and not cleared on sign-in or out: it says
// nothing about who the visitor is.
let cachedAnonymousToken: { value: string; expiresAt: number } | null = null;
let anonymousTokenRequest: Promise<string | null> | null = null;
// Several parts of the page ask for the user's organisations (the map, the
// Organisations dialog), so one request is shared until sign-in or membership
// changes. Memberships changed from another browser show after a reload.
let cachedOrganisations: Promise<Organisation[]> | null = null;
const listeners = new Set<AuthListener>();
const organisationListeners = new Set<() => void>();

// Settles once the first loadSession() finishes, so requests made while the
// page is still restoring a session wait for it instead of going out without a token.
let markSessionChecked: () => void;
const sessionChecked = new Promise<void>((resolve) => {
  markSessionChecked = resolve;
});

function setUser(user: AuthUser | null): void {
  currentUser = user;
  cachedToken = null;
  cachedOrganisations = null;
  listeners.forEach((listener) => listener(user));
}

function unwrap<T>(result: { data: T | null; error: { message?: string; code?: string } | null }): T {
  if (result.error || result.data === null) {
    throw new AuthError(result.error?.message ?? 'Something went wrong. Please try again.', result.error?.code);
  }
  return result.data;
}

/** Calls the listener now and on every sign-in or sign-out. Returns an unsubscribe function. */
export function onAuthChange(listener: AuthListener): () => void {
  listeners.add(listener);
  listener(currentUser);
  return () => listeners.delete(listener);
}

export function getUser(): AuthUser | null {
  return currentUser;
}

/** Restores an existing session on page load. Logged-out visitors resolve to null. */
export async function loadSession(): Promise<AuthUser | null> {
  try {
    const { data } = await client.getSession();
    const user = data?.user;
    setUser(user ? { id: user.id, name: user.name, email: user.email } : null);
    return currentUser;
  } finally {
    markSessionChecked();
  }
}

/** Fails with code EMAIL_NOT_VERIFIED if the account's email hasn't been verified yet. */
export async function signIn(email: string, password: string): Promise<AuthUser> {
  try {
    unwrap(await client.signIn.email({ email, password }));
  } catch (error) {
    if (error instanceof AuthError && error.code === EMAIL_NOT_VERIFIED) {
      throw new AuthError('Please verify your email address first.', EMAIL_NOT_VERIFIED);
    }
    throw error;
  }
  const user = await loadSession();
  if (!user) throw new AuthError('Signed in, but the session could not be loaded.');
  return user;
}

/**
 * Creates an account. With email verification on, the user is usually not
 * signed in yet: Neon emails a code for verifyEmailCode().
 */
export async function signUp(name: string, email: string, password: string): Promise<SignUpResult> {
  unwrap(await client.signUp.email({ name, email, password }));
  const user = await loadSession();
  return user ? { status: 'signedIn', user } : { status: 'verifyEmail' };
}

/** Emails a new verification code. */
export async function sendVerificationCode(email: string): Promise<void> {
  unwrap(await client.emailOtp.sendVerificationOtp({ email, type: 'email-verification' }));
}

/**
 * Checks the emailed code. Returns the signed-in user if verifying also
 * signed them in, or null if they still need to sign in with their password.
 */
export async function verifyEmailCode(email: string, code: string): Promise<AuthUser | null> {
  unwrap(await client.emailOtp.verifyEmail({ email, otp: code }));
  return loadSession();
}

export async function signOut(): Promise<void> {
  await client.signOut();
  setUser(null);
}

/** Organisations the signed-in user belongs to; empty when logged out. */
export function listMyOrganisations(): Promise<Organisation[]> {
  if (!currentUser) return Promise.resolve([]);
  if (!cachedOrganisations) {
    const request = client.organization.list().then((result) =>
      unwrap(result).map((org) => ({ id: org.id, name: org.name })),
    );
    // A failed request shouldn't stick; the next call tries again.
    request.catch(() => {
      if (cachedOrganisations === request) cachedOrganisations = null;
    });
    cachedOrganisations = request;
  }
  return cachedOrganisations;
}

// Organisations are created by hand while testing, so there's no createOrganisation here yet.
//
// ASSUMPTION (verify once Neon Auth is set up): the organization plugin's
// client methods and response shapes below match Better Auth's defaults, and
// the server lets owners and admins invite, change roles and remove members.

/** Called after anything that changes the signed-in user's memberships. Returns an unsubscribe function. */
export function onOrganisationsChange(listener: () => void): () => void {
  organisationListeners.add(listener);
  return () => organisationListeners.delete(listener);
}

function organisationsChanged(): void {
  cachedOrganisations = null;
  organisationListeners.forEach((listener) => listener());
}

/** Members and pending invites for one organisation. */
export async function getOrganisationDetails(organisationId: string): Promise<OrganisationDetails> {
  const org = unwrap(await client.organization.getFullOrganization({ query: { organizationId: organisationId } }));
  return {
    id: org.id,
    name: org.name,
    members: org.members.map((member) => ({
      id: member.id,
      userId: member.userId,
      name: member.user.name,
      email: member.user.email,
      role: member.role as OrgRole,
    })),
    invites: org.invitations
      .filter((invite) => invite.status === 'pending')
      .map((invite) => ({
        id: invite.id,
        email: invite.email,
        role: invite.role as OrgRole,
        expiresAt: new Date(invite.expiresAt).toISOString(),
      })),
  };
}

/**
 * Creates an invite and returns its ID. Neon Auth's invitation email is turned
 * off, so the inviter copies a message with inviteLink() and sends it themselves.
 */
export async function createInvite(organisationId: string, email: string, role: 'admin' | 'member'): Promise<string> {
  const invite = unwrap(await client.organization.inviteMember({ organizationId: organisationId, email, role }));
  return invite.id;
}

/** The link an invitee opens to accept, e.g. https://earthlingslearning.co.uk/map/?invite=abc. */
export function inviteLink(inviteId: string): string {
  return `${window.location.origin}${import.meta.env.BASE_URL}?invite=${encodeURIComponent(inviteId)}`;
}

export async function cancelInvite(inviteId: string): Promise<void> {
  unwrap(await client.organization.cancelInvitation({ invitationId: inviteId }));
}

/** Invite details for the signed-in invitee. Fails if it was sent to a different email or has expired. */
export async function getInvite(inviteId: string): Promise<InviteSummary> {
  const invite = unwrap(await client.organization.getInvitation({ query: { id: inviteId } }));
  return {
    id: invite.id,
    organisationName: invite.organizationName,
    inviterEmail: invite.inviterEmail,
    email: invite.email,
    role: invite.role as OrgRole,
  };
}

export async function acceptInvite(inviteId: string): Promise<void> {
  unwrap(await client.organization.acceptInvitation({ invitationId: inviteId }));
  organisationsChanged();
}

export async function declineInvite(inviteId: string): Promise<void> {
  unwrap(await client.organization.rejectInvitation({ invitationId: inviteId }));
}

export async function updateMemberRole(organisationId: string, memberId: string, role: 'admin' | 'member'): Promise<void> {
  unwrap(await client.organization.updateMemberRole({ organizationId: organisationId, memberId, role }));
}

export async function removeMember(organisationId: string, memberId: string): Promise<void> {
  unwrap(await client.organization.removeMember({ organizationId: organisationId, memberIdOrEmail: memberId }));
}

export async function leaveOrganisation(organisationId: string): Promise<void> {
  unwrap(await client.organization.leave({ organizationId: organisationId }));
  organisationsChanged();
}

/**
 * A JWT for the Data API's Authorization header: the user's when signed in,
 * otherwise an anonymous one (or null if Neon Auth won't give one).
 * Waits for the page's first session check, then caches the token until
 * shortly before it expires. The user's token comes from the jwt plugin's
 * /token endpoint (confirmed with Neon Auth).
 */
export async function getAccessToken(): Promise<string | null> {
  // SDK: not needed; the client adds the token to every query itself.
  await sessionChecked;
  if (!currentUser) return getAnonymousToken();
  if (cachedToken && cachedToken.expiresAt - 30_000 > Date.now()) {
    return cachedToken.value;
  }
  const { data, error } = await client.token();
  const token = data?.token;
  if (error || !token) {
    // Without this, requests would silently go out with no token and be treated as logged out.
    console.warn('Auth /token request failed:', error ?? data);
    throw new AuthError("Signed in, but couldn't get an access token for the map data. Try signing out and in again.");
  }
  cachedToken = { value: token, expiresAt: tokenExpiry(token) };
  return token;
}

/**
 * A token for signed-out visitors, so the Data API runs their requests as the
 * "anonymous" role. Requests made at the same moment share one fetch. If it
 * fails, requests go out without a token and are refused, as before.
 */
async function getAnonymousToken(): Promise<string | null> {
  if (cachedAnonymousToken && cachedAnonymousToken.expiresAt - 30_000 > Date.now()) {
    return cachedAnonymousToken.value;
  }
  anonymousTokenRequest ??= fetchAnonymousToken().finally(() => {
    anonymousTokenRequest = null;
  });
  return anonymousTokenRequest;
}

async function fetchAnonymousToken(): Promise<string | null> {
  // Responds with { token, expires_at }, per the SDK's anonymous-token plugin.
  const { data, error } = await client
    .$fetch<{ token: string }>('/token/anonymous', { method: 'GET' })
    .catch((networkError: unknown) => ({ data: null, error: networkError }));
  if (error || !data?.token) {
    console.warn('Auth /token/anonymous request failed:', error ?? data);
    return null;
  }
  cachedAnonymousToken = { value: data.token, expiresAt: tokenExpiry(data.token) };
  return data.token;
}

// Reads the exp claim without verifying; the Data API does the verification.
function tokenExpiry(token: string): number {
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return typeof payload.exp === 'number' ? payload.exp * 1000 : 0;
  } catch {
    return 0;
  }
}
