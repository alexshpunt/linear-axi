import { AxiError, parseFlags, usage } from "#axi/args.ts";
import { renderToon } from "#axi/format.ts";
import { dispatchCommandGroup } from "#axi/lib/cli-helpers.ts";
import { ask, confirm, requirePerson } from "#axi/lib/person.ts";
import type { ConnectionStatus, SavedConnection } from "#axi/managed-connection.ts";
import { NamedConnections } from "#axi/named-connections.ts";
import type { InputRecord, ParsedFlags, Runtime } from "#axi/types.ts";
import { accountsHelp } from "./help.ts";
import { browserLogin } from "./managed-auth.ts";

const LOGIN_TIMEOUT_MS = 300_000;
const ADD_HELP = "Ask the user to run `linear-axi accounts add <name>`";
const USE_HELP = "Ask the user to run `linear-axi accounts use <name>`";

/** Agents read the active account; every other action needs the user. */
export async function accountsCommand(args: string[], runtime: Runtime): Promise<string> {
  const { connection } = runtime;
  if (!(connection instanceof NamedConnections))
    throw new AxiError("operational", "Linear accounts are unavailable", []);
  const byPerson =
    (
      handler: (rest: string[], connection: NamedConnections, runtime: Runtime) => Promise<string>,
    ) =>
    (rest: string[]) => {
      if (rest.includes("--help")) return accountsHelp();
      requirePerson(runtime);
      return handler(rest, connection, runtime);
    };
  try {
    return await dispatchCommandGroup(args.length > 0 ? args : ["status"], {
      name: "accounts",
      help: accountsHelp,
      handlers: {
        status: (rest: string[]) => {
          if (rest.includes("--help")) return accountsHelp();
          input(rest, 0);
          return showActive(connection);
        },
        list: byPerson(list),
        add: byPerson(add),
        use: byPerson(use),
        reset: byPerson(reset),
        rename: byPerson(rename),
        remove: byPerson(remove),
      },
      unknownHelp: ["Run `linear-axi accounts --help`"],
    });
  } catch (error) {
    throw accountError(error);
  }
}

/** Parse the names and flags of one action and refuse everything that it does not know. */
function input(args: string[], names: number, flags: string[] = []): ParsedFlags {
  const parsed = parseFlags(args, { boolean: flags });
  const unknown = Object.keys(parsed).find((key) => key !== "positionals" && !flags.includes(key));
  if (unknown || parsed.positionals.length !== names)
    throw usage(unknown ? `unknown flag: --${unknown}` : `expected ${names} account name(s)`, [
      "Run `linear-axi accounts --help`",
    ]);
  return parsed;
}

function describe(account: ConnectionStatus): InputRecord {
  return {
    account: account.name,
    workspace: account.identity?.workspace.name,
    user: account.identity?.name,
    method: account.method,
    state: account.state,
    files: account.capabilities.storage,
    graphql: account.capabilities.native,
  };
}

async function showActive(connection: NamedConnections): Promise<string> {
  const { status, selectedBy } = await connection.active();
  if (status.state === "legacy")
    return renderToon({
      account: "none saved; Linear is reached with the credentials of the environment",
      help: [ADD_HELP],
    });
  if (!status.connectionId) return renderToon({ account: "none", help: [USE_HELP, ADD_HELP] });
  return renderToon({ ...describe(status), selectedBy });
}

async function list(args: string[], connection: NamedConnections): Promise<string> {
  input(args, 0);
  const { connectionId, defaultConnectionId, connections = [] } = await connection.list();
  return renderToon({
    accounts: connections.map((account) => ({
      ...describe(account),
      default: account.connectionId === defaultConnectionId,
      active: account.connectionId === connectionId,
    })),
    ...(connections.length > 0 ? {} : { help: ["Run `linear-axi accounts add <name>`"] }),
  });
}

async function find(connection: NamedConnections, name: string): Promise<SavedConnection> {
  const { connections = [] } = await connection.list();
  const account = connections.find((row) => row.name.toLowerCase() === name.toLowerCase());
  if (!account)
    throw new AxiError("not_found", `account not found: ${name}`, [
      "Run `linear-axi accounts list`",
    ]);
  return account;
}

