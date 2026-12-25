/** CLI entrypoint for the first capability grants of a new installation. */
import { prisma } from '@cueq/database';
import { AuditHelper } from '../modules/audit/public.js';
import { bootstrapCapabilityGrants } from '../modules/people/public.js';
import type { PrismaService } from '../persistence/prisma.service.js';
import { parseCapabilityBootstrapArgs } from './capability-bootstrap-args.js';

async function main(): Promise<void> {
  try {
    const database = prisma as unknown as PrismaService;
    const report = await bootstrapCapabilityGrants(
      database,
      new AuditHelper(database),
      parseCapabilityBootstrapArgs(process.argv.slice(2)),
    );
    process.stdout.write(`${JSON.stringify(report)}\n`);
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : 'Bootstrap failed.'} Nothing was changed.\n`,
    );
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

void main();
