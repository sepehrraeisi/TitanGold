import assert from 'node:assert/strict';
import test from 'node:test';
import {
  authorizeOwnerDecision,
  resolveOwnerIdentityBinding,
  rejectSameUidCliAsOwnerIdentity,
} from '../src/ownerDecision.js';

test('unresolved owner identity fail-closes and admin role alone is insufficient', () => {
  const unresolved = resolveOwnerIdentityBinding({});
  assert.equal(unresolved.ok, false);
  assert.equal(unresolved.code, 'OWNER_IDENTITY_UNRESOLVED');
  const binding = resolveOwnerIdentityBinding({ TECP_OWNER_USER_ID: 'owner-42' });
  const adminOnly = authorizeOwnerDecision({
    authenticatedUser: { id: 'admin-1', role: 'admin' },
    sessionValid: true,
    ownerBinding: binding,
    decision: { decisionId: 'd1', action: 'STOP' },
  });
  assert.equal(adminOnly.code, 'ADMIN_ROLE_ALONE_INSUFFICIENT');
  const displayAdmin = authorizeOwnerDecision({
    authenticatedUser: { id: 'owner-42', role: 'Admin' },
    sessionValid: true,
    ownerBinding: binding,
    decision: { decisionId: 'd1', action: 'STOP' },
  });
  assert.equal(displayAdmin.code, 'INSUFFICIENT_PERMISSIONS');
  const owner = authorizeOwnerDecision({
    authenticatedUser: { id: 'owner-42', role: 'admin' },
    sessionValid: true,
    ownerBinding: binding,
    decision: { decisionId: 'd1', action: 'STOP' },
  });
  assert.equal(owner.ok, true);
  const stale = authorizeOwnerDecision({
    authenticatedUser: { id: 'owner-42', role: 'admin' },
    sessionValid: false,
    ownerBinding: binding,
    decision: { decisionId: 'd1', action: 'STOP' },
  });
  assert.equal(stale.code, 'SESSION_INVALID');
  assert.equal(rejectSameUidCliAsOwnerIdentity().ok, false);
});
