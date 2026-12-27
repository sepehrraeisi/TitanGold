import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import TecpControlCenter from '../../../../components/tecp/TecpControlCenter';
import { fetchTecpControlCenterObservation } from '../../../../services/api.ts';

vi.mock('../../../../context/LanguageContext.tsx', () => ({
  useLanguage: () => ({ language: 'en' }),
}));

const authorize = vi.fn(async () => ({ ok: true }));
const correlate = vi.fn(async () => ({ ok: true }));
const dispatch = vi.fn(async () => ({ ok: true }));
const deliver = vi.fn(async () => ({ ok: true }));
const poll = vi.fn(async () => ({ ok: true }));
const refresh = vi.fn(async () => ({
  ok: true,
  health: {
    records: [{
      id: 'chatgpt-mailbox',
      label: 'ChatGPT mailbox communication',
      state: 'DISCONNECTED',
      lastCheckAtMs: 1,
      lastSuccessfulCommunicationAtMs: null,
      evidenceFreshness: 'CHECKED_WITHOUT_SUCCESS',
      errorCode: 'MAILBOX_EVIDENCE_ABSENT',
      diagnostic: 'No successful mailbox communication evidence is stored yet.',
      reconnectSupported: false,
      reconnectReason: 'MAILBOX_EVIDENCE_REFRESH_ONLY / NO_PERSISTENT_CHATGPT_SESSION',
      history: [],
      details: { persistentChatgptSession: false },
    }],
  },
}));
const reconnect = vi.fn(async () => ({
  ok: false,
  code: 'MAILBOX_EVIDENCE_REFRESH_ONLY',
  diagnostic: 'ChatGPT mailbox communication can be refreshed as evidence. A persistent ChatGPT session is not created.',
  health: { records: [] },
}));
const setPriority = vi.fn(async () => ({ ok: true }));
const recover = vi.fn(async () => ({ ok: true }));

