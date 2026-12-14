/**
 * IdentityService.gs — deterministic student identity matching.
 * Only the sender's actual email address is matched (case/whitespace normalised).
 * Names are NEVER used for automatic matching.
 */
var IdentityService = (function () {
  var STATUS = {
    VERIFIED: 'Verified exact match',
    UNKNOWN: 'Unknown student',
    MULTIPLE: 'Multiple matches',
    MANUAL: 'Manually verified',
    REJECTED: 'Incorrect match rejected',
    REQUIRED: 'Verification required'
  };

  function normalizeEmail(raw) {
    var s = String(raw || '').trim();
    var m = s.match(/<([^>]+)>/);
    if (m) s = m[1];
    return s.replace(/\s+/g, '').toLowerCase();
  }

  function match(fromEmail, students) {
    var sender = normalizeEmail(fromEmail);
    var hits = (students || []).filter(function (s) { return normalizeEmail(s.email) === sender; });
    if (hits.length === 1) {
      return { status: STATUS.VERIFIED, studentId: hits[0].studentId, senderEmail: sender, matchedEmail: normalizeEmail(hits[0].email), method: 'Exact email match (normalised)', candidates: 1 };
    }
    if (hits.length > 1) {
      // Do not expose any candidate details.
      return { status: STATUS.MULTIPLE, studentId: null, senderEmail: sender, method: 'Exact email match (normalised)', candidates: hits.length };
    }
    return { status: STATUS.UNKNOWN, studentId: null, senderEmail: sender, method: 'Exact email match (normalised)', candidates: 0 };
  }

  function isVerified(identity) {
    return !!identity && !!identity.studentId && (identity.status === STATUS.VERIFIED || identity.status === STATUS.MANUAL);
  }

  return { STATUS: STATUS, normalizeEmail: normalizeEmail, match: match, isVerified: isVerified };
})();
