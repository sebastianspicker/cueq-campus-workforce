import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import type { WorkflowType } from '@cueq/contracts';
import { useTranslations } from 'next-intl';
import { renderScreen } from '../../../shared/native-hr/screen-test';
import { ApprovalRuleForm } from './approval-rules';

function Form({ type }: { type: WorkflowType }) {
  const t = useTranslations('pages.policyAdmin');
  return createElement(ApprovalRuleForm, {
    t,
    type,
    policy: null,
    saving: false,
    onCancel: () => {},
    onSave: async () => {},
  });
}

const offered = (type: WorkflowType) =>
  ['Teamleitung', 'Dienstplanung', 'Personalstelle', 'Administration'].filter((role) =>
    renderScreen(createElement(Form, { type })).includes(role),
  );

describe('who a request may go on to', () => {
  it('offers only the roles that may decide this kind of request', () => {
    expect(offered('SHIFT_SWAP')).not.toContain('Teamleitung');
    expect(offered('LEAVE_REQUEST')).not.toContain('Dienstplanung');
    expect(offered('POST_CLOSE_CORRECTION')).toHaveLength(2);
    expect(offered('LEAVE_REQUEST')).toHaveLength(3);
  });
});
