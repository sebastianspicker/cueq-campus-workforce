const SCOPED_OPERATION =
  /^\/v1\/(dashboard\/week|bookings(?:\/|$)|absences(?:\/|$)|calendar\/team|leave-balance\/me|leave-adjustments(?:\/|$)|oncall(?:\/|$)|rosters\/current$|workflows\/(?:booking-corrections|missing-bookings|shift-swaps|overtime-approvals)$)/;
const ROSTER_ASSIGNMENT = /^\/v1\/rosters\/[^/]+\/shifts\/[^/]+\/assignments(?:\/|$)/;
const UNIT_ON_CALL = /^\/v1\/oncall\/(?:rotations|deployments)$/;
const CLOSING_CORRECTION = /^\/v1\/closing-periods\/[^/]+\/corrections\/bookings$/;

const NO_WORKFLOW_RECORDS = new Set([
  'booking-corrections',
  'missing-bookings',
  'shift-swaps',
  'overtime-approvals',
  'delegations',
  'policies',
]);

function isWorkflowRecord(route: string) {
  return (
    /^\/v1\/workflows\/(?:inbox|[^/]+(?:\/decision)?)$/.test(route) &&
    !NO_WORKFLOW_RECORDS.has(route.split('/')[3] ?? '')
  );
}

function targetContext(
  url: URL,
  body: Record<string, unknown>,
  assignmentId: string | null,
  personId: string | null,
) {
  const targetPerson = body.personId ?? body.fromPersonId ?? url.searchParams.get('personId');
  const otherPerson = Boolean(targetPerson && targetPerson !== personId);
  // Managers never supply their own appointment as another person's appointment.
  const targetAssignment =
    body.assignmentId ??
    url.searchParams.get('assignmentId') ??
    (otherPerson ? null : assignmentId);
  if (!targetAssignment && !otherPerson) throw new Error('ASSIGNMENT_REQUIRED');
  return targetAssignment;
}

function resolvesExistingRecord(route: string, method: string, body: Record<string, unknown>) {
  if (body.assignmentId) return false;
  return (
    (method === 'POST' && /^\/v1\/absences\/[^/]+\/(?:remove-days|cancel)$/.test(route)) ||
    (method === 'POST' && /^\/v1\/oncall\/deployments\/[^/]+\/remove$/.test(route)) ||
    (['PATCH', 'DELETE'].includes(method) &&
      /^\/v1\/oncall\/(?:rotations|deployments)\/[^/]+$/.test(route)) ||
    (method === 'POST' && route === '/v1/workflows/booking-corrections')
  );
}

/** Narrow allowlist for existing operational features; organization reads stay whole. */
export function assignmentRequestTarget(
  path: string,
  init: RequestInit | undefined,
  assignmentId: string | null,
  personId: string | null,
): { path: string; init: RequestInit | undefined } {
  const url = new URL(path, 'https://cueq.invalid');
  const route = url.pathname;
  if (isWorkflowRecord(route)) {
    if (!assignmentId) throw new Error('ASSIGNMENT_REQUIRED');
    url.searchParams.set('actorAssignmentId', assignmentId);
    return { path: `${url.pathname}${url.search}`, init };
  }
  if (
    ![SCOPED_OPERATION, ROSTER_ASSIGNMENT, CLOSING_CORRECTION].some((pattern) =>
      pattern.test(route),
    )
  )
    return { path, init };
  const method = (init?.method ?? 'GET').toUpperCase();
  // On-call lists of a whole unit are not narrowed to the reader's own appointment.
  if (method === 'GET' && UNIT_ON_CALL.test(route) && url.searchParams.has('organizationUnitId'))
    return { path, init };
  const body =
    typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
  // Existing record IDs resolve their own appointment when not loaded in this tab.
  if (resolvesExistingRecord(route, method, body)) return { path, init };
  const targetAssignment = targetContext(url, body, assignmentId, personId);
  if (!targetAssignment) return { path, init };
  if (method === 'GET' || method === 'DELETE') {
    url.searchParams.set('assignmentId', String(targetAssignment));
    return { path: `${url.pathname}${url.search}`, init };
  }
  return {
    path,
    init: { ...init, body: JSON.stringify({ ...body, assignmentId: targetAssignment }) },
  };
}
