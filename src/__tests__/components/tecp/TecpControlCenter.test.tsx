import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import TecpControlCenter from '../../../../components/tecp/TecpControlCenter';

vi.mock('../../../../context/LanguageContext.tsx', () => ({
  useLanguage: () => ({ language: 'en' }),
}));

vi.mock('../../../../services/api.ts', () => ({
  fetchTecpControlCenterObservation: vi.fn(async () => ({
    ok: true,
    configured: false,
    managementAvailable: false,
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
    expect(screen.getByText(/Management remains fail-closed/)).toBeTruthy();
  });
});
