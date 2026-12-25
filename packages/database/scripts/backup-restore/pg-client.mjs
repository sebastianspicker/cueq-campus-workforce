import { isAbsolute } from 'node:path';
import { URL } from 'node:url';

const SSL_MODES = new Set(['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full']);
const SSL_PARAMETERS = new Set(['sslmode', 'sslaccept', 'sslrootcert', 'sslcert', 'sslkey']);

const cannotHonour = (name) =>
  new Error(`Cannot honour "${name}" from DATABASE_URL in the PostgreSQL client container.`);

/**
 * Translates the TLS settings into libpq variables. DATABASE_URL may use Prisma's spelling,
 * where sslaccept=strict verifies the server and sslcert without sslkey is the server's CA.
 * Anything that would be silently weakened stops the run instead.
 */
function tlsSettings(parameters) {
  for (const name of parameters.keys()) {
    if (name.startsWith('ssl') && !SSL_PARAMETERS.has(name)) throw cannotHonour(name);
  }
  let mode = parameters.get('sslmode');
  if (mode !== null && !SSL_MODES.has(mode)) throw cannotHonour('sslmode');
  const accept = parameters.get('sslaccept');
  if (accept !== null && accept !== 'strict' && accept !== 'accept_invalid_certs') {
    throw cannotHonour('sslaccept');
  }

  const files = {};
  for (const name of ['sslrootcert', 'sslcert', 'sslkey']) {
    if (parameters.get(name)) files[name] = parameters.get(name);
  }
  if (files.sslcert && !files.sslkey && !files.sslrootcert) {
    files.sslrootcert = files.sslcert;
    delete files.sslcert;
  }
  if (accept === 'strict') {
    mode = 'verify-full';
    files.sslrootcert ??= 'system';
  }

  const variables = mode ? [`PGSSLMODE=${mode}`] : [];
  const mounts = [];
  for (const [name, path] of Object.entries(files)) {
    let value = path;
    if (!(name === 'sslrootcert' && path === 'system')) {
      // A comma would add options to the mount; a relative path means something else to Prisma.
      if (!isAbsolute(path) || path.includes(',')) throw cannotHonour(name);
      value = `/tls/${name}`;
      mounts.push(`type=bind,source=${path},target=${value},readonly`);
    }
    variables.push(`PG${name.toUpperCase()}=${value}`);
  }
  return { variables, mounts };
}

export function parseDatabaseUrl(databaseUrl) {
  const url = new URL(databaseUrl);
  const schema = url.searchParams.get('schema') ?? 'public';
  const pathname = url.pathname.startsWith('/') ? url.pathname.slice(1) : url.pathname;
  const database = pathname || 'postgres';
  const isLocalhost = url.hostname === 'localhost' || url.hostname === '127.0.0.1';

  return {
    schema,
    database,
    port: url.port || '5432',
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    host: isLocalhost ? 'host.docker.internal' : url.hostname,
    needsHostGateway: isLocalhost,
    tls: tlsSettings(url.searchParams),
  };
}

export function withDatabase(databaseUrl, database) {
  const url = new URL(databaseUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

export function withSchema(databaseUrl, schema) {
  const url = new URL(databaseUrl);
  url.searchParams.set('schema', schema);
  return url.toString();
}

function connectionArguments(connection, database) {
  return ['-h', connection.host, '-p', connection.port, '-U', connection.user, '-d', database];
}

export function createPgTools({ execFileSync, execFile, postgresClientImage }) {
  function dockerCommand(args, connection, tempDir) {
    const dockerArgs = ['run', '--rm'];
    if (connection.needsHostGateway) {
      dockerArgs.push('--add-host', 'host.docker.internal:host-gateway');
    }
    for (const variable of connection.tls.variables) dockerArgs.push('-e', variable);
    // --mount, unlike -v, fails on a missing file instead of creating a directory there.
    for (const mount of connection.tls.mounts) dockerArgs.push('--mount', mount);
    dockerArgs.push('-e', 'PGPASSWORD', '-v', `${tempDir}:/backup`, postgresClientImage, ...args);
    return [
      'docker',
      dockerArgs,
      { stdio: 'pipe', env: { ...process.env, PGPASSWORD: connection.password } },
    ];
  }

  // The client's own output may carry connection details, so it is not passed on.
  const failure = () => new Error('PostgreSQL client command failed.');

  function runPgTool(args, connection, tempDir) {
    try {
      execFileSync(...dockerCommand(args, connection, tempDir));
    } catch {
      throw failure();
    }
  }

  function runPsql(connection, database, sql, tempDir) {
    runPgTool(
      ['psql', ...connectionArguments(connection, database), '-v', 'ON_ERROR_STOP=1', '-c', sql],
      connection,
      tempDir,
    );
  }

  // Asynchronous: the transaction that exported the snapshot has to stay responsive.
  async function dumpSource(connection, tempDir, dumpPath, snapshotId) {
    const command = dockerCommand(
      [
        'pg_dump',
        ...connectionArguments(connection, connection.database),
        '--schema',
        connection.schema,
        '--format=custom',
        '--no-owner',
        '--no-privileges',
        `--snapshot=${snapshotId}`,
        '--file',
        dumpPath,
      ],
      connection,
      tempDir,
    );
    try {
      await execFile(...command);
    } catch {
      throw failure();
    }
  }

  function restoreDump(connection, database, tempDir, dumpPath) {
    runPgTool(
      [
        'pg_restore',
        ...connectionArguments(connection, database),
        '--clean',
        '--if-exists',
        '--no-owner',
        '--no-privileges',
        dumpPath,
      ],
      connection,
      tempDir,
    );
  }

  return { runPgTool, runPsql, dumpSource, restoreDump };
}
