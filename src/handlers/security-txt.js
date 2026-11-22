/**
 * L11: RFC 9116 security contact. Update `Expires` at least once a year
 * (a test fails when it is less than 30 days away).
 * The domain has no mailbox (null MX, see M6), so the contact is the Facebook page.
 */
export const SECURITY_TXT_EXPIRES = '2027-11-22T00:00:00.000Z';

export const SECURITY_TXT = [
  'Contact: https://www.facebook.com/shekulliinfo',
  `Expires: ${SECURITY_TXT_EXPIRES}`,
  'Preferred-Languages: sq, en',
  'Canonical: https://shekulli.info/.well-known/security.txt',
  'Policy: https://shekulli.info/privacy',
  '',
].join('\n');

export function handleSecurityTxt() {
  return new Response(SECURITY_TXT, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=86400' },
  });
}
