import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import TecpControlCenter from '../../../../components/tecp/TecpControlCenter';

vi.mock('../../../../context/LanguageContext.tsx', () => ({
  useLanguage: () => ({ language: 'en' }),
}));

const authorize = vi.fn(async () => ({ ok: true }));
const correlate = vi.fn(async () => ({ ok: true }));
const dispatch = vi.fn(async () => ({ ok: true }));
const deliver = vi.fn(async () => ({ ok: true }));
const poll = vi.fn(async () => ({ ok: true }));

vi.mock('../../../../services/api.ts', () => ({
  fetchTecpControlCenterObservation: vi.fn(async () => ({
    ok: true,
    configured: true,
    managementAvailable: true,
    liveBridgeEstablished: false,
    projection: {
      queue: [{ taskId: 'q1', priority: 2, dependsOnTaskIds: [], goal: 'observe' }],
      tasks: [{
        taskId: 'q1',
        status: 'PENDING',
        priority: 2,
        lastActivityAtMs: 1,
        durationMs: 2,
        stopReason: null,
        githubCorrelation: null,
        linearCorrelation: null,
      }],
      slots: [1, 2, 3, 4, 5].map((slot) => ({ slot, projection: 'UNAVAILABLE', taskId: null, resources: { measurable: false } })),
    },
  })),
  createTecpControlCenterTask: vi.fn(),
  stopTecpControlCenterTask: vi.fn(),
  acceptTecpControlCenterTask: vi.fn(),
  rejectTecpControlCenterTask: vi.fn(),
  pollTecpControlCenterMailbox: (...args: unknown[]) => poll(...args),
  authorizeTecpControlCenterTask: (...args: unknown[]) => authorize(...args),
  correlateTecpControlCenterTask: (...args: unknown[]) => correlate(...args),
  dispatchTecpControlCenterTask: (...args: unknown[]) => dispatch(...args),
  deliverTecpControlCenterTask: (...args: unknown[]) => deliver(...args),
}));

describe('TecpControlCenter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders five slots and read-only queue observation', async () => {
    render(<TecpControlCenter />);
    await waitFor(() => {
      expect(screen.getByText('TECP Control Center')).toBeTruthy();
    });
    expect(screen.getByText('Slot 1')).toBeTruthy();
    expect(screen.getByText('Slot 5')).toBeTruthy();
    expect(screen.getByText(/q1 · p2/)).toBeTruthy();
  });

  it('exposes Owner authorize, correlate, dispatch, deliver, and mailbox poll controls', async () => {
    render(<TecpControlCenter />);
    await waitFor(() => {
      expect(screen.getByText('Authorize')).toBeTruthy();
    });
    expect(screen.getByText('Correlate')).toBeTruthy();
    expect(screen.getByText('Dispatch')).toBeTruthy();
    expect(screen.getByText('Deliver')).toBeTruthy();
    expect(screen.getByText('Poll mailbox')).toBeTruthy();
    fireEvent.click(screen.getByText('Authorize'));
    fireEvent.click(screen.getByText('Correlate'));
    fireEvent.click(screen.getByText('Dispatch'));
    fireEvent.click(screen.getByText('Deliver'));
    fireEvent.click(screen.getByText('Poll mailbox'));
    await waitFor(() => {
      expect(authorize).toHaveBeenCalled();
      expect(correlate).toHaveBeenCalled();
      expect(dispatch).toHaveBeenCalled();
      expect(deliver).toHaveBeenCalled();
      expect(poll).toHaveBeenCalled();
    });
  });
});
