import { inviteLink, type OrgInvite } from './auth';
import { config } from './config';
import { ROLE_LABELS } from './roles';

const messageDateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

function withArticle(word: string): string {
  return `${/^[aeiou]/.test(word) ? 'an' : 'a'} ${word}`;
}

/**
 * The message an inviter copies and sends by hand (email, WhatsApp). Neon
 * Auth's own invitation email is turned off, so this is the only invite
 * people get. The steps match the button names in AcceptInviteDialog.
 */
export function inviteMessage(organisationName: string, invite: OrgInvite): string {
  return [
    `You’ve been invited to join ${organisationName} on ${config.siteName ? `the ${config.siteName} map` : 'the survey map'} as ${withArticle(ROLE_LABELS[invite.role].toLowerCase())}.`,
    '',
    `1. Open this link: ${inviteLink(invite.id)}`,
    `2. Sign in, or create an account, using ${invite.email}. The invite only works with this email address.`,
    `3. Choose “Join ${organisationName}”.`,
    '',
    `The invite expires on ${messageDateFormat.format(new Date(invite.expiresAt))}.`,
  ].join('\n');
}
