import { asRecord, type InputRecord, type Runtime } from "#axi/types.ts";
import { optionalText, requireText } from "./command-input.ts";
import { parseFlags, usage } from "#axi/args.ts";
import {
  collectKnownArgs,
  dispatchCommandGroup,
  formatCommandArg,
  rejectIdOnCreate,
  rejectUnknownFlags,
} from "#axi/lib/cli-helpers.ts";
import { compactLabel } from "#axi/lib/linear-format.ts";
import { asArray, extractData } from "#axi/lib/mcp-tools.ts";
import { groupHelp, labelCreateHelp } from "./help.ts";
import { aliasListCommand } from "./list-resource.ts";
import { ensureLabelDoesNotExist, getTeamDetail, notFound, renderMutation } from "./shared.ts";

const LABEL_CREATE_HELP = ['Run `linear-axi labels create --name "<name>" --team "<team>"`'];

export async function labelCommand(args: string[], runtime: Runtime) {
  return dispatchCommandGroup(args, {
    name: "labels",
    help: () => groupHelp("labels", ["list", "create"]),
    handlers: {
      list: (rest) => aliasListCommand("labels", rest, runtime),
      create: (rest) => createLabelCommand(rest, runtime),
    },
    unknownHelp: ["Run `linear-axi labels list`", ...LABEL_CREATE_HELP],
  });
}

async function createLabelCommand(args: string[], runtime: Runtime) {
  const parsed = parseFlags(args, {
    boolean: ["help"],
    example: 'labels create --name "Billing" --team ENG',
  });
  if (parsed.help) return labelCreateHelp();
  rejectIdOnCreate("label", LABEL_CREATE_HELP, parsed);
  rejectUnknownFlags(parsed, "labels create", [
    "help",
    "name",
    "team",
    "teamId",
    "parent",
    "description",
    "color",
  ]);
  const name = requireText(parsed.name, "creating a label requires --name", LABEL_CREATE_HELP);
  const team = optionalText(parsed.teamId) ?? optionalText(parsed.team);
  const parent = optionalText(parsed.parent);

  // Linear takes only the id of a team, and its refusals do not name the wrong input.
  const teamId = team ? await findTeamId(team, runtime) : undefined;
  const group = parent ? await findLabelGroup(parent, teamId, runtime) : undefined;
  await ensureLabelDoesNotExist(name, teamId, runtime);
  return renderMutation(runtime, {
    tool: "create_issue_label",
    args: {
      ...collectKnownArgs(parsed, ["name", "description", "color"]),
      ...(teamId ? { teamId } : {}),
      ...(group ? { parent: group.id } : {}),
    },
    help: ["Run `linear-axi labels list --team <team>` to see the labels and their groups"],
    render: (label) => ({ label: compactLabel({ ...asRecord(label), parent: group?.name }) }),
  });
}

async function findTeamId(team: string, runtime: Runtime): Promise<unknown> {
  const detail = await getTeamDetail(team, runtime);
  if (!detail) throw notFound("team", team, ["Run `linear-axi teams list` to find the team"]);
  return detail.id;
}

async function findLabelGroup(
  group: string,
  teamId: unknown,
  runtime: Runtime,
): Promise<InputRecord> {
  const listed = await runtime.client.callTool("list_issue_labels", {
    ...(teamId ? { team: teamId } : {}),
    includeGroups: true,
    limit: 250,
  });
  const wanted = group.toLocaleLowerCase();
  const found = asArray(extractData(listed)).filter(
    (label) =>
      label.isGroup !== false &&
      (label.id === group || String(label.name).toLocaleLowerCase() === wanted),
  );
  if (found.length > 1)
    throw usage(`several label groups are named ${group}`, [
      `Pass one of these ids as --parent: ${found.map((label) => String(label.id)).join(", ")}`,
    ]);
  if (!found[0])
    throw notFound("label group", group, [
      teamId
        ? "Run `linear-axi labels list --team <team>` to see the group of each label in the column parent"
        : `Add --team <team> if the group ${formatCommandArg(group)} belongs to a team`,
    ]);
  return found[0];
}
