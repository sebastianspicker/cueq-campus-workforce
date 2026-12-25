import type { PersonnelField, ProfileChangeRequest } from '@cueq/database';

export function profileReviewStatus(
  decision: 'APPROVE' | 'REJECT',
  request: Pick<ProfileChangeRequest, 'expectedRevision' | 'ownerSystemId'>,
  /** Without a row: revision 0 and the owner the registered sources give the field. */
  field: Pick<PersonnelField, 'revision' | 'ownerSystemId'>,
) {
  if (decision === 'REJECT') return 'REJECTED';
  if (field.revision !== request.expectedRevision || field.ownerSystemId !== request.ownerSystemId)
    return 'CONFLICT';
  return request.ownerSystemId ? 'PENDING_SYNC' : 'APPLIED';
}
