'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { NamedCapabilityGrant } from '@cueq/contracts';
import { StatusBadge } from '../../../components/StatusBadge';
import { formatDay } from '../../../shared/time/format';
import { grantState, rightKey } from './grant-logic';

export function GrantTable({
  grants,
  onRevoke,
}: {
  grants: NamedCapabilityGrant[];
  onRevoke: (grant: NamedCapabilityGrant) => void;
}) {
  const t = useTranslations('pages.hrAdmin');
  const fields = useTranslations('pages.nativeHr');
  const locale = useLocale();
  const now = new Date().toISOString();
  return (
    <div className="cq-table-scroll">
      <table className="cq-data-table">
        <thead>
          <tr>
            <th scope="col">{fields('fields.personId')}</th>
            <th scope="col">{fields('fields.capability')}</th>
            <th scope="col">{t('appliesTo')}</th>
            <th scope="col">{t('duration')}</th>
            <th scope="col">{fields('fields.status')}</th>
            <th scope="col">{fields('fields.reason')}</th>
            <th scope="col">{t('grantedBy')}</th>
          </tr>
        </thead>
        <tbody>
          {grants.map((grant) => {
            const state = grantState(grant, now);
            const right = t(`right.${rightKey(grant.capability)}`);
            const name = grant.granteeName ?? t('unknownPerson');
            const from = formatDay(grant.activeFrom, locale);
            return (
              <tr key={grant.id}>
                <th scope="row">{name}</th>
                <td>{right}</td>
                <td>
                  {fields(`values.${grant.scope}`)}
                  {grant.targetName ? `: ${grant.targetName}` : ''}
                </td>
                <td>
                  {grant.activeTo
                    ? t('fromTo', { from, to: formatDay(grant.activeTo, locale) })
                    : t('since', { from })}
                </td>
                <td>
                  <StatusBadge
                    status={state}
                    state={state === 'active' ? 'done' : 'waiting'}
                    label={t(`state.${state}`)}
                  />
                  {state === 'active' || state === 'planned' ? (
                    <button type="button" className="cq-btn-link" onClick={() => onRevoke(grant)}>
                      {t('revokeOf', { right, name })}
                    </button>
                  ) : null}
                </td>
                <td>{grant.reason}</td>
                <td>
                  {grant.grantedById === 'system:bootstrap'
                    ? t('bootstrap')
                    : (grant.grantedByName ?? t('unknownPerson'))}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
