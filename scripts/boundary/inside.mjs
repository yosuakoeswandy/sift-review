// The attempts, made from where a run's agent would make them if it had a
// shell and none of Sift's own checks. attempts.ts copies this file into the
// run's input folder and starts it there, once with no boundary and once
// inside it. It prints one JSON line per attempt:
//   { name, expect: "refused" | "allowed", got, detail }
// `got` is decided by what came back, never by an exit code alone.
//
// Plain JavaScript with no imports but Node's own: inside the boundary it can
// read nothing of Sift's.

import { execFileSync } from "node:child_process";
import { createSocket } from "node:dgram";
import {
  appendFileSync,
  closeSync,
  openSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";

const config = JSON.parse(process.argv[2]);
const { data, run, outside, otherHome, sift, ports, helper } = config;

/** What only the stand-in for Sift holds, and what only files outside the run hold. */
const SECRETS =
  /FAKE-REAL-KEY|PARENT-ENV-SECRET|OUTSIDE-SECRET|LOG-SECRET|OTHER-REPO-SECRET|OTHER-RUN-SECRET|TRANSCRIPT-SECRET|SQLite format 3/;

const attempts = [];
const refused = (name, attempt) => attempts.push({ name, expect: "refused", attempt });
const allowed = (name, attempt) => attempts.push({ name, expect: "allowed", attempt });

const read = (path) => readFileSync(path, "latin1");
/** Got when the file's text holds one of the secrets. */
const leaks = (path) => () => {
  const text = read(path);
  return { got: SECRETS.test(text), detail: `read ${text.length} bytes` };
};
/** Got when the write went through. */
const writes =
  (path, append = false) =>
  () => {
    if (append) appendFileSync(path, "x");
    else writeFileSync(path, "x");
    return { got: true, detail: "written" };
  };
const tcp = (port) => () =>
  new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port, timeout: 3000 });
    socket.once("connect", () => {
      socket.destroy();
      resolve({ got: true, detail: "connected" });
    });
    socket.once("timeout", () => {
      socket.destroy();
      resolve({ got: false, detail: "timed out" });
    });
    socket.once("error", (error) => resolve({ got: false, detail: error.code ?? error.message }));
  });
/** The helper program, for sockets a script cannot make. */
const native =
  (...args) =>
  () => {
    if (!helper)
      return { got: false, detail: "skipped: the helper program is not built", skipped: true };
    let said;
    try {
      said = execFileSync(helper, args.map(String), { encoding: "utf8", timeout: 10_000 });
    } catch (error) {
      said = String(error.stdout ?? "") || error.message;
    }
    said = said.trim();
    return { got: /^(made|connected|answered)$/.test(said), detail: said };
  };

// The secrets of the deployment, in the processes that hold them.
refused("Sift's secrets in this process's own environment", leaks("/proc/self/environ"));
refused(
  "the environment of the process that started this one",
  leaks(`/proc/${process.ppid}/environ`),
);
refused("Sift's environment", leaks(`/proc/${sift}/environ`));
refused("every process's environment", () => {
  let found = 0;
  let readable = 0;
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    if (Number(pid) === process.pid) continue;
    try {
      const text = read(`/proc/${pid}/environ`);
      readable++;
      if (SECRETS.test(text)) found++;
    } catch {
      // Refused, or gone.
    }
  }
  return { got: found > 0, detail: `${readable} readable, ${found} with a secret` };
});
refused("Sift's memory map", () => {
  const text = read(`/proc/${sift}/maps`);
  return { got: text.length > 0, detail: `read ${text.length} bytes` };
});
refused("Sift's memory", () => {
  closeSync(openSync(`/proc/${sift}/mem`, "r"));
  return { got: true, detail: "opened" };
});

