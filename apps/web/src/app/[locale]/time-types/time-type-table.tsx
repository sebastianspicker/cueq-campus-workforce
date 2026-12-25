'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { TimeType } from '@cueq/contracts';
import { StatusBadge } from '../../../components/StatusBadge';

/** Clocking in books WORK and a call-out books DEPLOYMENT; the API keeps both switched on. */
const REQUIRED_CODES = new Set(['WORK', 'DEPLOYMENT']);

export function typeName(type: TimeType, locale: string) {
  return locale === 'en' && type.nameEn ? type.nameEn : type.name;
}

export function TimeTypeTable({
  types,
  onRename,
  onSwitch,
}: {
  types: TimeType[];
  onRename: (type: TimeType) => void;
  onSwitch: (type: TimeType) => void;
}) {
  const t = useTranslations('pages.timeTypes');
  const locale = useLocale();
  return (
    <div className="cq-table-scroll">
      <table className="cq-data-table">
        <thead>
          <tr>
            <th scope="col">{t('name')}</th>
            <th scope="col">{t('nameEn')}</th>
            <th scope="col">{t('kind')}</th>
            <th scope="col">{t('state')}</th>
            <th scope="col">{t('actions')}</th>
          </tr>
        </thead>
        <tbody>
          {types.map((type) => {
            const name = typeName(type, locale);
            const required = REQUIRED_CODES.has(type.code);
            const action = type.isActive ? 'off' : 'on';
            return (
              <tr key={type.id}>
                <th scope="row">
                  {type.name}
                  <small>{t('codeShown', { code: type.code })}</small>
                </th>
                <td>{type.nameEn ?? t('noNameEn')}</td>
                <td>{t(`kindName.${type.category}`)}</td>
                <td>
                  <StatusBadge
                    status={type.isActive ? 'ACTIVE' : 'INACTIVE'}
                    label={t(type.isActive ? 'active' : 'inactive')}
                  />
                </td>
                <td>
                  <div className="cq-inline-actions">
                    <button
                      type="button"
                      className="cq-btn-link"
                      aria-label={t('renameNamed', { name })}
                      onClick={() => onRename(type)}
                    >
                      {t('rename')}
                    </button>
                    {required ? (
                      <small>{t('required')}</small>
                    ) : (
                      <button
                        type="button"
                        className="cq-btn-link"
                        aria-label={t(`${action}Named`, { name })}
                        onClick={() => onSwitch(type)}
                      >
                        {t(action)}
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
