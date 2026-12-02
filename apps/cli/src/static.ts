// Serves the built web app: its files, and index.html for every other path so
// that client-side routes such as /acme/shop/pull/88 load the app.

import { readFile, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import type { Context } from "hono";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

const NOT_BUILT = `<!doctype html>
<meta charset="utf-8">
<title>Sift</title>
<body style="font: 15px system-ui, sans-serif; margin: 48px auto; max-width: 480px; padding: 0 16px">
<h1 style="font-size: 18px">The Sift web app is not built yet</h1>
<p>Run <code>pnpm build</code> in the repository, then reload this page.</p>
</body>
`;

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** A handler for GET requests that are not API calls. */
export function staticFiles(webDir: string) {
  const root = resolve(webDir);

  return async (c: Context): Promise<Response> => {
    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(c.req.url).pathname);
    } catch {
      return c.text("Bad request", 400);
    }
    const target = resolve(join(root, pathname));
    // Never serve anything outside the web app's folder.
    const inside = target === root || target.startsWith(root + sep);
    if (!inside || pathname.includes("\0")) return c.text("Not found", 404);

    if (target !== root && (await isFile(target))) {
      const type = CONTENT_TYPES[extname(target).toLowerCase()] ?? "application/octet-stream";
      // Vite puts a content hash in the names under /assets, so they never change.
      const cache = pathname.startsWith("/assets/")
        ? "public, max-age=31536000, immutable"
        : "no-cache";
      const body = await readFile(target);
      return c.body(body, 200, { "Content-Type": type, "Cache-Control": cache });
    }
    if (pathname.startsWith("/assets/")) return c.text("Not found", 404);

    const index = join(root, "index.html");
    if (!(await isFile(index))) return c.html(NOT_BUILT, 503);
    return c.html(await readFile(index, "utf8"), 200, { "Cache-Control": "no-cache" });
  };
}
