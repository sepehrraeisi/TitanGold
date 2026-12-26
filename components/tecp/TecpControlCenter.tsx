import React, { useCallback, useEffect, useState } from 'react';
import { useLanguage } from '../../context/LanguageContext.tsx';
import {
  fetchTecpControlCenterObservation,
  createTecpControlCenterTask,
  stopTecpControlCenterTask,
  acceptTecpControlCenterTask,
  rejectTecpControlCenterTask,
  pollTecpControlCenterMailbox,
  authorizeTecpControlCenterTask,
  correlateTecpControlCenterTask,
  dispatchTecpControlCenterTask,
  deliverTecpControlCenterTask,
} from '../../services/api.ts';

type Observation = {
  ok: boolean;
  configured: boolean;
  managementAvailable: boolean;
  liveBridgeEstablished: boolean;
  projection?: {
    queue: Array<{ taskId: string; priority: number; dependsOnTaskIds: string[]; goal: string }>;
    tasks: Array<{
      taskId: string;
      status: string;
      priority: number;
      lastActivityAtMs: number | null;
      durationMs: number | null;
      stopReason: string | null;
      githubCorrelation: { externalId?: string } | null;
      linearCorrelation: { externalId?: string } | null;
    }>;
    slots: Array<{
      slot: number;
      projection: string;
      taskId: string | null;
      lastActivityAtMs?: number | null;
      durationMs?: number | null;
      stopReason?: string | null;
      resources?: { measurable?: boolean; rssKb?: number | null };
    }>;
  };
};

