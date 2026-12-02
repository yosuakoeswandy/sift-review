import { spawn } from "node:child_process";

/** Open a URL in the person's default browser. Failing to do so is not an error. */
export function openBrowser(url: string): void {
  const [command, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    child.on("error", () => {
      // No browser opener on this machine; the address is printed as well.
    });
    child.unref();
  } catch {
    // The address is printed as well; the person can open it by hand.
  }
}
