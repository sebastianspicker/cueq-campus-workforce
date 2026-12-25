'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { DefaultCapabilitySchema, NamedDefaultCapabilityListSchema } from '@cueq/contracts';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { StatusBanner } from '../../../components/StatusBanner';
import { NativePanel } from '../../../shared/native-hr/native-panels';
import {
  useNativeMutation,
  useNativeResource,
} from '../../../shared/native-hr/use-native-resource';
import { formatDay } from '../../../shared/time/format';
import { rightKey } from './grant-logic';

type Right = (typeof DefaultCapabilitySchema.options)[number];
type Enabled = ReturnType<typeof NamedDefaultCapabilityListSchema.parse>['items'];
const AnyAnswer = { parse: (input: unknown) => input ?? {} };

export function DefaultRightList({
  enabled,
  onChange,
}: {
  enabled: Enabled;
  onChange: (right: Right, on: boolean) => void;
}) {
  const t = useTranslations('pages.hrAdmin');
  const locale = useLocale();
  return (
    <ul className="cq-list-stack">
      {DefaultCapabilitySchema.options.map((right) => {
        const entry = enabled.find((item) => item.capability === right);
        const name = t(`right.${rightKey(right)}`);
        return (
          <li key={right} className="cq-list-item">
            <strong>{name}</strong>
            <p>{t(`rightHint.${rightKey(right)}`)}</p>
            <p>
              {entry
                ? t('enabledBy', {
                    day: formatDay(entry.createdAt, locale),
                    name: entry.enabledByName ?? t('unknownPerson'),
                  })
                : t('notEnabled')}
            </p>
            <button
              type="button"
              className={entry ? 'cq-btn-danger' : 'cq-btn-secondary'}
              onClick={() => onChange(right, !entry)}
            >
              {t(entry ? 'disableOf' : 'enableOf', { right: name })}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Self-service rights every current employee has for their own data. */
export function DefaultRights() {
  const t = useTranslations('pages.hrAdmin');
  const fields = useTranslations('pages.nativeHr');
  const resource = useNativeResource(
    '/v1/hr/capability-grants/defaults',
    NamedDefaultCapabilityListSchema,
  );
  const mutation = useNativeMutation();
  const [asking, setAsking] = useState<{ right: Right; on: boolean } | null>(null);
  const name = asking ? t(`right.${rightKey(asking.right)}`) : '';
  return (
    <NativePanel
      title="hrAdminDefaults"
      phase={resource.phase}
      refreshing={resource.refreshing}
      error={resource.error}
      reload={resource.load}
    >
      <p>{t('defaultsIntro')}</p>
      {resource.data ? (
        <DefaultRightList
          enabled={resource.data.items}
          onChange={(right, on) => setAsking({ right, on })}
        />
      ) : null}
      <StatusBanner error={mutation.error} message={mutation.message ? t('defaultsSaved') : null} />
      {asking ? (
        <ConfirmDialog
          title={t(asking.on ? 'enableTitle' : 'disableTitle', { right: name })}
          confirmLabel={t(asking.on ? 'enableOf' : 'disableOf', { right: name })}
          danger={!asking.on}
          reason={{ label: fields('fields.reason'), minLength: 1 }}
          onClose={() => setAsking(null)}
          onConfirm={(reason) =>
            mutation.save(
              asking.on
                ? '/v1/hr/capability-grants/defaults'
                : `/v1/hr/capability-grants/defaults/${asking.right}/remove`,
              asking.on ? { capability: asking.right, reason } : { reason },
              AnyAnswer,
              resource.load,
            )
          }
        >
          <p>{t(asking.on ? 'enableEffect' : 'disableEffect')}</p>
        </ConfirmDialog>
      ) : null}
    </NativePanel>
  );
}