const TecpControlCenter: React.FC = () => {
  const { language } = useLanguage();
  const fa = language === 'fa';
  const [data, setData] = useState<Observation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [taskId, setTaskId] = useState('');
  const [goal, setGoal] = useState('');

  const reload = useCallback(async () => {
    try {
      const next = await fetchTecpControlCenterObservation();
      setData(next);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'observation failed');
    }
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  const onCreate = async () => {
    try {
      await createTecpControlCenterTask({
        taskId,
        goal,
        baseSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        fileAllowlist: ['s5-ops/e2e-001.txt'],
        priority: 1,
        action: 'CREATE',
        decisionId: `ui-${Date.now()}`,
      });
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'create failed');
    }
  };

  const onStop = async (id: string) => {
    try {
      await stopTecpControlCenterTask({ taskId: id, action: 'STOP', decisionId: `ui-stop-${Date.now()}` });
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'stop failed');
    }
  };

  const onAccept = async (id: string) => {
    try {
      await acceptTecpControlCenterTask({ taskId: id, action: 'ACCEPT', decisionId: `ui-accept-${Date.now()}` });
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'accept failed');
    }
  };

  const onReject = async (id: string) => {
    try {
      await rejectTecpControlCenterTask({ taskId: id, action: 'REJECT', decisionId: `ui-reject-${Date.now()}`, reason: 'OWNER_REJECTED' });
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'reject failed');
    }
  };

  const onPoll = async () => {
    try {
      await pollTecpControlCenterMailbox();
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'poll failed');
    }
  };

  const onAuthorize = async (id: string) => {
    try {
      await authorizeTecpControlCenterTask({ taskId: id, action: 'AUTHORIZE', decisionId: `ui-auth-${Date.now()}` });
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'authorize failed');
    }
  };

  const onCorrelate = async (id: string) => {
    try {
      await correlateTecpControlCenterTask({ taskId: id, action: 'CORRELATE', decisionId: `ui-corr-${Date.now()}` });
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'correlate failed');
    }
  };

  const onDispatch = async (id: string) => {
    try {
      await dispatchTecpControlCenterTask({ taskId: id, action: 'DISPATCH', decisionId: `ui-disp-${Date.now()}` });
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'dispatch failed');
    }
  };

  const onDeliver = async (id: string) => {
    try {
      await deliverTecpControlCenterTask({ taskId: id, action: 'DELIVER', decisionId: `ui-del-${Date.now()}` });
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'deliver failed');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{fa ? 'مرکز کنترل TECP' : 'TECP Control Center'}</h1>
        <p className="text-sm text-muted-foreground">
          {fa
            ? 'مشاهده فقط‌خواندنی از وضعیت واقعی TECP. مدیریت نیازمند هویت مالک است.'
            : 'Read-only observation of TECP state. Management requires Owner identity.'}
        </p>
      </div>
      {error && <div className="rounded-lg border border-destructive/40 p-3 text-sm">{error}</div>}
      <section className="rounded-xl border border-border p-4">
        <h2 className="mb-3 font-medium">{fa ? 'پنج اسلات Cursor' : 'Five Cursor slots'}</h2>
        <div className="grid gap-3 md:grid-cols-5">
          {(data?.projection?.slots || []).map((slot) => (
            <div key={slot.slot} className="rounded-lg bg-secondary/40 p-3 text-sm">
              <div className="font-medium">Slot {slot.slot}</div>
              <div>{slot.projection}</div>
              <div className="text-muted-foreground">{slot.taskId || '—'}</div>
              <div className="text-xs text-muted-foreground">
                {fa ? 'آخرین فعالیت' : 'Last activity'}: {slot.lastActivityAtMs || '—'}
              </div>
              <div className="text-xs text-muted-foreground">
                RSS: {slot.resources?.measurable ? `${slot.resources.rssKb} kB` : (fa ? 'اندازه‌گیری نشده' : 'unavailable')}
              </div>
              <div className="text-xs text-muted-foreground">
                {fa ? 'توقف' : 'Stop'}: {slot.stopReason || '—'}
              </div>
            </div>
          ))}
        </div>
      </section>
      <section className="rounded-xl border border-border p-4">
        <h2 className="mb-3 font-medium">{fa ? 'صف و اولویت' : 'Queue and priorities'}</h2>
        <ul className="space-y-2 text-sm">
          {(data?.projection?.queue || []).map((item) => (
            <li key={item.taskId}>
              {item.taskId} · p{item.priority} · {item.goal}
            </li>
          ))}
        </ul>
      </section>
      <section className="rounded-xl border border-border p-4">
        <h2 className="mb-3 font-medium">{fa ? 'وظایف' : 'Tasks'}</h2>
        <div className="space-y-2 text-sm">
          {(data?.projection?.tasks || []).map((task) => (
            <div key={task.taskId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-secondary/30 p-3">
              <div>
                <div className="font-medium">{task.taskId} · {task.status}</div>
                <div className="text-muted-foreground">
                  {fa ? 'آخرین فعالیت' : 'Last activity'}: {task.lastActivityAtMs || '—'} ·
                  {fa ? ' مدت' : ' duration'}: {task.durationMs ?? '—'} ·
                  {fa ? ' توقف' : ' stop'}: {task.stopReason || '—'}
                </div>
                <div className="text-xs text-muted-foreground">
                  GitHub: {task.githubCorrelation?.externalId || '—'} · Linear: {task.linearCorrelation?.externalId || '—'}
                </div>
              </div>
              {data?.managementAvailable && (
                <div className="flex gap-2">
                  <button className="rounded-md border border-border px-3 py-1" onClick={() => onAuthorize(task.taskId)}>
                    {fa ? 'مجوز اجرا' : 'Authorize'}
                  </button>
                  <button className="rounded-md border border-border px-3 py-1" onClick={() => onCorrelate(task.taskId)}>
                    {fa ? 'همبستگی' : 'Correlate'}
                  </button>
                  <button className="rounded-md border border-border px-3 py-1" onClick={() => onDispatch(task.taskId)}>
                    {fa ? 'اعزام' : 'Dispatch'}
                  </button>
                  <button className="rounded-md border border-border px-3 py-1" onClick={() => onDeliver(task.taskId)}>
                    {fa ? 'تحویل نتیجه' : 'Deliver'}
                  </button>
                  <button className="rounded-md border border-border px-3 py-1" onClick={() => onAccept(task.taskId)}>
                    {fa ? 'پذیرش' : 'Accept'}
                  </button>
                  <button className="rounded-md border border-border px-3 py-1" onClick={() => onReject(task.taskId)}>
                    {fa ? 'رد' : 'Reject'}
                  </button>
                  <button className="rounded-md border border-border px-3 py-1" onClick={() => onStop(task.taskId)}>
                    {fa ? 'توقف کنترل‌شده' : 'Controlled stop'}
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>
      <section className="rounded-xl border border-border p-4">
        <h2 className="mb-3 font-medium">{fa ? 'ایجاد وظیفه' : 'Create task'}</h2>
        <div className="flex flex-col gap-2 md:flex-row">
          <input className="rounded-md border border-border bg-background px-3 py-2" value={taskId} onChange={(e) => setTaskId(e.target.value)} placeholder="task id" />
          <input className="flex-1 rounded-md border border-border bg-background px-3 py-2" value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="goal" />
          <button className="rounded-md bg-primary px-4 py-2 text-primary-foreground" onClick={onCreate} disabled={!data?.managementAvailable}>
            {fa ? 'ثبت' : 'Submit'}
          </button>
          <button className="rounded-md border border-border px-4 py-2" onClick={onPoll}>
            {fa ? 'نظرسنجی صندوق' : 'Poll mailbox'}
          </button>
        </div>
        {!data?.managementAvailable && (
          <p className="mt-2 text-xs text-muted-foreground">
            {fa ? 'مدیریت تا پیکربندی هویت مالک غیرفعال است.' : 'Management remains fail-closed until Owner identity is configured.'}
          </p>
        )}
      </section>
    </div>
  );
};

export default TecpControlCenter;
