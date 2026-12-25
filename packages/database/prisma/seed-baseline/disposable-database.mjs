/** Refuses destructive seed operations unless the target database is clearly disposable. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const DISPOSABLE_NAME = /^cueq(_[a-z0-9_]+)?$/u;
const SEED_EMAIL_DOMAIN = '@cueq.local';

/** The "<hostname>/<database>" a URL really connects to, or null when that cannot be told. */
function targetOf(databaseUrl) {
  try {
    const url = new URL(databaseUrl);
    const name = decodeURIComponent(url.pathname.replace(/^\//u, ''));
    // libpq/Prisma let these override the URL host; multi-host URLs hide the real target.
    const redirectsHost =
      url.searchParams.has('host') ||
      url.searchParams.has('hostaddr') ||
      url.hostname.includes(',');
    return { host: url.hostname, name, redirectsHost };
  } catch {
    // A missing or unparseable URL is never disposable.
    return null;
  }
}

function isNamedByOverride(target, env) {
  return (
    !target.redirectsHost &&
    Boolean(target.name) &&
    env.CUEQ_DESTRUCTIVE_SEED_TARGET === `${target.host}/${target.name}`
  );
}

/**
 * Outside production, allows local databases named cueq or cueq_*; any other target needs
 * CUEQ_DESTRUCTIVE_SEED_TARGET set to exactly "<hostname>/<database>".
 */
export function assertDisposableDatabase(databaseUrl, env = process.env) {
  // A single-host installation has a local database called cueq too, so no override here.
  if (env.NODE_ENV === 'production') {
    throw new Error('Refusing destructive seed: NODE_ENV is production.');
  }
  const target = targetOf(databaseUrl);
  if (target && isNamedByOverride(target, env)) return;
  const host = target?.host ?? '<unknown>';
  const name = target?.name ?? '<unknown>';
  if (target && !target.redirectsHost && LOCAL_HOSTS.has(host) && DISPOSABLE_NAME.test(name)) {
    return;
  }
  throw new Error(
    `Refusing destructive seed: database "${name}" on host "${host}" is not a disposable local ` +
      `cueq database. Set CUEQ_DESTRUCTIVE_SEED_TARGET="${host}/${name}" to override.`,
  );
}

/**
 * Also looks inside: host and name cannot tell a test database from a real one, so every
 * person must come from the seed unless the override names this target.
 */
export async function assertSeedableDatabase(prisma, databaseUrl, env = process.env) {
  assertDisposableDatabase(databaseUrl, env);
  const target = targetOf(databaseUrl);
  if (isNamedByOverride(target, env)) return;
  const others = await prisma.person.count({
    where: { NOT: { email: { endsWith: SEED_EMAIL_DOMAIN } } },
  });
  if (others > 0) {
    throw new Error(
      `Refusing destructive seed: ${others} people have an email outside ${SEED_EMAIL_DOMAIN}. ` +
        `Set CUEQ_DESTRUCTIVE_SEED_TARGET="${target.host}/${target.name}" to delete them.`,
    );
  }
}
