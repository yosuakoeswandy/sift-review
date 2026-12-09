// What surrounds the agent tool's process, besides the tool's own rules and
// Sift's checks: nothing (one person's Sift, where the agent has that person's
// rights anyway), or a boundary of the Linux kernel (a shared Sift), set up by
// the launcher in ../boundary. docs/architecture.md, section 7 (Security).

import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { capture } from "./process.ts";
import type { SessionOptions } from "./types.ts";

/** What a run may reach from inside a boundary. */
export interface BoundaryGrants {
  /** Folders to read and execute beneath, besides the system's own. */
  read: string[];
  /** Folders to do anything beneath. */
  write: string[];
  /** The TCP ports it may connect to. It may listen on none. */
  connect: number[];
  /**
   * Leave the network as it is, for a tool that reaches its model's API
   * itself. `connect` is then unused.
   */
  openNetwork?: boolean;
}

export type BoundaryCheck =
  /** `detail` names what holds, such as the kernel's Landlock ABI. */
  { ok: true; detail: string | null } | { ok: false; message: string };

export interface Boundary {
  readonly name: "none" | "landlock";
  /** Whether this host can set it up; if not, what the host lacks. */
  check(): Promise<BoundaryCheck>;
  /** The command that starts `command` inside the boundary. */
  wrap(
    command: string,
    args: string[],
    grants: BoundaryGrants,
  ): { command: string; args: string[] };
}

/** No boundary: the command starts as it is. */
export const noBoundary: Boundary = {
  name: "none",
  check: () => Promise.resolve({ ok: true, detail: null }),
  wrap: (command, args) => ({ command, args }),
};

/** Where the image builds the launcher from ../boundary/sift-boundary.c. */
export const BOUNDARY_LAUNCHER = fileURLToPath(
  new URL("../boundary/build/sift-boundary", import.meta.url),
);

/**
 * What every program needs to start: the system's programs, libraries and
 * configuration, to read. /proc is in it, and the kernel still refuses the
 * memory and environment of processes outside the boundary.
 */
const SYSTEM_READ = ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc", "/proc", "/dev"];
const SYSTEM_WRITE = ["/dev/null"];

export interface LandlockOptions {
  /** The launcher program; the one the image builds by default. */
  launcher?: string;
  /** The platform, for the message when it is not Linux. */
  platform?: NodeJS.Platform;
}

/**
 * Landlock and a seccomp filter, applied by the launcher before it starts the
 * command: the files of `grants`, TCP to the ports of `grants`, no other
 * socket, and no signal to a process outside. Needs no privilege.
 */
export function landlockBoundary(options: LandlockOptions = {}): Boundary {
  const launcher = options.launcher ?? BOUNDARY_LAUNCHER;
  const platform = options.platform ?? process.platform;
  // The kernel does not change under a running process: asked once.
  let probed: Promise<BoundaryCheck> | null = null;
  return {
    name: "landlock",

    check: () => (probed ??= probe()),

    wrap(command, args, grants) {
      const flags = [
        ...[...SYSTEM_READ, ...grants.read].flatMap((path) => ["--ro", path]),
        ...[...SYSTEM_WRITE, ...grants.write].flatMap((path) => ["--rw", path]),
        ...(grants.openNetwork
          ? ["--open-network"]
          : [...new Set(grants.connect)].flatMap((port) => ["--connect", String(port)])),
      ];
      return { command: launcher, args: [...flags, "--", command, ...args] };
    },
  };

  async function probe(): Promise<BoundaryCheck> {
    if (platform !== "linux") {
      return {
        ok: false,
        message: `The boundary around a run is a feature of the Linux kernel (Landlock), and this is ${platform === "darwin" ? "macOS" : platform}. Run Sift's container image on a Linux host.`,
      };
    }
    const answer = await capture(launcher, ["--probe"], {});
    if (answer.startError) {
      return {
        ok: false,
        message:
          answer.startError === "ENOENT"
            ? `The launcher that sets up the boundary around a run is not built (${launcher}). Sift's container image builds it; outside the image, compile packages/agent/boundary/sift-boundary.c to that path.`
            : `The launcher that sets up the boundary around a run could not be started (${answer.startError}).`,
      };
    }
    const lines = answer.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const abi = Number(/^landlock-abi (\d+)$/.exec(lines[0] ?? "")?.[1] ?? Number.NaN);
    if (answer.code === 0 && lines.at(-1) === "ok" && Number.isInteger(abi)) {
      return { ok: true, detail: `Landlock ABI ${abi} and a seccomp filter` };
    }
    const lacks = lines.find((line) => !line.startsWith("landlock-abi ") && line !== "ok");
    return {
      ok: false,
      message: `This host cannot set up the boundary around a run: ${lacks ?? "the launcher ended without saying why"}. Sift needs a Linux kernel of 6.12 or newer with Landlock enabled, and a container runtime whose seccomp profile allows Landlock's system calls, as Docker's default does.`,
    };
  }
}

/**
 * What a run's agent tool may reach: the checkout and the run's folders to
 * read, the folder of its one output file and its own home to write, and the
 * ports of Sift's tool server and of `alsoConnect`, such as the key proxy.
 */
export function runGrants(
  session: Pick<SessionOptions, "cwd" | "readDirs" | "writeFile" | "home" | "toolServer">,
  alsoConnect: string[] = [],
): BoundaryGrants {
  const server = session.toolServer;
  return {
    read: [session.cwd, ...session.readDirs],
    write: [dirname(session.writeFile), ...(session.home ? Object.values(session.home) : [])],
    connect: [
      ...(server ? [server.url] : []),
      ...(server?.fileToolCheck ? [server.fileToolCheck.url] : []),
      ...alsoConnect,
    ].map(portOf),
  };
}

/** The port of an address on this machine, such as Sift's tool server's. */
function portOf(url: string): number {
  const parsed = new URL(url);
  return Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
}
