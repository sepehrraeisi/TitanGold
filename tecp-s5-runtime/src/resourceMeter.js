/**
 * Bounded S5 resource measurement.
 * Reads process counters only. Does not open credentials, grants, or arbitrary paths.
 */

import { existsSync, readFileSync } from 'node:fs';

function readProcStat(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return null;
  const statPath = `/proc/${pid}/stat`;
  const statusPath = `/proc/${pid}/status`;
  if (!existsSync(statPath) || !existsSync(statusPath)) return null;
  try {
    const stat = readFileSync(statPath, 'utf8').trim().split(/\s+/);
    const status = readFileSync(statusPath, 'utf8');
    const rssMatch = status.match(/^VmRSS:\s+(\d+)\s+kB$/m);
    const utime = Number(stat[13]);
    const stime = Number(stat[14]);
    return {
      pid,
      utimeTicks: Number.isFinite(utime) ? utime : null,
      stimeTicks: Number.isFinite(stime) ? stime : null,
      rssKb: rssMatch ? Number(rssMatch[1]) : null,
    };
  } catch {
    return null;
  }
}

export function measureSlotResources({ slot, pid } = {}) {
  const sample = readProcStat(pid);
  return Object.freeze({
    slot: Number.isInteger(slot) ? slot : null,
    measurable: sample !== null,
    pid: sample ? sample.pid : null,
    rssKb: sample ? sample.rssKb : null,
    cpuTicks: sample && sample.utimeTicks != null && sample.stimeTicks != null
      ? sample.utimeTicks + sample.stimeTicks
      : null,
    source: sample ? 'PROC_STATUS' : 'UNAVAILABLE',
    note: sample
      ? 'Measured from live process counters'
      : 'Missing process counters are reported as unavailable, never as zero usage success',
  });
}

export function measureFiveSlots(bindings = []) {
  return Object.freeze(bindings.map((entry) => measureSlotResources(entry)));
}
