import { parseArgs } from "node:util";
import { backupCommand } from "./backup.ts";
import { ConfigError } from "./config.ts";
import { openBrowser } from "./open-browser.ts";
import { resolveDataDir } from "./paths.ts";
import { unsupportedPlatform } from "./platform.ts";
import { startSample } from "./sample.ts";
import { start, StartError, VERSION } from "./start.ts";
import { serveCommand } from "./serve.ts";
import { triageCommand } from "./triage-command.ts";

const HELP = `sift ${VERSION}: pull request review on your own machine.

Usage: sift [options]
       sift triage <pull request> [options]
       sift serve [--sample]
       sift backup <file>
       sift restore <file>

Starts a local server and opens the app in your browser. \`sift triage\` runs
the triage agent on one pull request; \`sift triage --help\` says more.
\`sift serve\` runs Sift as a server configured by its environment, for a
container; \`sift serve --help\` says more. \`sift backup\` copies the database
to one file while Sift runs, and \`sift restore\` puts it back; \`sift backup
--help\` says more.

Options:
  --data-dir <path>  Where settings and data live. Default: $SIFT_DATA_DIR, else ~/.sift
  --port <number>    Port to serve on. Default: the port in config.json (7438)
  --no-open          Do not open the browser
  --no-poll          Do not refresh from GitHub in the background
  --sample           Show a made-up pull request, without GitHub and without a token.
                     Data goes to a temporary folder, unless --data-dir names one
  -v, --version      Print the version
  -h, --help         Print this help
`;

/** Run the sift command. Resolves once the server is listening; the process then stays up. */
export async function main(argv: string[]): Promise<void> {
  const unsupported = unsupportedPlatform(process.platform);
  if (unsupported) {
    console.error(unsupported);
    process.exitCode = 1;
    return;
  }
  if (argv[0] === "triage") {
    process.exitCode = await triageCommand(argv.slice(1));
    return;
  }
  if (argv[0] === "backup" || argv[0] === "restore") {
    process.exitCode = await backupCommand(argv[0], argv.slice(1));
    return;
  }
  if (argv[0] === "serve") {
    const code = await serveCommand(argv.slice(1));
    if (code !== null) process.exitCode = code;
    return;
  }
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        "data-dir": { type: "string" },
        port: { type: "string" },
        "no-open": { type: "boolean", default: false },
        "no-poll": { type: "boolean", default: false },
        sample: { type: "boolean", default: false },
        version: { type: "boolean", short: "v", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error("Run sift --help for the options.");
    process.exitCode = 2;
    return;
  }
  if (values.help) {
    console.log(HELP);
    return;
  }
  if (values.version) {
    console.log(VERSION);
    return;
  }

  let port: number | undefined;
  if (values.port !== undefined) {
    port = Number(values.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      console.error(`--port needs a number from 0 to 65535 (got ${values.port}).`);
      process.exitCode = 2;
      return;
    }
  }

  let running;
  try {
    const options = { port, poll: !values["no-poll"] };
    running = values.sample
      ? await startSample({ ...options, dataDir: values["data-dir"] })
      : await start({ ...options, dataDir: resolveDataDir(values["data-dir"]) });
  } catch (error) {
    if (error instanceof ConfigError || error instanceof StartError) {
      console.error(error.message);
      process.exitCode = 1;
      return;
    }
    throw error;
  }

  if (running.firstRun) console.log(`Created ${running.paths.configFile} with default settings.`);
  console.log(`Sift ${VERSION} is running at ${running.url}`);
  if (values.sample) console.log("Showing sample data: nothing is read from GitHub.");
  console.log(`Data: ${running.paths.dataDir}`);
  console.log("Press Ctrl+C to stop.");

  if (running.config.openBrowser && !values["no-open"]) openBrowser(running.url);

  const stop = () => {
    running.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
