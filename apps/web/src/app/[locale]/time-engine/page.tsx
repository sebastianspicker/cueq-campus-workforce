'use client';

/** Tests working hours against the rules in force, without booking anything. */

import { useState, type FormEvent } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { TimeRuleEvaluationResponseSchema, type TimeRuleEvaluationResponse } from '@cueq/contracts';
import { FormField } from '../../../components/FormField';
import { PageShell } from '../../../components/PageShell';
import { StatusBanner } from '../../../components/StatusBanner';
import { useApiContext } from '../../../platform/http/api-context';
import { addCalendarDays, berlinToday } from '../../../shared/time/calendar-defaults';
import { RuleResult } from './rule-result';
import { ruleRequest, type WorkBlock } from './rule-request';

export default function TimeEnginePage() {
  const t = useTranslations('pages.timeEngine');
  const locale = useLocale();
  const { apiRequest } = useApiContext();
  const [blocks, setBlocks] = useState<WorkBlock[]>(() => [
    { id: 0, date: berlinToday(), start: '', end: '', holiday: false },
  ]);
  const [targetHours, setTargetHours] = useState('');
  const [shiftWork, setShiftWork] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<TimeRuleEvaluationResponse | null>(null);

  function change(id: number, changes: Partial<WorkBlock>) {
    setBlocks((current) =>
      current.map((block) => (block.id === id ? { ...block, ...changes } : block)),
    );
    setResult(null);
  }

  function addBlock() {
    setBlocks((current) => {
      const last = current[current.length - 1];
      const id = Math.max(-1, ...current.map((block) => block.id)) + 1;
      const date = last ? addCalendarDays(last.date || berlinToday(), 1) : berlinToday();
      return [
        ...current,
        { id, date, start: last?.start ?? '', end: last?.end ?? '', holiday: false },
      ];
    });
    setResult(null);
  }

  async function evaluate(event: FormEvent) {
    event.preventDefault();
    setError(null);
    let request;
    try {
      request = ruleRequest(blocks, Number(targetHours), shiftWork);
    } catch {
      setError(t('noSuchTime'));
      return;
    }
    setLoading(true);
    try {
      setResult(
        await apiRequest('/v1/time-engine/evaluate', TimeRuleEvaluationResponseSchema, {
          method: 'POST',
          body: JSON.stringify(request),
        }),
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('requestFailed'));
    } finally {
      setLoading(false);
    }
  }

  return (
    <PageShell title={t('title')} description={t('description')}>
      <form onSubmit={(event) => void evaluate(event)}>
        <p id="blocks-hint">{t('blocksHint')}</p>
        {blocks.map((block, index) => (
          <fieldset key={block.id} className="cq-block-row" aria-describedby="blocks-hint">
            <legend>{t('block', { number: index + 1 })}</legend>
            <FormField label={t('date')}>
              <input
                type="date"
                required
                value={block.date}
                onChange={(event) => change(block.id, { date: event.target.value })}
              />
            </FormField>
            <FormField label={t('start')}>
              <input
                type="time"
                required
                value={block.start}
                onChange={(event) => change(block.id, { start: event.target.value })}
              />
            </FormField>
            <FormField label={t('end')}>
              <input
                type="time"
                required
                value={block.end}
                onChange={(event) => change(block.id, { end: event.target.value })}
              />
            </FormField>
            <label className="cq-checkbox-field">
              <input
                type="checkbox"
                checked={block.holiday}
                onChange={(event) => change(block.id, { holiday: event.target.checked })}
              />
              {t('holiday')}
            </label>
            {blocks.length > 1 ? (
              <button
                type="button"
                className="cq-btn-link"
                aria-label={t('removeBlock', { number: index + 1 })}
                onClick={() => {
                  setBlocks((current) => current.filter(({ id }) => id !== block.id));
                  setResult(null);
                }}
              >
                {t('remove')}
              </button>
            ) : null}
          </fieldset>
        ))}
        <button type="button" className="cq-btn-secondary cq-space-top-sm" onClick={addBlock}>
          {t('addBlock')}
        </button>

        <div className="cq-block-row cq-space-top-lg">
          <FormField label={t('targetHours')} hint={t('targetHoursHint')}>
            <input
              type="number"
              min="0"
              max="400"
              step="0.01"
              required
              value={targetHours}
              onChange={(event) => {
                setTargetHours(event.target.value);
                setResult(null);
              }}
            />
          </FormField>
          <label className="cq-checkbox-field">
            <input
              type="checkbox"
              checked={shiftWork}
              onChange={(event) => {
                setShiftWork(event.target.checked);
                setResult(null);
              }}
            />
            {t('shiftWork')}
          </label>
        </div>
        <button type="submit" className="cq-space-top-sm" disabled={loading}>
          {loading ? t('executing') : t('execute')}
        </button>
      </form>

      <StatusBanner error={error} />
      {result ? <RuleResult result={result} t={t} locale={locale} /> : null}
    </PageShell>
  );
}
