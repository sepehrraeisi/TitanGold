import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLanguage } from '../../context/LanguageContext.tsx';
import {
  fetchTecpControlCenterObservation,
  fetchTecpControlCenterHealth,
  refreshTecpControlCenterHealth,
  reconnectTecpControlCenterHealth,
  createTecpControlCenterTask,
  stopTecpControlCenterTask,
  acceptTecpControlCenterTask,
  rejectTecpControlCenterTask,
  pollTecpControlCenterMailbox,
  authorizeTecpControlCenterTask,
  correlateTecpControlCenterTask,
  dispatchTecpControlCenterTask,
  deliverTecpControlCenterTask,
  setTecpControlCenterPriority,
  recoverTecpControlCenterTask,
} from '../../services/api.ts';

type HealthRecord = {
  id: string;
  label: string;
  state: string;
  lastCheckAtMs: number | null;
  lastSuccessfulCommunicationAtMs: number | null;
  evidenceFreshness: string;
  errorCode: string | null;
  diagnostic: string | null;
  reconnectSupported: boolean;
  reconnectReason: string | null;
  history?: Array<{ atMs: number | null; state: string | null; errorCode?: string | null }>;
  details?: Record<string, unknown>;
};

type Observation = {
  ok: boolean;
  configured: boolean;
  managementAvailable: boolean;
  liveBridgeEstablished: boolean;
  runtimeAvailable?: boolean;
  projection?: {
    queue: Array<{ taskId: string; priority: number; dependsOnTaskIds: string[]; goal: string; blockedReason?: string | null }>;
    tasks: Array<{
      taskId: string;
      status: string;
      priority: number;
      dependsOnTaskIds?: string[];
      blockedReason?: string | null;
      lastActivityAtMs: number | null;
      durationMs: number | null;
      stopReason: string | null;
      githubCorrelation: { externalId?: string } | null;
      linearCorrelation: { externalId?: string } | null;
      pendingOwnerAuthorization?: boolean;
      mailboxRequestId?: string | null;
      mailboxDelivery?: { status?: string; deliveredAtMs?: number | null };
      evidence?: { present?: boolean; verificationResult?: string | null; independentlyVerified?: boolean };
      recovery?: { reason?: string | null } | null;
      lifecycle?: Array<{ atMs: number | null; action: string; note?: string | null }>;
      archiveStatus?: string;
    }>;
    slots: Array<{
      slot: number;
      projection: string;
      slotAvailability?: string;
      providerSessionState?: string;
      taskId: string | null;
      lastActivityAtMs?: number | null;
      durationMs?: number | null;
      stopReason?: string | null;
      resources?: { measurable?: boolean; rssKb?: number | null };
    }>;
    executionMonitor?: Array<{
      taskId: string;
      status: string;
      attempt: number | null;
      slot: number | null;
      providerSessionState: string;
      recoveryRequired?: boolean;
      simulatedProgress?: boolean;
      lastActivityAtMs?: number | null;
      stopReason?: string | null;
      lifecycle?: Array<{ atMs: number | null; action: string; note?: string | null }>;
    }>;
    ownerApprovals?: Array<{
      taskId: string;
      status: string;
      pendingOwnerAuthorization?: boolean;
      awaitingResultDecision?: boolean;
      ownerAuthorization?: { decisionId?: string | null; atMs?: number | null } | null;
      ownerReview?: { decision?: string | null; atMs?: number | null } | null;
      blockedReason?: string | null;
      evidencePresent?: boolean;
    }>;
    reports?: Array<{
      taskId: string;
      status: string;
      deliveryStatus?: string;
      archiveStatus?: string;
      recoveryStatus?: string;
      evidence?: { present?: boolean; verificationResult?: string | null };
      githubCorrelation?: { externalId?: string } | null;
      linearCorrelation?: { externalId?: string } | null;
    }>;
    s6AcceptanceRequirements?: string[];
    s6Implemented?: boolean;
  };
};

function formatTs(value: number | null | undefined, unknownLabel: string) {
  if (!Number.isFinite(value as number)) return unknownLabel;
  return new Date(value as number).toISOString();
}

