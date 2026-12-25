/** Parses the first-grant command; dry-run is the default. */
import { HrCapabilitySchema, IdSchema, type HrCapability } from '@cueq/contracts';

const USAGE =
  'Usage: --person <person id> --capability <name> [--capability <name> ...] --reason <text> [--apply]';

export function parseCapabilityBootstrapArgs(args: string[]) {
  const rest = args[0] === '--' ? args.slice(1) : [...args];
  const capabilities: HrCapability[] = [];
  let granteeId: string | undefined;
  let reason: string | undefined;
  let apply = false;
  while (rest.length) {
    const flag = rest.shift();
    if (flag === '--apply') apply = true;
    else if (flag === '--person') granteeId = IdSchema.parse(rest.shift());
    else if (flag === '--capability') capabilities.push(HrCapabilitySchema.parse(rest.shift()));
    else if (flag === '--reason') reason = rest.shift()?.trim();
    else throw new Error(USAGE);
  }
  if (!granteeId || !capabilities.length || !reason) throw new Error(USAGE);
  return { granteeId, capabilities, reason, apply };
}