async function add(
  args: string[],
  connection: NamedConnections,
  runtime: Runtime,
): Promise<string> {
  const methods = ["browser", "manual", "app"];
  const parsed = input(args, 1, methods);
  const [name] = parsed.positionals;
  if (methods.filter((method) => parsed[method]).length > 1)
    throw usage("use only one of --browser, --manual and --app", [
      "Run `linear-axi accounts --help`",
    ]);
  let status: ConnectionStatus;
  if (parsed.app) status = await connection.connectInstalledApp({ name });
  else if (parsed.browser || parsed.manual)
    status = await signIn(connection, runtime, name, parsed.manual === true);
  else {
    const token = await ask(
      runtime,
      "Create a personal API key: Linear settings, Security & access. Paste it here (hidden): ",
      { secret: true },
    );
    status = await connection.importCredential({ type: "api-key", token, name });
  }
  // The only account has no rival, so the user does not have to select it separately.
  const { connections = [] } = await connection.list();
  const first = connections.length === 1;
  if (first) await connection.setDefault(connections[0].connectionId);
  return renderToon({
    ...describe(status),
    default: first,
    ...(first
      ? {}
      : {
          help: [
            `Run \`linear-axi accounts use "${name}"\` to use it; add --project for one repository`,
          ],
        }),
  });
}

async function signIn(
  connection: NamedConnections,
  runtime: Runtime,
  name: string,
  manual: boolean,
): Promise<ConnectionStatus> {
  const login = { actor: "user" as const, scopes: ["read", "write"], name };
  if (!manual)
    return browserLogin(connection, login, LOGIN_TIMEOUT_MS, ({ url }) => {
      runtime.stdout.write(`Open this address in a browser and sign in:\n${url}\n`);
    });
  const start = await connection.beginLogin(login);
  try {
    runtime.stdout.write(`Open this address in a browser and sign in:\n${start.url}\n`);
    const callbackUrl = await ask(
      runtime,
      "The browser then opens an address that does not load. Paste that address here (hidden): ",
      { secret: true },
    );
    return await connection.finishLogin({ callbackUrl });
  } catch (error) {
    await connection.cancelLogin(start.epoch);
    throw error;
  }
}

async function use(
  args: string[],
  connection: NamedConnections,
  runtime: Runtime,
): Promise<string> {
  const parsed = input(args, 1, ["project"]);
  const account = await find(connection, parsed.positionals[0]);
  const target = parsed.project
    ? "this repository and all its worktrees"
    : "all projects without their own account";
  await confirm(runtime, `Use the account "${account.name}" for ${target}?`);
  if (parsed.project) await connection.setProjectAccount(account.connectionId);
  else await connection.setDefault(account.connectionId);
  return renderToon({ account: account.name, usedFor: target });
}

async function reset(
  args: string[],
  connection: NamedConnections,
  runtime: Runtime,
): Promise<string> {
  input(args, 0);
  await confirm(runtime, "Use the default account for this repository again?");
  await connection.setProjectAccount(null);
  return showActive(connection);
}

async function rename(args: string[], connection: NamedConnections): Promise<string> {
  const [current, next] = input(args, 2).positionals;
  const account = await find(connection, current);
  await connection.rename(account.connectionId, next);
  return renderToon({ account: next, previousName: account.name });
}

async function remove(
  args: string[],
  connection: NamedConnections,
  runtime: Runtime,
): Promise<string> {
  const account = await find(connection, input(args, 1).positionals[0]);
  await confirm(
    runtime,
    `Remove the account "${account.name}" from this computer? Projects that use it stop working until you select another account.`,
  );
  await connection.remove(account.connectionId);
  return renderToon({
    removed: account.name,
    note: "Its key or sign-in is still valid in Linear. Revoke it in the Linear settings.",
  });
}

const MESSAGES: Readonly<Record<string, [message: string, ...help: string[]] | undefined>> = {
  LINEAR_AUTH_NAME_EXISTS: [
    "An account with this name exists already",
    "Run `linear-axi accounts list`",
  ],
  LINEAR_AUTH_CONNECTION_REMOVED: [
    "The account that is selected here was removed, and no other account is used instead",
    USE_HELP,
  ],
  LINEAR_AUTH_NO_REPOSITORY: [
    "The current directory is not in a Git repository",
    "Go to the repository and run the command again",
  ],
  LINEAR_AUTH_INVALID_CREDENTIAL: ["Linear refused the key or the sign-in. Nothing was saved"],
  LINEAR_AUTH_INPUT_INVALID: ["The name, the key or the address is not valid. Nothing was saved"],
  LINEAR_AUTH_CALLBACK_TIMEOUT: [
    "The sign-in was not finished in 5 minutes. Nothing was saved",
    "Use --manual if the browser runs on another computer",
  ],
  LINEAR_AUTH_CALLBACK_BUSY: [
    "Another program uses the sign-in port. Nothing was saved",
    "Use --manual to sign in without the port",
  ],
};

function accountError(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const known = MESSAGES[error.message];
  if (!known) return error;
  const [message, ...help] = known;
  return new AxiError("operational", message, help);
}