const TecpControlCenter: React.FC = () => {
  const { language } = useLanguage();
  const fa = language === 'fa';
  const [data, setData] = useState<Observation | null>(null);
  const [health, setHealth] = useState<HealthRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [taskId, setTaskId] = useState('');
  const [goal, setGoal] = useState('');
  const [priorityDrafts, setPriorityDrafts] = useState<Record<string, string>>({});
  const inflightRefresh = useRef<string | null>(null);
  const unknown = fa ? 'نامشخص' : 'unknown';

  const reload = useCallback(async () => {
    try {
      const [next, healthBody] = await Promise.all([
        fetchTecpControlCenterObservation(),
        fetchTecpControlCenterHealth(),
      ]);
      setData(next);
      setHealth(healthBody?.health?.records || []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'observation failed');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    reload();
    const timer = window.setInterval(() => {
      if (controller.signal.aborted || inflightRefresh.current) return;
      reload();
    }, 15000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [reload]);

  const applyHealthRecords = (incoming: HealthRecord[], connectionId?: string) => {
    setHealth((prev) => {
      if (!connectionId || prev.length === 0) return incoming;
      return prev.map((item) => incoming.find((next) => next.id === item.id) || item);
    });
  };

  const markTimedOut = (connectionId?: string) => {
    setHealth((prev) => prev.map((item) => (
      !connectionId || item.id === connectionId
        ? {
          ...item,
          state: 'TIMEOUT',
          errorCode: 'HEALTH_REFRESH_TIMEOUT',
          diagnostic: 'Health refresh timed out. Last known evidence was not upgraded to healthy.',
        }
        : item
    )));
  };

  const onRefresh = async (connectionId?: string) => {
    const key = connectionId || 'ALL';
    if (inflightRefresh.current) return;
    inflightRefresh.current = key;
    setRefreshingId(key);
    try {
      const refreshed = await refreshTecpControlCenterHealth(connectionId);
      const records: HealthRecord[] = refreshed?.health?.records || [];
      const timedOut = records.some((item) => item.state === 'TIMEOUT');
      applyHealthRecords(records, connectionId);
      if (!timedOut) await reload();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'refresh failed';
      if (message === 'HEALTH_REFRESH_TIMEOUT') markTimedOut(connectionId);
      setError(message);
    } finally {
      inflightRefresh.current = null;
      setRefreshingId(null);
    }
  };

  const onReconnect = async (connectionId: string) => {
    try {
      const result = await reconnectTecpControlCenterHealth({
        connectionId,
        action: 'RECONNECT',
        decisionId: `ui-reconn-${Date.now()}`,
      });
      if (Array.isArray(result?.health?.records) && result.health.records.length === 12) {
        setHealth(result.health.records);
      }
      await reload();
      if (result?.reconnectPerformed === true) {
        setError(null);
      } else {
        setError(result?.diagnostic || result?.code || 'reconnect unavailable');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'reconnect failed');
    }
  };

  const runManage = async (fn: () => Promise<unknown>, fallback: string) => {
    try {
      await fn();
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : fallback);
    }
  };

  const pendingApprovals = useMemo(
    () => data?.projection?.ownerApprovals || [],
    [data],
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div>
          <h1 className="text-2xl font-semibold">{fa ? 'مرکز کنترل TECP' : 'TECP Control Center'}</h1>
          <p className="text-sm text-muted-foreground">
            {fa
              ? 'مشاهده فقط‌خواندنی از وضعیت واقعی TECP. مدیریت نیازمند هویت مالک است.'
              : 'Read-only observation of TECP state. Management requires Owner identity.'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className="rounded-md border border-border px-3 py-2 text-sm" onClick={() => onRefresh()} disabled={refreshingId !== null}>
            {fa ? 'تازه‌سازی همه' : 'Refresh All'}
          </button>
        </div>
      </div>
      {loading && <div className="rounded-lg border border-border p-3 text-sm">{fa ? 'در حال بارگذاری…' : 'Loading Control Center…'}</div>}
      {error && <div className="rounded-lg border border-destructive/40 p-3 text-sm">{error}</div>}
      {!loading && data && data.configured === false && (
        <div className="rounded-lg border border-border p-3 text-sm">
          {fa ? 'TECP پیکربندی نشده است.' : 'TECP is not configured for this Control Center.'}
        </div>
      )}

      <section className="rounded-xl border border-border p-4">
        <h2 className="mb-3 font-medium">{fa ? 'سلامت اتصال و سامانه' : 'Connection & System Health'}</h2>
        <p className="mb-3 text-xs text-muted-foreground">
          {fa
            ? 'سلامت اتصال از وضعیت وظیفه، دسترس‌پذیری اسلات و نشست ارائه‌دهنده جدا است. صندوق ChatGPT نشست پایدار نیست.'
            : 'Connection health is distinct from task state, slot availability, and provider session state. ChatGPT mailbox evidence is not a persistent ChatGPT session.'}
        </p>
        {health.length === 0 && !loading && (
          <p className="text-sm text-muted-foreground">{fa ? 'رکورد سلامت در دسترس نیست.' : 'No health records are available.'}</p>
        )}
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {health.map((item) => (
            <div key={item.id} className="rounded-lg bg-secondary/40 p-3 text-sm">
              <div className="flex items-start justify-between gap-2">
                <div className="font-medium">{item.label}</div>
                <div>{item.state}</div>
              </div>
              <div className="mt-2 text-xs text-muted-foreground">
                {fa ? 'آخرین بررسی' : 'Last check'}: {formatTs(item.lastCheckAtMs, unknown)}
              </div>
              <div className="text-xs text-muted-foreground">
                {fa ? 'آخرین ارتباط موفق' : 'Last successful communication'}: {formatTs(item.lastSuccessfulCommunicationAtMs, unknown)}
              </div>
              <div className="text-xs text-muted-foreground">
                {fa ? 'تازگی شواهد' : 'Evidence freshness'}: {item.evidenceFreshness || unknown}
              </div>
              <div className="text-xs text-muted-foreground">
                {item.errorCode || (fa ? 'بدون خطا' : 'no error')} · {item.diagnostic || unknown}
              </div>
              {item.details?.slotAvailability ? (
                <div className="text-xs text-muted-foreground">
                  {fa ? 'دسترس‌پذیری اسلات' : 'Slot availability'}: {String(item.details.slotAvailability)} ·
                  {fa ? ' نشست' : ' session'}: {String(item.details.providerSessionState || 'NOT_ACTIVE')}
                </div>
              ) : null}
              <div className="mt-2 flex flex-wrap gap-2">
                <button className="rounded-md border border-border px-2 py-1 text-xs" onClick={() => onRefresh(item.id)} disabled={refreshingId !== null}>
                  {fa ? 'تازه‌سازی' : 'Refresh'}
                </button>
                {data?.managementAvailable ? (
                  <button className="rounded-md border border-border px-2 py-1 text-xs" onClick={() => onReconnect(item.id)}>
                    {fa ? 'اتصال مجدد کنترل‌شده' : 'Controlled reconnect'}
                  </button>
                ) : null}
              </div>
              <div className="mt-2 text-xs text-muted-foreground">
                {fa ? 'دلیل اتصال مجدد' : 'Reconnect'}: {item.reconnectReason || unknown}
              </div>
              {(item.history || []).length > 0 && (
                <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                  {(item.history || []).slice(-3).map((entry, index) => (
                    <li key={`${item.id}-${index}`}>{formatTs(entry.atMs, unknown)} · {entry.state || unknown}</li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-xl border border-border p-4">
        <h2 className="mb-3 font-medium">{fa ? 'مدیر Cursor' : 'Cursor Manager'}</h2>
        <p className="mb-3 text-xs text-muted-foreground">
          {fa ? 'اسلات بیکار به‌عنوان نشست فعال گزارش نمی‌شود.' : 'An idle slot is not reported as an active provider session.'}
        </p>
        <div className="grid gap-3 md:grid-cols-5">
          {(data?.projection?.slots || []).map((slot) => (
            <div key={slot.slot} className="rounded-lg bg-secondary/40 p-3 text-sm">
              <div className="font-medium">Slot {slot.slot}</div>
              <div>{fa ? 'دسترس‌پذیری' : 'Availability'}: {slot.slotAvailability || slot.projection}</div>
              <div>{fa ? 'نشست ارائه‌دهنده' : 'Provider session'}: {slot.providerSessionState || (slot.projection === 'ACTIVE_VERIFIED' ? 'ACTIVE_VERIFIED' : 'NOT_ACTIVE')}</div>
              <div className="text-muted-foreground">{slot.taskId || '—'}</div>
              <div className="text-xs text-muted-foreground">
                {fa ? 'آخرین فعالیت' : 'Last activity'}: {formatTs(slot.lastActivityAtMs, unknown)}
              </div>
              <div className="text-xs text-muted-foreground">
                {fa ? 'مدت' : 'Duration'}: {slot.durationMs == null ? unknown : `${slot.durationMs} ms`}
              </div>
              <div className="text-xs text-muted-foreground">
                RSS: {slot.resources?.measurable ? `${slot.resources.rssKb} kB` : unknown}
              </div>
              <div className="text-xs text-muted-foreground">
                {fa ? 'توقف' : 'Stop'}: {slot.stopReason || '—'}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-xl border border-border p-4">
        <h2 className="mb-3 font-medium">{fa ? 'مدیر وظایف' : 'Task Manager'}</h2>
        <h3 className="mb-2 text-sm font-medium">{fa ? 'صف و اولویت' : 'Queue and priorities'}</h3>
        <ul className="mb-4 space-y-2 text-sm">
          {(data?.projection?.queue || []).length === 0 && (
            <li className="text-muted-foreground">{fa ? 'صف خالی است.' : 'Queue is empty.'}</li>
          )}
          {(data?.projection?.queue || []).map((item) => (
            <li key={item.taskId}>
              {item.taskId} · p{item.priority} · {item.goal}
              {item.dependsOnTaskIds?.length ? ` · depends: ${item.dependsOnTaskIds.join(', ')}` : ''}
              {item.blockedReason ? ` · ${item.blockedReason}` : ''}
            </li>
          ))}
        </ul>
        <div className="space-y-2 text-sm">
          {(data?.projection?.tasks || []).length === 0 && (
            <div className="text-muted-foreground">{fa ? 'وظیفه‌ای ثبت نشده است.' : 'No tasks are recorded.'}</div>
          )}
          {(data?.projection?.tasks || []).map((task) => (
            <div key={task.taskId} className="rounded-lg bg-secondary/30 p-3">
              <div className="font-medium">{task.taskId} · {task.status}</div>
              <div className="text-muted-foreground">
                {fa ? 'اولویت' : 'Priority'}: {task.priority} ·
                {fa ? ' وابستگی' : ' depends'}: {(task.dependsOnTaskIds || []).join(', ') || '—'}
              </div>
              {task.blockedReason ? (
                <div className="text-xs text-muted-foreground">{task.blockedReason}</div>
              ) : null}
              <div className="text-muted-foreground">
                {fa ? 'آخرین فعالیت' : 'Last activity'}: {formatTs(task.lastActivityAtMs, unknown)} ·
                {fa ? ' مدت' : ' duration'}: {task.durationMs ?? unknown} ·
                {fa ? ' توقف' : ' stop'}: {task.stopReason || '—'}
              </div>
              <div className="text-xs text-muted-foreground">
                GitHub: {task.githubCorrelation?.externalId || '—'} · Linear: {task.linearCorrelation?.externalId || '—'}
              </div>
              {(task.lifecycle || []).length > 0 && (
                <div className="mt-1 text-xs text-muted-foreground">
                  {(task.lifecycle || []).slice(-3).map((event, index) => (
                    <div key={`${task.taskId}-ev-${index}`}>{event.action} · {event.note || '—'}</div>
                  ))}
                </div>
              )}
              {data?.managementAvailable ? (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <input
                    className="w-20 rounded-md border border-border bg-background px-2 py-1"
                    value={priorityDrafts[task.taskId] ?? String(task.priority)}
                    onChange={(e) => setPriorityDrafts((prev) => ({ ...prev, [task.taskId]: e.target.value }))}
                  />
                  <button className="rounded-md border border-border px-3 py-1" onClick={() => runManage(() => setTecpControlCenterPriority({
                    taskId: task.taskId,
                    priority: Number(priorityDrafts[task.taskId] ?? task.priority),
                    action: 'SET_PRIORITY',
                    decisionId: `ui-pri-${Date.now()}`,
                  }), 'priority failed')}>
                    {fa ? 'ثبت اولویت' : 'Set priority'}
                  </button>
                  <button className="rounded-md border border-border px-3 py-1" onClick={() => runManage(() => recoverTecpControlCenterTask({
                    taskId: task.taskId,
                    action: 'RECOVER',
                    decisionId: `ui-rec-${Date.now()}`,
                    reason: 'OWNER_AUTHORIZED_RECOVERY',
                  }), 'recover failed')}>
                    {fa ? 'بازیابی کنترل‌شده' : 'Controlled recovery'}
                  </button>
                  <button className="rounded-md border border-border px-3 py-1" onClick={() => runManage(() => authorizeTecpControlCenterTask({ taskId: task.taskId, action: 'AUTHORIZE', decisionId: `ui-auth-${Date.now()}` }), 'authorize failed')}>
                    {fa ? 'مجوز اجرا' : 'Authorize'}
                  </button>
                  <button className="rounded-md border border-border px-3 py-1" onClick={() => runManage(() => correlateTecpControlCenterTask({ taskId: task.taskId, action: 'CORRELATE', decisionId: `ui-corr-${Date.now()}` }), 'correlate failed')}>
                    {fa ? 'همبستگی' : 'Correlate'}
                  </button>
                  <button className="rounded-md border border-border px-3 py-1" onClick={() => runManage(() => dispatchTecpControlCenterTask({ taskId: task.taskId, action: 'DISPATCH', decisionId: `ui-disp-${Date.now()}` }), 'dispatch failed')}>
                    {fa ? 'اعزام' : 'Dispatch'}
                  </button>
                  <button className="rounded-md border border-border px-3 py-1" onClick={() => runManage(() => deliverTecpControlCenterTask({ taskId: task.taskId, action: 'DELIVER', decisionId: `ui-del-${Date.now()}` }), 'deliver failed')}>
                    {fa ? 'تحویل نتیجه' : 'Deliver'}
                  </button>
                  <button className="rounded-md border border-border px-3 py-1" onClick={() => runManage(() => acceptTecpControlCenterTask({ taskId: task.taskId, action: 'ACCEPT', decisionId: `ui-accept-${Date.now()}` }), 'accept failed')}>
                    {fa ? 'پذیرش' : 'Accept'}
                  </button>
                  <button className="rounded-md border border-border px-3 py-1" onClick={() => runManage(() => rejectTecpControlCenterTask({ taskId: task.taskId, action: 'REJECT', decisionId: `ui-reject-${Date.now()}`, reason: 'OWNER_REJECTED' }), 'reject failed')}>
                    {fa ? 'رد' : 'Reject'}
                  </button>
                  <button className="rounded-md border border-border px-3 py-1" onClick={() => runManage(() => stopTecpControlCenterTask({ taskId: task.taskId, action: 'STOP', decisionId: `ui-stop-${Date.now()}` }), 'stop failed')}>
                    {fa ? 'توقف کنترل‌شده' : 'Controlled stop'}
                  </button>
                </div>
              ) : (
                <p className="mt-2 text-xs text-muted-foreground">
                  {fa ? 'اقدامات مدیریتی تا نشست مالک تأییدشده غیرفعال است.' : 'Management actions remain fail-closed until the current session is the bound Owner.'}
                </p>
              )}
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-xl border border-border p-4">
        <h2 className="mb-3 font-medium">{fa ? 'پایش اجرا' : 'Execution Monitor'}</h2>
        <p className="mb-3 text-xs text-muted-foreground">
          {fa ? 'پیشرفت شبیه‌سازی‌شده نمایش داده نمی‌شود.' : 'Simulated progress is never presented as real execution.'}
        </p>
        <div className="space-y-2 text-sm">
          {(data?.projection?.executionMonitor || []).length === 0 && (
            <div className="text-muted-foreground">{fa ? 'اجرای فعالی ثبت نشده است.' : 'No execution records are available.'}</div>
          )}
          {(data?.projection?.executionMonitor || []).map((row) => (
            <div key={row.taskId} className="rounded-lg bg-secondary/30 p-3">
              <div className="font-medium">{row.taskId} · {row.status}</div>
              <div className="text-xs text-muted-foreground">
                attempt: {row.attempt ?? unknown} · slot: {row.slot ?? unknown} · session: {row.providerSessionState}
              </div>
              <div className="text-xs text-muted-foreground">
                {fa ? 'بازیابی لازم' : 'Recovery required'}: {row.recoveryRequired ? 'YES' : 'NO'} ·
                {fa ? ' توقف' : ' stop'}: {row.stopReason || '—'}
              </div>
              {(row.lifecycle || []).length > 0 && (
                <div className="mt-1 text-xs text-muted-foreground">
                  {(row.lifecycle || []).slice(-3).map((event, index) => (
                    <div key={`${row.taskId}-mon-${index}`}>{event.action} · {event.note || '—'}</div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-xl border border-border p-4">
        <h2 className="mb-3 font-medium">{fa ? 'تأییدهای مالک' : 'Owner Approvals'}</h2>
        {pendingApprovals.length === 0 && (
          <p className="text-sm text-muted-foreground">{fa ? 'تصمیم معلقی وجود ندارد.' : 'No pending Owner decisions.'}</p>
        )}
        <ul className="space-y-2 text-sm">
          {pendingApprovals.map((item) => (
            <li key={item.taskId} className="rounded-lg bg-secondary/30 p-3">
              {item.taskId} · {item.status}
              {item.pendingOwnerAuthorization ? ' · authorization pending' : ''}
              {item.awaitingResultDecision ? ' · result decision pending' : ''}
              <div className="mt-1 text-xs text-muted-foreground">
                authorization: {item.ownerAuthorization?.decisionId || unknown} ·
                review: {item.ownerReview?.decision || unknown} ·
                evidence: {item.evidencePresent ? 'present' : 'absent'}
              </div>
              {item.blockedReason ? (
                <div className="text-xs text-muted-foreground">{item.blockedReason}</div>
              ) : null}
              {data?.managementAvailable ? (
                <div className="mt-2 flex flex-wrap gap-2">
                  <button className="rounded-md border border-border px-3 py-1" onClick={() => runManage(() => authorizeTecpControlCenterTask({ taskId: item.taskId, action: 'AUTHORIZE', decisionId: `ui-appr-auth-${Date.now()}` }), 'authorize failed')}>
                    {fa ? 'مجوز اجرا' : 'Authorize'}
                  </button>
                  <button className="rounded-md border border-border px-3 py-1" onClick={() => runManage(() => acceptTecpControlCenterTask({ taskId: item.taskId, action: 'ACCEPT', decisionId: `ui-appr-accept-${Date.now()}` }), 'accept failed')}>
                    {fa ? 'پذیرش' : 'Accept'}
                  </button>
                  <button className="rounded-md border border-border px-3 py-1" onClick={() => runManage(() => rejectTecpControlCenterTask({ taskId: item.taskId, action: 'REJECT', decisionId: `ui-appr-reject-${Date.now()}`, reason: 'OWNER_REJECTED' }), 'reject failed')}>
                    {fa ? 'رد' : 'Reject'}
                  </button>
                </div>
              ) : (
                <p className="mt-2 text-xs text-muted-foreground">
                  {fa ? 'تأیید مالک تا نشست مالک تأییدشده غیرفعال است.' : 'Owner approval actions remain fail-closed until the current session is the bound Owner.'}
                </p>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="rounded-xl border border-border p-4">
        <h2 className="mb-3 font-medium">{fa ? 'شواهد و گزارش‌ها' : 'Evidence and Reports'}</h2>
        <div className="space-y-2 text-sm">
          {(data?.projection?.reports || []).length === 0 && (
            <div className="text-muted-foreground">{fa ? 'گزارشی موجود نیست.' : 'No sanitized reports are available.'}</div>
          )}
          {(data?.projection?.reports || []).map((report) => (
            <div key={report.taskId} className="rounded-lg bg-secondary/30 p-3">
              <div className="font-medium">{report.taskId} · {report.status}</div>
              <div className="text-xs text-muted-foreground">
                evidence: {report.evidence?.present ? 'present' : 'absent'} ·
                verification: {report.evidence?.verificationResult || unknown} ·
                delivery: {report.deliveryStatus || unknown} ·
                archive: {report.archiveStatus || unknown} ·
                recovery: {report.recoveryStatus || unknown}
              </div>
              <div className="text-xs text-muted-foreground">
                GitHub: {report.githubCorrelation?.externalId || '—'} · Linear: {report.linearCorrelation?.externalId || '—'}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-xl border border-border p-4">
        <h2 className="mb-3 font-medium">{fa ? 'ایجاد وظیفه' : 'Create task'}</h2>
        <div className="flex flex-col gap-2 md:flex-row">
          <input className="rounded-md border border-border bg-background px-3 py-2" value={taskId} onChange={(e) => setTaskId(e.target.value)} placeholder="task id" />
          <input className="flex-1 rounded-md border border-border bg-background px-3 py-2" value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="goal" />
          <button className="rounded-md bg-primary px-4 py-2 text-primary-foreground" onClick={() => runManage(() => createTecpControlCenterTask({
            taskId,
            goal,
            baseSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            fileAllowlist: ['s5-ops/e2e-001.txt'],
            priority: 1,
            action: 'CREATE',
            decisionId: `ui-${Date.now()}`,
          }), 'create failed')} disabled={!data?.managementAvailable}>
            {fa ? 'ثبت' : 'Submit'}
          </button>
          {data?.managementAvailable ? (
            <button className="rounded-md border border-border px-4 py-2" onClick={() => runManage(() => pollTecpControlCenterMailbox(), 'poll failed')}>
              {fa ? 'نظرسنجی صندوق' : 'Poll mailbox'}
            </button>
          ) : null}
        </div>
        {!data?.managementAvailable && (
          <p className="mt-2 text-xs text-muted-foreground">
            {fa ? 'مدیریت تا نشست مالک تأییدشده غیرفعال است.' : 'Management remains fail-closed until the current session is the bound Owner.'}
          </p>
        )}
        <p className="mt-2 text-xs text-muted-foreground">
          {fa
            ? 'ایجاد زنده از مسیر نظرسنجی صندوق ریشه انجام می‌شود. نظرسنجی مجوز اجرا نیست.'
            : 'Live task creation comes from root mailbox poll. Poll is not execution authority.'}
        </p>
      </section>

      <section className="rounded-xl border border-border p-4">
        <h2 className="mb-3 font-medium">{fa ? 'الزامات پذیرش S6' : 'S6 acceptance requirements'}</h2>
        <p className="mb-2 text-xs text-muted-foreground">
          {fa
            ? 'این موارد برای پذیرش بعدی S6 ثبت شده‌اند و در این برش پیاده‌سازی نشده‌اند. رسیدن نتیجه GitHub به‌تنهایی گفتگوی ChatGPT را بیدار نمی‌کند.'
            : 'These remain mandatory later S6 acceptance requirements and are not implemented in this slice. A GitHub result does not by itself wake a normal ChatGPT conversation.'}
        </p>
        <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
          {(data?.projection?.s6AcceptanceRequirements || []).map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </section>
    </div>
  );
};

export default TecpControlCenter;