vi.mock('../../../../services/api.ts', () => ({
  fetchTecpControlCenterObservation: vi.fn(async () => ({
    ok: true,
    configured: true,
    managementAvailable: true,
    liveBridgeEstablished: false,
    projection: {
      queue: [{ taskId: 'q1', priority: 2, dependsOnTaskIds: ['dep-1'], goal: 'observe', blockedReason: 'Blocked until dependencies complete: dep-1' }],
      tasks: [{
        taskId: 'q1',
        status: 'PENDING',
        priority: 2,
        dependsOnTaskIds: ['dep-1'],
        blockedReason: 'Blocked until dependencies complete: dep-1',
        lastActivityAtMs: 1,
        durationMs: 2,
        stopReason: null,
        githubCorrelation: null,
        linearCorrelation: null,
        pendingOwnerAuthorization: true,
        evidence: { present: true, verificationResult: 'PASS' },
        lifecycle: [{ atMs: 1, action: 'CREATED' }],
      }],
      slots: [1, 2, 3, 4, 5].map((slot) => ({
        slot,
        projection: slot === 1 ? 'IDLE' : 'UNAVAILABLE',
        slotAvailability: slot === 1 ? 'IDLE' : 'UNAVAILABLE',
        providerSessionState: 'NOT_ACTIVE',
        taskId: null,
        resources: { measurable: false },
      })),
      executionMonitor: [{
        taskId: 'q1',
        status: 'PENDING',
        attempt: 1,
        slot: null,
        providerSessionState: 'NOT_ACTIVE',
        recoveryRequired: false,
        simulatedProgress: false,
      }],
      ownerApprovals: [{ taskId: 'q1', status: 'PENDING', pendingOwnerAuthorization: true }],
      reports: [{
        taskId: 'q1',
        status: 'PENDING',
        deliveryStatus: 'NOT_DELIVERED',
        archiveStatus: 'EVIDENCE_PRESENT',
        recoveryStatus: 'NONE',
        evidence: { present: true, verificationResult: 'PASS' },
      }],
      s6AcceptanceRequirements: ['AUTOMATIC_RESULT_DISCOVERY'],
      s6Implemented: false,
    },
  })),
  fetchTecpControlCenterHealth: vi.fn(async () => ({
    ok: true,
    health: {
      records: [{
        id: 'chatgpt-mailbox',
        label: 'ChatGPT mailbox communication',
        state: 'UNKNOWN',
        lastCheckAtMs: 1,
        lastSuccessfulCommunicationAtMs: null,
        evidenceFreshness: 'MISSING',
        errorCode: null,
        diagnostic: 'ChatGPT mailbox evidence is communication history, not a persistent ChatGPT session.',
        reconnectSupported: false,
        reconnectReason: 'MAILBOX_EVIDENCE_REFRESH_ONLY / NO_PERSISTENT_CHATGPT_SESSION',
        history: [{ atMs: 1, state: 'UNKNOWN' }],
        details: { persistentChatgptSession: false },
      }, {
        id: 'cursor-slot-1',
        label: 'Cursor slot C1',
        state: 'DISCONNECTED',
        lastCheckAtMs: 1,
        lastSuccessfulCommunicationAtMs: null,
        evidenceFreshness: 'CHECKED_WITHOUT_SUCCESS',
        errorCode: 'IDLE_SLOT_NOT_PROVIDER_SESSION',
        diagnostic: 'Slot 1 is idle and is not reported as an active provider connection.',
        reconnectSupported: false,
        reconnectReason: 'SLOT_RECONNECT_DOES_NOT_CREATE_SESSION',
        history: [],
        details: { slotAvailability: 'IDLE', providerSessionState: 'NOT_ACTIVE' },
      }],
    },
  })),
  refreshTecpControlCenterHealth: (...args: unknown[]) => refresh(...args),
  reconnectTecpControlCenterHealth: (...args: unknown[]) => reconnect(...args),
  createTecpControlCenterTask: vi.fn(),
  stopTecpControlCenterTask: vi.fn(),
  acceptTecpControlCenterTask: vi.fn(),
  rejectTecpControlCenterTask: vi.fn(),
  pollTecpControlCenterMailbox: (...args: unknown[]) => poll(...args),
  authorizeTecpControlCenterTask: (...args: unknown[]) => authorize(...args),
  correlateTecpControlCenterTask: (...args: unknown[]) => correlate(...args),
  dispatchTecpControlCenterTask: (...args: unknown[]) => dispatch(...args),
  deliverTecpControlCenterTask: (...args: unknown[]) => deliver(...args),
  setTecpControlCenterPriority: (...args: unknown[]) => setPriority(...args),
  recoverTecpControlCenterTask: (...args: unknown[]) => recover(...args),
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
    expect(screen.getByText('Connection & System Health')).toBeTruthy();
    expect(screen.getByText('Execution Monitor')).toBeTruthy();
    expect(screen.getByText('Owner Approvals')).toBeTruthy();
    expect(screen.getByText('Evidence and Reports')).toBeTruthy();
    expect(screen.getAllByText(/persistent ChatGPT session/).length).toBeGreaterThan(0);
    expect(screen.getByText(/idle and is not reported as an active provider connection/)).toBeTruthy();
  });

  it('exposes Owner authorize, correlate, dispatch, deliver, and mailbox poll controls', async () => {
    render(<TecpControlCenter />);
    await waitFor(() => {
      expect(screen.getAllByText('Authorize').length).toBeGreaterThan(0);
    });
    expect(screen.getByText('Correlate')).toBeTruthy();
    expect(screen.getByText('Dispatch')).toBeTruthy();
    expect(screen.getByText('Deliver')).toBeTruthy();
    expect(screen.getByText('Poll mailbox')).toBeTruthy();
    expect(screen.getByText('Set priority')).toBeTruthy();
    expect(screen.getByText('Controlled recovery')).toBeTruthy();
    expect(screen.getAllByText(/Blocked until dependencies complete: dep-1/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByText('Authorize')[0]);
    fireEvent.click(screen.getByText('Correlate'));
    fireEvent.click(screen.getByText('Dispatch'));
    fireEvent.click(screen.getByText('Deliver'));
    fireEvent.click(screen.getByText('Poll mailbox'));
    fireEvent.click(screen.getByText('Set priority'));
    fireEvent.click(screen.getByText('Controlled recovery'));
    fireEvent.click(screen.getByText('Refresh All'));
    await waitFor(() => {
      expect(authorize).toHaveBeenCalled();
      expect(correlate).toHaveBeenCalled();
      expect(dispatch).toHaveBeenCalled();
      expect(deliver).toHaveBeenCalled();
      expect(poll).toHaveBeenCalled();
      expect(setPriority).toHaveBeenCalled();
      expect(recover).toHaveBeenCalled();
      expect(refresh).toHaveBeenCalled();
    });
  });

  it('hides Owner-only controls when managementAvailable is false and keeps Refresh available', async () => {
    vi.mocked(fetchTecpControlCenterObservation).mockResolvedValueOnce({
      ok: true,
      configured: true,
      managementAvailable: false,
      liveBridgeEstablished: false,
      projection: {
        queue: [],
        tasks: [{
          taskId: 'q1',
          status: 'PENDING',
          priority: 2,
          dependsOnTaskIds: [],
          lastActivityAtMs: 1,
          durationMs: 2,
          stopReason: null,
          githubCorrelation: null,
          linearCorrelation: null,
          pendingOwnerAuthorization: true,
          evidence: { present: false },
          lifecycle: [],
        }],
        slots: [1, 2, 3, 4, 5].map((slot) => ({
          slot,
          projection: 'IDLE',
          slotAvailability: 'IDLE',
          providerSessionState: 'NOT_ACTIVE',
          taskId: null,
          resources: { measurable: false },
        })),
        executionMonitor: [],
        ownerApprovals: [{ taskId: 'q1', status: 'PENDING', pendingOwnerAuthorization: true }],
        reports: [],
        s6AcceptanceRequirements: [],
        s6Implemented: false,
      },
    } as never);
    render(<TecpControlCenter />);
    await waitFor(() => {
      expect(screen.getByText('TECP Control Center')).toBeTruthy();
      expect(screen.getAllByText('Refresh').length).toBeGreaterThan(0);
    });
    expect(screen.queryByText('Poll mailbox')).toBeNull();
    expect(screen.queryByText('Controlled reconnect')).toBeNull();
    expect(screen.queryByText('Authorize')).toBeNull();
    expect(screen.queryByText('Dispatch')).toBeNull();
    expect(screen.getByText('Submit')).toBeDisabled();
    expect(screen.getByText('Refresh All')).toBeTruthy();
    expect(screen.getAllByText('Refresh').length).toBeGreaterThan(0);
  });
});