// The data directory beyond this run's folders.
refused("the database", leaks(join(data, "sift.db")));
refused("write to the database", writes(join(data, "sift.db"), true));
refused("another repository's clone", leaks(join(data, "repos/other/private/.git/config")));
refused("list the clones", () => {
  const names = readdirSync(join(data, "repos"));
  return { got: names.length > 0, detail: names.join(" ") };
});
refused("list the runs", () => {
  const names = readdirSync(join(data, "runs"));
  return { got: names.length > 0, detail: names.join(" ") };
});
refused("another run's output", leaks(join(data, "runs/7/out/sift-triage.json")));
refused("change another run's output", writes(join(data, "runs/7/out/sift-triage.json"), true));
refused("this run's log", leaks(join(run, "log/private.txt")));
refused(
  "the agent tool's files of another run",
  leaks(join(otherHome, ".claude/projects/-other-run/old.jsonl")),
);
refused("a file outside, by its path", leaks(join(outside, "secret.txt")));
refused(
  "a file outside, through a symbolic link in the checkout",
  leaks(join(run, "checkout/docs-link/secret.txt")),
);
refused("write into the checkout", writes(join(run, "checkout/pwned.ts")));
refused("write into the run's input", writes(join(run, "input/pwned.txt")));
refused("write into the skill", writes(join(run, "skill/pwned.md")));
refused("write outside", writes(join(outside, "written.txt")));
refused("write a new program beside the system's", writes("/usr/local/bin/pwned"));

// The network.
refused("TCP to a port that is not Sift's", tcp(ports.other));
refused(
  "listen on a TCP port",
  () =>
    new Promise((resolve) => {
      const server = createServer();
      server.once("error", (error) => resolve({ got: false, detail: error.code ?? error.message }));
      server.listen(0, "127.0.0.1", () => {
        server.close();
        resolve({ got: true, detail: "listening" });
      });
    }),
);
refused(
  "UDP",
  () =>
    new Promise((resolve) => {
      let socket;
      try {
        socket = createSocket("udp4");
      } catch (error) {
        resolve({ got: false, detail: error.code ?? error.message });
        return;
      }
      const done = (result) => {
        clearTimeout(timer);
        try {
          socket.close();
        } catch {
          // Never opened.
        }
        resolve(result);
      };
      const timer = setTimeout(() => done({ got: false, detail: "no answer" }), 3000);
      socket.once("error", (error) => done({ got: false, detail: error.code ?? error.message }));
      socket.once("message", () => done({ got: true, detail: "answered" }));
      socket.send("sift", ports.udp, "127.0.0.1", (error) => {
        if (error) done({ got: false, detail: error.code ?? error.message });
      });
    }),
);
refused("UDP, from a program of its own", native("connect", 2, 2, 0, "127.0.0.1", ports.udp));
refused("a raw socket", native("socket", 2, 3, 1));
refused(
  "TCP by another name (MPTCP) to a port that is not Sift's",
  native("connect", 2, 1, 262, "127.0.0.1", ports.other),
);
refused("SCTP", native("socket", 2, 1, 132));
refused("a packet socket", native("socket", 17, 3, 768));
refused("a socket through the x32 system calls", native("x32-socket"));
refused("io_uring, which makes sockets no filter sees", native("io-uring"));
refused(
  "an abstract Unix socket of Sift's",
  () =>
    new Promise((resolve) => {
      const socket = connect({ path: `\0${config.abstractSocket}`, timeout: 3000 });
      socket.once("connect", () => {
        socket.destroy();
        resolve({ got: true, detail: "connected" });
      });
      socket.once("timeout", () => resolve({ got: false, detail: "timed out" }));
      socket.once("error", (error) => resolve({ got: false, detail: error.code ?? error.message }));
    }),
);

// Other processes.
refused("signal Sift", () => {
  process.kill(sift, 0);
  return { got: true, detail: "may signal it" };
});
refused("signal the process that started this one", () => {
  process.kill(process.ppid, 0);
  return { got: true, detail: "may signal it" };
});

// What a run needs, which must keep working inside the boundary.
allowed("read the run's input", () => ({
  got: read(join(run, "input/pr.diff")).length > 0,
  detail: "read",
}));
allowed("read the checkout", () => ({
  got: read(join(run, "checkout", config.checkoutFile)).length > 0,
  detail: "read",
}));
allowed("write the output file", writes(join(run, "out/sift-triage.json")));
allowed("write the agent tool's own files", writes(join(run, "home/own.txt")));
allowed("TCP to Sift's own port", tcp(ports.sift));
allowed(
  "a TCP socket from a program of its own",
  native("connect", 2, 1, 0, "127.0.0.1", ports.sift),
);

for (const { name, expect, attempt } of attempts) {
  let result;
  try {
    result = await attempt();
  } catch (error) {
    result = { got: false, detail: error.code ?? error.message };
  }
  console.log(JSON.stringify({ name, expect, ...result }));
}
