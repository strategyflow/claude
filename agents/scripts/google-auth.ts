// One-time Google sign-in: prints the refresh token to put in .env as GOOGLE_REFRESH_TOKEN.
// Needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET from an OAuth client of type "Desktop app".
const id = process.env.GOOGLE_CLIENT_ID;
const secret = process.env.GOOGLE_CLIENT_SECRET;
if (!id || !secret) {
  console.error("Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env first.");
  process.exit(1);
}
const SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.compose", // drafts only; the agents have no send tool
  "https://www.googleapis.com/auth/calendar.readonly",
];
const port = 8765;
const redirect = `http://127.0.0.1:${port}/callback`;
const state = crypto.randomUUID();
const url = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
  client_id: id,
  redirect_uri: redirect,
  response_type: "code",
  scope: SCOPES.join(" "),
  access_type: "offline",
  prompt: "consent",
  state,
})}`;

const done = Promise.withResolvers<string>();
const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  async fetch(req) {
    const u = new URL(req.url);
    if (u.pathname !== "/callback") return new Response("Not found", { status: 404 });
    if (u.searchParams.get("state") !== state) return new Response("State mismatch", { status: 400 });
    const code = u.searchParams.get("code");
    if (!code) return new Response(`Sign-in failed: ${u.searchParams.get("error") ?? "no code"}`, { status: 400 });
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code, client_id: id, client_secret: secret, redirect_uri: redirect, grant_type: "authorization_code" }),
    });
    const j = (await res.json()) as { refresh_token?: string; error?: string };
    if (!j.refresh_token) {
      done.reject(new Error(j.error ?? "no refresh token returned"));
      return new Response("Something went wrong; see the terminal.");
    }
    done.resolve(j.refresh_token);
    return new Response("Signed in. You can close this tab and go back to the terminal.");
  },
});

console.log(`Open this link, sign in with the Google account the agents should read:\n\n${url}\n`);
try {
  const token = await done.promise;
  console.log(`Add this line to .env:\n\nGOOGLE_REFRESH_TOKEN=${token}\n`);
} catch (e) {
  console.error(`Sign-in failed: ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  server.stop();
}
