'use client';

import { TaskGroupPageSchema } from '@cueq/contracts';
import type { useTranslations } from 'next-intl';
import { FormField } from '../../../components/FormField';
import { ListPicker } from '../../../shared/native-hr/list-picker';
import { PersonPicker } from '../../../shared/native-hr/person-picker';
import type { TemplateTaskDraft } from './template-draft';

type TranslationFn = ReturnType<typeof useTranslations>;

export function TaskEditor({
  t,
  number,
  task,
  others,
  responsibleName,
  onChange,
  onRemove,
}: {
  t: TranslationFn;
  number: number;
  task: TemplateTaskDraft;
  others: TemplateTaskDraft[];
  responsibleName?: string;
  onChange: (values: Partial<TemplateTaskDraft>) => void;
  onRemove?: () => void;
}) {
  return (
    <fieldset className="cq-list-item">
      <legend>{task.title || t('taskNumber', { number })}</legend>
      <div className="cq-grid-2">
        <FormField label={t('taskTitle')} required>
          <input
            required
            maxLength={200}
            value={task.title}
            onChange={(event) => onChange({ title: event.target.value })}
          />
        </FormField>
        <FormField label={t('taskDescription')}>
          <textarea
            maxLength={4000}
            value={task.description}
            onChange={(event) => onChange({ description: event.target.value })}
          />
        </FormField>
        <Responsible t={t} task={task} name={responsibleName} onChange={onChange} />
        <FormField label={t('dueOffset')} hint={t('dueOffsetHint')} required>
          <input
            type="number"
            min={-365}
            max={365}
            step={1}
            required
            value={task.dueOffsetDays}
            onChange={(event) => onChange({ dueOffsetDays: Number(event.target.value) })}
          />
        </FormField>
      </div>
      {others.length ? (
        <fieldset className="cq-choices">
          <legend className="cq-form-label">{t('dependsOn')}</legend>
          {others.map((other, index) => (
            <label key={other.key} className="cq-checkbox-field">
              <input
                type="checkbox"
                checked={task.dependsOn.includes(other.key)}
                onChange={(event) =>
                  onChange({
                    dependsOn: event.target.checked
                      ? [...task.dependsOn, other.key]
                      : task.dependsOn.filter((key) => key !== other.key),
                  })
                }
              />
              {other.title || t('otherTask', { number: index + 1 })}
            </label>
          ))}
        </fieldset>
      ) : null}
      <label className="cq-checkbox-field">
        <input
          type="checkbox"
          checked={task.blocking}
          onChange={(event) => onChange({ blocking: event.target.checked })}
        />
        {t('blocking')}
      </label>
      {onRemove ? (
        <button type="button" className="cq-btn-link" onClick={onRemove}>
          {t('removeTask', { title: task.title || t('taskNumber', { number }) })}
        </button>
      ) : null}
    </fieldset>
  );
}

function Responsible({
  t,
  task,
  name,
  onChange,
}: {
  t: TranslationFn;
  task: TemplateTaskDraft;
  name?: string;
  onChange: (values: Partial<TemplateTaskDraft>) => void;
}) {
  return (
    <>
      <FormField label={t('responsibleKind')} required>
        <select
          value={task.responsibleKind}
          onChange={(event) =>
            onChange({
              responsibleKind: event.target.value as TemplateTaskDraft['responsibleKind'],
              responsibleId: event.target.value === 'SUBJECT' ? null : '',
            })
          }
        >
          <option value="SUBJECT">{t('subject')}</option>
          <option value="PERSON">{t('aPerson')}</option>
          <option value="GROUP">{t('aGroup')}</option>
        </select>
      </FormField>
      {task.responsibleKind === 'PERSON' ? (
        <PersonPicker
          label={t('person')}
          required
          value={task.responsibleId ?? ''}
          valueName={name}
          onChange={(responsibleId) => onChange({ responsibleId })}
        />
      ) : null}
      {task.responsibleKind === 'GROUP' ? (
        <ListPicker
          label={t('group')}
          required
          path="/v1/lifecycle/groups"
          schema={TaskGroupPageSchema}
          nameOf={(group) => group.name}
          value={task.responsibleId ?? ''}
          onChange={(responsibleId) => onChange({ responsibleId })}
        />
      ) : null}
    </>
  );
}
