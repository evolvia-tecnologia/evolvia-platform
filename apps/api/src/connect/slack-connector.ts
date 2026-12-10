import { postWebhook } from '../webhook-transport';
import type { ConfirmedRegistrationNotice } from '../integration-foundation.policy';

export function validateSlackWebhook(value: unknown): string {
  // Only the canonical Slack commercial incoming-webhook endpoint. Never echo the URL.
  if (typeof value !== 'string' || value.length > 300 || !/^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9_-]{1,80}\/[A-Za-z0-9_-]{1,80}\/[A-Za-z0-9_-]{1,120}$/u.test(value)) {
    throw new Error('Invalid Slack incoming webhook.');
  }
  return value;
}
export function slackRegistrationMessage(notice: Pick<ConfirmedRegistrationNotice, 'slug' | 'protocol'>) {
  if (!notice || typeof notice.slug !== 'string' || typeof notice.protocol !== 'string' || !/^[A-Za-z0-9_-]{1,150}$/u.test(notice.slug) || !/^EVO-[A-F0-9]{16}$/u.test(notice.protocol)) {
    throw new Error('Invalid registration notice.');
  }
  // No name, email, document, payment data, or registration answers.
  return { text: 'Evolvia: inscrição confirmada em ' + notice.slug + '. Protocolo: ' + notice.protocol, mrkdwn: false, unfurl_links: false, unfurl_media: false };
}
export type SlackDeliveryOutcome = 'DELIVERED' | 'REJECTED' | 'RATE_LIMITED' | 'UNKNOWN';
export async function sendSlackRegistration(
  secret: string,
  notice: Pick<ConfirmedRegistrationNotice, 'slug' | 'protocol'>,
  post: typeof postWebhook = postWebhook,
): Promise<SlackDeliveryOutcome> {
  const url = validateSlackWebhook(secret);
  const body = JSON.stringify(slackRegistrationMessage(notice));
  try {
    const status = await post(url, body, { 'content-type': 'application/json', 'user-agent': 'Evolvia-Connect/1' });
    if (status === 200) return 'DELIVERED';
    if (status === 429) return 'RATE_LIMITED';
    if (status >= 400 && status < 500 && status !== 408) return 'REJECTED';
    return 'UNKNOWN';
  } catch {
    // Never surface provider errors containing the secret URL. A timeout is not proof of non-delivery.
    return 'UNKNOWN';
  }
}
