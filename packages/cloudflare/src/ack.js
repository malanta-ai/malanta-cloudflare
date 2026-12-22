// The "continue for one hour" acknowledgment cookie, set when a user continues past a warning page.
// Secure only over HTTPS: a browser drops a Secure cookie that arrives over plain HTTP, and the user would then
// get the warning page again after every Continue on a site without HTTPS.
export const ACK_COOKIE = "__malanta_ack";
export const ACK_SECONDS = 3600;

export function ackCookie(value, https) {
  return `${ACK_COOKIE}=${value}; Path=/; Max-Age=${ACK_SECONDS};${https ? " Secure;" : ""} HttpOnly; SameSite=Lax`;
}
