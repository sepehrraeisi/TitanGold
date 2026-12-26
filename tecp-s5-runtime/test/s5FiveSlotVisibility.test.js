import assert from 'node:assert/strict';
import test from 'node:test';
import { S5_SLOT_COUNT, S5_SLOT_BINDINGS } from '../src/osPrincipal.js';
import { measureFiveSlots, measureSlotResources } from '../src/resourceMeter.js';
import { projectRuntimeSlotState } from '../../tecp-task-manager/src/opsProjection.js';

test('five-slot capacity is preserved and resource measurement is truthful', () => {
  assert.equal(S5_SLOT_COUNT, 5);
  assert.equal(S5_SLOT_BINDINGS.length, 5);
  const measured = measureFiveSlots(S5_SLOT_BINDINGS.map((slot) => ({ slot: slot.slot, pid: null })));
  assert.equal(measured.length, 5);
  for (const row of measured) {
    assert.equal(row.measurable, false);
    assert.equal(row.rssKb, null);
  }
  const self = measureSlotResources({ slot: 1, pid: process.pid });
  assert.equal(self.measurable, true);
  assert.equal(Number.isInteger(self.rssKb), true);
});

test('slot projection does not infer success from missing process', () => {
  const projected = projectRuntimeSlotState({
    slot: 3,
    principalId: 'tecp-s5-3',
    sessionId: 's5-session-3',
    task: {
      taskId: 't3',
      status: 'RUNNING',
      createdAtMs: Date.now() - 1000,
      lease: { status: 'ACTIVE', expiresAtMs: Date.now() + 10_000 },
    },
    heartbeat: null,
    processAlive: false,
  });
  assert.equal(projected.projection, 'UNCERTAIN');
});
