import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  AgentCodeBadge,
  matchesAgentSearch,
  resolveAgentBadgeInfo,
} from './AgentCodeBadge';

describe('AgentCodeBadge and resolution helpers', () => {
  it('renders agent name with externalCode (skipping auto-generated AGT-* code)', () => {
    render(
      <AgentCodeBadge
        record={{
          agent: {
            id: 'ag-1',
            agentCode: 'AGT-00012',
            user: {
              id: 'u-1',
              employeeCode: 'EMP-000012',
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

    const nameLine = screen.getByText('Agent: Hanumant Donawade');
    const codeLine = screen.getByText('POS-9988');
    expect(nameLine).toBeInTheDocument();
    expect(codeLine).toBeInTheDocument();
    const wrapper = nameLine.closest('span[title]');
    expect(wrapper?.getAttribute('title')).toContain('Agent: Hanumant Donawade');
    expect(wrapper?.getAttribute('title')).toContain('Code: POS-9988');
  });

  it('skips auto-generated AGT-* and falls back to employeeCode when no external code exists', () => {
    render(
      <AgentCodeBadge
        record={{
          agent: {
            id: 'ag-legacy',
            agentCode: 'AGT-861483',
            user: {
              id: 'u-legacy',
              employeeCode: 'EMP-000016',
              firstName: 'IGSK112',
              lastName: 'RAHUL MALAGE',
            },
          },
        }}
      />,
    );

    expect(screen.getByText('Agent: IGSK112 RAHUL MALAGE')).toBeInTheDocument();
    expect(screen.getByText('EMP-000016')).toBeInTheDocument();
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

  it('uses parent case fallback and supports searching by agent code, legacy AGT code, or name', () => {
    const parentCase = {
      agent: {
        id: 'ag-case',
        agentCode: 'AGT-CASE-7',
        user: { employeeCode: 'EMP-000077', firstName: 'Suresh', lastName: 'Patil' },
      },
    };
    const quoteWithoutOwnAgent = { agent: null };

    render(<AgentCodeBadge record={quoteWithoutOwnAgent} fallback={parentCase} />);
    expect(screen.getByText('Agent: Suresh Patil')).toBeInTheDocument();
    expect(screen.getByText('EMP-000077')).toBeInTheDocument();

    expect(matchesAgentSearch(quoteWithoutOwnAgent, 'case-7', parentCase)).toBe(true);
    expect(matchesAgentSearch(quoteWithoutOwnAgent, 'EMP-000077', parentCase)).toBe(true);
    expect(matchesAgentSearch(quoteWithoutOwnAgent, 'suresh', parentCase)).toBe(true);
    expect(matchesAgentSearch(quoteWithoutOwnAgent, 'nonexistent', parentCase)).toBe(false);
  });
});
