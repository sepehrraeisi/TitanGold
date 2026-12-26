/**
 * Authenticated Owner decisions for TECP.
 * Admin role alone is insufficient. Same-UID CLI acknowledgement is not Owner identity.
 */

export function resolveOwnerIdentityBinding(env = process.env) {
  const ownerUserId = typeof env.TECP_OWNER_USER_ID === 'string' ? env.TECP_OWNER_USER_ID.trim() : '';
  if (!ownerUserId) {
    return {
      ok: false,
      code: 'OWNER_IDENTITY_UNRESOLVED',
      ownerUserId: null,
      note: 'Owner user id is not invented; unresolved configuration fail-closes management',
    };
  }
  return { ok: true, code: 'OK', ownerUserId };
}

export function authorizeOwnerDecision({
  authenticatedUser,
  sessionValid,
  requiredRole = 'Admin',
  ownerBinding,
  decision,
} = {}) {
  if (!authenticatedUser || !authenticatedUser.id) {
    return { ok: false, code: 'UNAUTHENTICATED' };
  }
  if (sessionValid !== true) {
    return { ok: false, code: 'SESSION_INVALID' };
  }
  if (!ownerBinding || ownerBinding.ok !== true) {
    return { ok: false, code: 'OWNER_IDENTITY_UNRESOLVED' };
  }
  if (authenticatedUser.role !== requiredRole) {
    return { ok: false, code: 'INSUFFICIENT_PERMISSIONS' };
  }
  if (String(authenticatedUser.id) !== String(ownerBinding.ownerUserId)) {
    return {
      ok: false,
      code: 'ADMIN_ROLE_ALONE_INSUFFICIENT',
      note: 'Admin role does not establish Owner identity',
    };
  }
  if (!decision || typeof decision !== 'object' || !decision.decisionId || !decision.action) {
    return { ok: false, code: 'OWNER_DECISION_INCOMPLETE' };
  }
  return {
    ok: true,
    code: 'OWNER_DECISION_AUTHORIZED',
    ownerUserId: ownerBinding.ownerUserId,
    decisionId: decision.decisionId,
    action: decision.action,
    authorityClass: 'AUTHENTICATED_OWNER_DECISION',
  };
}

export function rejectSameUidCliAsOwnerIdentity() {
  return {
    ok: false,
    code: 'SAME_UID_CLI_IS_NOT_AUTHENTICATED_OWNER_IDENTITY',
  };
}
