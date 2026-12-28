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

/** For a relay that hands its files to a web server too, which then has to send them with the same headers. */
export function webHeaders(path: string, scheme: "http" | "https"): Record<string, string> {
  const always = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
  if (path.endsWith(".html")) {
    return {
      ...always,
      // no-transform, because a proxy in front may add things to pages. Cloudflare adds a script that counts visitors.
      "Cache-Control": "no-cache, no-transform",
      "Content-Security-Policy": contentSecurityPolicy(scheme),
      "Permissions-Policy": PERMISSIONS,
      "X-Frame-Options": "DENY",
      // Browsers ignore it on plain HTTP, and complain.
      ...(scheme === "https" && { "Cross-Origin-Opener-Policy": "same-origin" }),
    };
  }
  // Vite puts a hash of the content in the names under /assets/.
  const life = path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "public, max-age=3600";
  return { ...always, "Cache-Control": life };
}

export async function serveFile(
  assets: Assets,
  path: string,
  request: Request,
  scheme: "http" | "https",
): Promise<Response | null> {
  const found = await assets.get(path, request);
  if (!found) return null;
  const response = new Response(found.body, found);
  for (const [name, value] of Object.entries(webHeaders(path, scheme))) response.headers.set(name, value);
  return response;
}
