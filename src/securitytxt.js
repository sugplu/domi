// GET /.well-known/security.txt (RFC 9116): where to report a security or privacy hole in Domi.
// Expires must be less than a year away; a test fails when it is within 30 days, so renew it here before then.

export const SECURITY_TXT_PATH = "/.well-known/security.txt";
export const SECURITY_TXT_EXPIRES = "2027-11-01T08:00:00.000Z";

export const SECURITY_TXT = [
  "# Domi, the Dominares AI. Found a security or privacy hole? Thank you: write to us.",
  "Contact: mailto:support@dominares.org",
  `Expires: ${SECURITY_TXT_EXPIRES}`,
  "Preferred-Languages: en, es",
  "Canonical: https://domi.dominares.org/.well-known/security.txt",
  "Policy: https://domi.dominares.org/anonymous",
  "",
].join("\n");

export function securityTxtResponse() {
  return new Response(SECURITY_TXT, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=3600" } });
}
