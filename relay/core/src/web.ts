import type { Assets } from "./host.ts";

/**
 * The page comes from one relay and may have to talk to another (the `r` of a
 * pairing link), and posters come from anywhere, so those stay open to any
 * secure origin. WebRTC is not covered by a content security policy.
 */
function contentSecurityPolicy(scheme: "http" | "https"): string {
  // A page on plain HTTP is a development or home relay, which its socket is on as well.
  const plain = scheme === "http" ? " http: ws:" : "";
  return [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self'",
    "font-src 'self'",
    "img-src 'self' https: data: blob:",
    "media-src 'self' blob:",
    `connect-src 'self' https: wss:${plain}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

const PERMISSIONS = [
  "display-capture=(self)",
  "camera=(self)",
  "microphone=(self)",
  "geolocation=()",
  "payment=()",
  "usb=()",
  "serial=()",
  "bluetooth=()",
  "hid=()",
  "midi=()",
].join(", ");

export async function serveFile(
  assets: Assets,
  path: string,
  request: Request,
  scheme: "http" | "https",
): Promise<Response | null> {
  const found = await assets.get(path, request);
  if (!found) return null;
  const response = new Response(found.body, found);
  const { headers } = response;
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  if (path.endsWith(".html")) {
    headers.set("Cache-Control", "no-cache");
    headers.set("Content-Security-Policy", contentSecurityPolicy(scheme));
    headers.set("Permissions-Policy", PERMISSIONS);
    headers.set("X-Frame-Options", "DENY");
    // Browsers ignore it on plain HTTP, and complain.
    if (scheme === "https") headers.set("Cross-Origin-Opener-Policy", "same-origin");
  } else if (path.startsWith("/assets/")) {
    // Vite puts a hash of the content in these names.
    headers.set("Cache-Control", "public, max-age=31536000, immutable");
  } else {
    headers.set("Cache-Control", "public, max-age=3600");
  }
  return response;
}
