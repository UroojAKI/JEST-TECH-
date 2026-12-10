import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  AgentCodeBadge,
  matchesAgentSearch,
  resolveAgentBadgeInfo,
} from './AgentCodeBadge';

describe('AgentCodeBadge and resolution helpers', () => {
  it('renders primary agentCode with agent name tooltip', () => {
    render(
      <AgentCodeBadge
        record={{
          agent: {
            id: 'ag-1',
            agentCode: 'AGT-00012',
            user: {
              id: 'u-1',
              employeeCode: '000012',
              firstName: 'Hanumant',
              lastName: 'Donawade',
            },
          },
          agentExternalCode: {
            id: 'ext-1',
            externalCode: 'POS-9988',
            codeSystem: 'HDFC_ERGO',
          },
        }}
      />,
    );

    const badge = screen.getByText('Agent: AGT-00012');
    expect(badge).toBeInTheDocument();
    const wrapper = badge.closest('span[title]');
    expect(wrapper?.getAttribute('title')).toContain('Agent: Hanumant Donawade');
    expect(wrapper?.getAttribute('title')).toContain('External (HDFC_ERGO): POS-9988');
  });

  it('falls back to externalCode, manualAgent code, then employeeCode, or Unassigned', () => {
    expect(
      resolveAgentBadgeInfo({
        agentExternalCode: { externalCode: 'POS-555', codeSystem: 'ICICI' },
      }).code,
    ).toBe('POS-555');

    expect(
      resolveAgentBadgeInfo({
        motorMetadata: {
          manualAgent: { isManual: true, name: 'External Broker', code: 'MAN-42' },
        },
      }).code,
    ).toBe('MAN-42');

    expect(
      resolveAgentBadgeInfo({
        agent: {
          id: 'ag-2',
          agentCode: null,
          user: { employeeCode: '000047', firstName: 'Ramesh', lastName: 'K' },
        },
      }).code,
    ).toBe('000047');

    render(<AgentCodeBadge record={{}} />);
    expect(screen.getByText('Agent: Unassigned')).toBeInTheDocument();
  });

  it('uses parent case fallback and supports searching by agent code or name', () => {
    const parentCase = {
      agent: {
        id: 'ag-case',
        agentCode: 'AGT-CASE-7',
        user: { employeeCode: '000077', firstName: 'Suresh', lastName: 'Patil' },
      },
    };
    const quoteWithoutOwnAgent = { agent: null };

    render(<AgentCodeBadge record={quoteWithoutOwnAgent} fallback={parentCase} />);
    expect(screen.getByText('Agent: AGT-CASE-7')).toBeInTheDocument();

    expect(matchesAgentSearch(quoteWithoutOwnAgent, 'case-7', parentCase)).toBe(true);
    expect(matchesAgentSearch(quoteWithoutOwnAgent, '000077', parentCase)).toBe(true);
    expect(matchesAgentSearch(quoteWithoutOwnAgent, 'suresh', parentCase)).toBe(true);
    expect(matchesAgentSearch(quoteWithoutOwnAgent, 'nonexistent', parentCase)).toBe(false);
  });
});
