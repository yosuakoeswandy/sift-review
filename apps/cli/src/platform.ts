/**
 * Why Sift does not start on a platform, or null when it does.
 *
 * Sift is run and tested on macOS, and its tests also run on Linux. Nothing
 * in it has run on Windows, and it starts and stops the agent tool in ways
 * Windows does not have, so it says so instead of failing later.
 */
export function unsupportedPlatform(platform: NodeJS.Platform): string | null {
  if (platform === "win32") {
    return "Sift does not run on Windows. It runs on macOS.";
  }
  return null;
}
