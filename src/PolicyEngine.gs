/**
 * PolicyEngine.gs — deterministic scheduling-policy evaluation.
 * Notice = original email receipt timestamp → affected session start (exact minutes).
 * Produces checks, notices, proposed credit impact, availability and an outcome code
 * that RecommendationService turns into suggested actions. Never mutates balances.
 */
var PolicyEngine = (function () {

  var ST = { PASS: 'Passed', FAIL: 'Failed', WARN: 'Warning', NA: 'Not applicable', UNKNOWN: 'Unknown' };

  function slotIso(dateKey, hhmm) {
    var p = U.keyToParts(dateKey);
    var t = hhmm.split(':');
    return U.etToIso(p.y, p.m, p.d, +t[0], +t[1]);
  }
  function sameInstant(a, b) { return new Date(a).getTime() === new Date(b).getTime(); }

  function findAffected(cls, sessions) {
    var ref = cls.existingSessionRef;
    if (!ref) return [];
    if (ref.rangeStart && ref.rangeEnd) {
      return sessions.filter(function (s) { var k = U.etParts(s.start).key; return k >= ref.rangeStart && k <= ref.rangeEnd; });
    }
    if (!ref.date) return [];
    return sessions.filter(function (s) {
      var p = U.etParts(s.start);
      if (p.key !== ref.date) return false;
      if (ref.time) return U.pad(p.h) + ':' + U.pad(p.mi) === ref.time;
      if (ref.hourHint != null) return p.h % 12 === ref.hourHint;
      return true;
    });
  }

  function evaluate(input) {
    var P = input.policy, meta = input.policyMeta, cls = input.cls, email = input.email, identity = input.identity, ctx = input.context;
    var related = input.related || {};
    var checks = [], notices = [], notes = [], alternatives = [], flags = {};
    var affected = [], requested = null, credit = null, outcome = null, reschedProjection = null;

    function add(key, label, status, detail, policyRef) { checks.push({ key: key, label: label, status: status, detail: detail || '', policy: policyRef || '' }); }
    function pack() {
      return {
        policyVersion: meta.version, policySnapshot: P, checks: checks, notices: notices, affectedSessions: affected, requestedSlot: requested,
        alternatives: alternatives, creditImpact: credit, rescheduleProjection: reschedProjection, flags: flags, outcome: outcome, notes: notes,
        evaluatedAt: U.nowIso()
      };
    }

    var verified = IdentityService.isVerified(identity);
    add('identity', 'Student identity verified', verified ? ST.PASS : ST.FAIL,
      verified ? identity.status + ' (' + identity.senderEmail + ')' : identity.status + ' — sender ' + identity.senderEmail + ' does not match exactly one student record.');

    if (cls.automaticReply) {
      add('autoreply', 'Automatic reply detected', ST.PASS, 'No scheduling request present.');
      outcome = 'NO_ACTION';
      credit = { current: verified && ctx ? ctx.student.credits : null, adjustment: 0, projected: verified && ctx ? ctx.student.credits : null, reason: 'Automatic reply — no credit impact.', proposal: true };
      flags.noAction = true;
      return pack();
    }

    if (!verified) {
      flags.blocked = true;
      flags.identityBlocked = true;
      ['Session ownership verified', 'Affected session identified', 'Notice requirement satisfied', 'Credit balance available'].forEach(function (l, i) {
        add('blocked' + i, l, ST.UNKNOWN, 'Blocked until identity is verified. No student-specific records were retrieved.');
      });
      add('info', 'Student information incomplete', ST.FAIL, 'Cannot apply student-specific policy without a verified identity.');
      outcome = 'REQUEST_CLARIFICATION';
      return pack();
    }

    var st = ctx.student;
    var I = cls.primaryIntent;
    var intents = [I].concat(cls.additionalIntents || []);
    var needsSession = ['rescheduling', 'cancellation', 'withdrawn_request', 'couple_session_inquiry'].indexOf(I) >= 0;

    // ---- affected sessions & ownership
    affected = findAffected(cls, ctx.sessions).map(function (s) { return { sessionId: s.sessionId, start: s.start, coach: s.coach, label: U.fmtShort(s.start) }; });
    if (I === 'package_completion' || intents.indexOf('package_completion') >= 0) {
      if (!affected.length && cls.existingSessionRef) affected = findAffected(cls, ctx.sessions).map(function (s) { return { sessionId: s.sessionId, start: s.start, coach: s.coach, label: U.fmtShort(s.start) }; });
    }
    if (needsSession) {
      add('ownership', 'Session ownership verified', affected.length ? ST.PASS : ST.FAIL,
        affected.length ? affected.length + ' booking(s) belong to ' + st.studentId : 'No booking for ' + st.studentId + ' matches the referenced date/time' + (cls.existingSessionRef ? ' (' + (cls.existingSessionRef.text || '') + ')' : '') + '.');
      add('affected', 'Affected session identified', affected.length ? ST.PASS : ST.FAIL,
        affected.length ? affected.map(function (a) { return a.label; }).join('; ') : 'Could not identify the affected session.');
    } else {
      add('affected', 'Affected session identified', ST.NA, 'Request does not change a booking.');
    }

    // ---- notice per affected session
    affected.forEach(function (a) {
      var mins = U.minutesBetween(email.receivedAt, a.start);
      var isResched = I === 'rescheduling';
      var reqHours = isResched ? P.rescheduleNoticeHours : P.cancelNoticeHours;
      notices.push({ sessionId: a.sessionId, sessionStart: a.start, label: a.label, minutes: mins, display: U.fmtDuration(mins), requiredHours: reqHours, timely: mins >= reqHours * 60, past: mins < 0 });
    });
    if (needsSession && I !== 'withdrawn_request' && notices.length) {
      var allTimely = notices.every(function (n) { return n.timely; });
      add('notice', 'Notice requirement satisfied', allTimely ? ST.PASS : ST.FAIL,
        notices.map(function (n) { return n.label + ': ' + n.display + ' notice (requires ' + n.requiredHours + 'h)'; }).join(' · '),
        (I === 'rescheduling' ? 'Rescheduling' : 'Cancellation') + ' notice ≥ ' + (I === 'rescheduling' ? P.rescheduleNoticeHours : P.cancelNoticeHours) + 'h');
    } else if (needsSession && I !== 'withdrawn_request') {
      add('notice', 'Notice requirement satisfied', ST.UNKNOWN, 'No affected session identified.');
    }

    var creditMeta = ctx.creditMeta;
    function creditBase(adj, reason) {
      return { current: st.credits, adjustment: adj, projected: adj == null ? null : st.credits + adj, reason: reason, proposal: true, source: creditMeta.source, validity: creditMeta.validity };
    }

    // ---- superseded by a later withdrawal from the same sender
    if (related.laterWithdrawal && (I === 'rescheduling' || I === 'cancellation')) {
      flags.superseded = true;
      notes.push('A later message from the same sender (' + related.laterWithdrawal.emailLabel + ', received ' + U.fmtShort(related.laterWithdrawal.receivedAt) + ') appears to withdraw this request. Relationship inferred from message content — no thread metadata available.');
      add('withdrawn', 'Later withdrawal detected', ST.WARN, 'Treat this request as withdrawn unless Paula confirms otherwise.');
    }

    // ---- intent-specific rules
    if (I === 'withdrawn_request') {
      add('prior', 'Earlier request identified', related.priorRequest ? ST.PASS : ST.WARN,
        related.priorRequest ? 'Withdraws ' + related.priorRequest.requestId + ' (' + related.priorRequest.emailLabel + ') — inferred from message content.' : 'No earlier open request from this student could be linked.');
      add('still', 'Booking still in place', affected.length ? ST.PASS : ST.UNKNOWN,
        affected.length ? 'Synthetic records still show the booking — confirm nothing was changed in Retool.' : 'Could not confirm booking.');
      outcome = 'RETAIN_BOOKING';
      credit = creditBase(0, 'Request withdrawn — booked credit stays applied to the class.');
    }

    if (I === 'rescheduling') {
      var used = st.reschedulesUsed || 0;
      var limitOk = used < P.maxReschedules;
      add('limit', 'Maximum reschedule limit', limitOk ? ST.PASS : ST.FAIL, used + ' of ' + P.maxReschedules + ' reschedules used for this package.', 'Max ' + P.maxReschedules + ' reschedules per package');
      reschedProjection = { current: used, projected: used + 1, max: P.maxReschedules };
      var timely = notices.length ? notices.every(function (n) { return n.timely; }) : null;

      // requested slot
      if (cls.requestedDate && cls.requestedTime) {
        var iso = slotIso(cls.requestedDate, cls.requestedTime);
        var avail = ctx.availability.filter(function (a) { return sameInstant(a.start, iso); })[0];
        var dup = ctx.sessions.filter(function (s) { return sameInstant(s.start, iso); })[0];
        requested = { start: iso, label: U.fmtShort(iso), coach: st.coach, available: !!avail, slotId: avail ? avail.slotId : null, duplicate: !!dup, duplicateSessionId: dup ? dup.sessionId : null };
        if (dup) {
          flags.duplicate = true;
          add('duplicate', 'Duplicate booking detected', ST.FAIL, 'Student already has a booking at ' + requested.label + ' (' + dup.sessionId + '). Blocked until resolved.', 'Duplicate bookings are flagged and blocked');
        } else add('duplicate', 'Duplicate booking detected', ST.PASS, 'No existing booking at the requested time.');
        add('slot', 'Requested slot available', avail ? ST.PASS : ST.FAIL, avail ? st.coach + ' is open at ' + requested.label + ' (' + avail.slotId + ').' : st.coach + ' has no open slot at ' + requested.label + ' in the availability data.');
      } else if (cls.requestedDate) {
        add('slot', 'Requested slot available', ST.UNKNOWN, 'Requested date given without a time.');
      } else if (cls.requestedWindow) {
        add('slot', 'Requested slot available', ST.NA, 'No specific slot requested — window: ' + cls.requestedWindow.label + '.');
      } else {
        add('slot', 'Requested slot available', ST.UNKNOWN, 'No new date/time provided.');
      }

      // alternatives with assigned coach
      var winStart = cls.requestedWindow ? cls.requestedWindow.start : U.etParts(email.receivedAt).key;
      var winEnd = cls.requestedWindow ? cls.requestedWindow.end : U.addDays(winStart, 21);
      alternatives = ctx.availability.filter(function (a) {
        var k = U.etParts(a.start).key;
        var notOwn = !ctx.sessions.some(function (s) { return sameInstant(s.start, a.start); });
        var future = U.minutesBetween(email.receivedAt, a.start) >= P.rescheduleNoticeHours * 60;
        return notOwn && future && k >= winStart && k <= winEnd && !(requested && requested.available && sameInstant(a.start, requested.start));
      }).map(function (a) { return { slotId: a.slotId, start: a.start, label: U.fmtShort(a.start), coach: a.coach }; });

      if (cls.emergencySignals && cls.emergencySignals.length) {
        flags.emergency = true;
        add('emergency', 'Emergency circumstances mentioned', ST.WARN, 'Signals: ' + cls.emergencySignals.join(', ') + '. Emergency exceptions require Paula\'s judgment.', 'Emergency exceptions require Paula');
      }

      if (flags.superseded) {
        outcome = 'RETAIN_BOOKING';
        credit = creditBase(0, 'Superseded by later withdrawal — no credit change.');
      } else if (!affected.length) {
        flags.dataValidation = true;
        outcome = 'REQUEST_CLARIFICATION';
        credit = creditBase(null, 'Unknown until the affected session is identified.');
      } else if (timely === false) {
        flags.lateReschedule = true;
        add('late', 'Late reschedule', ST.FAIL, 'Less than ' + P.rescheduleNoticeHours + 'h notice — treated as a late cancellation (booked credit consumed).', 'Late rescheduling = late cancellation');
        outcome = flags.emergency ? 'REVIEW_POLICY_EXCEPTION' : 'RETAIN_CONSUMED_CREDIT';
        flags.exceptionRequired = !!flags.emergency;
        credit = creditBase(requested ? -1 : 0, 'Late notice: the booked credit is consumed (not deducted again). ' + (requested ? 'Booking the replacement class would take one new credit.' : ''));
      } else if (!limitOk) {
        flags.exceptionRequired = true;
        add('exception', 'Policy exception required', ST.WARN, 'Reschedule limit reached — only Paula can approve an exception.');
        outcome = 'REVIEW_POLICY_EXCEPTION';
        credit = creditBase(0, 'Timely reschedule moves the existing booked credit; no change if an exception is approved.');
      } else if (flags.duplicate || (requested && !requested.available) || (!requested && cls.requestedWindow) || (cls.requestedDate && !cls.requestedTime)) {
        outcome = 'OFFER_ALTERNATIVE';
        credit = creditBase(0, 'Rescheduling moves the existing booked credit — no change.');
      } else if (requested && requested.available) {
        outcome = 'APPROVE_RESCHEDULE';
        credit = creditBase(0, 'Rescheduling moves the existing booked credit — no change.');
      } else {
        outcome = 'REQUEST_CLARIFICATION';
        credit = creditBase(0, 'No change until a new time is agreed.');
      }
    }

    if (I === 'cancellation') {
      if (flags.superseded) {
        outcome = 'RETAIN_BOOKING';
        credit = creditBase(0, 'Superseded by later withdrawal — no credit change.');
      } else if (!affected.length) {
        flags.dataValidation = true;
        outcome = 'REQUEST_CLARIFICATION';
        credit = creditBase(null, 'Unknown until the affected sessions are identified.');
      } else {
        var timelyN = notices.filter(function (n) { return n.timely && !n.past; }).length;
        var lateN = notices.length - timelyN;
        var adj = P.returnCreditTimelyCancel ? timelyN : 0;
        credit = creditBase(adj, timelyN + ' timely cancellation(s) → ' + adj + ' credit(s) returned; ' + lateN + ' late cancellation(s) → booked credit consumed (not deducted again).');
        credit.perSession = notices.map(function (n) { return { label: n.label, notice: n.display, timely: n.timely, adjustment: n.timely && P.returnCreditTimelyCancel ? 1 : 0 }; });
        if (lateN) flags.lateCancellation = true;
        if (lateN && cls.emergencySignals && cls.emergencySignals.length) { flags.emergency = true; flags.exceptionRequired = true; }
        outcome = flags.exceptionRequired ? 'REVIEW_POLICY_EXCEPTION' : 'CANCEL_SESSIONS';
      }
    }

    if (I === 'couple_session_inquiry') {
      add('couple', 'Couple-session policy', P.coupleSessionPolicy === 'unconfirmed_paula_decides' ? ST.WARN : ST.PASS,
        P.coupleSessionPolicy === 'unconfirmed_paula_decides' ? 'Handbook does not confirm whether one partner may attend alone or whether it uses a credit — Paula decides.' : 'Configured: ' + P.coupleSessionPolicy, 'Unconfirmed couple-session policies require Paula');
      if (!st.isCouple) add('couplepkg', 'Couple package', ST.WARN, 'Student package is not marked as a couple package.');
      flags.coupleDecision = P.coupleSessionPolicy === 'unconfirmed_paula_decides';
      flags.exceptionRequired = flags.coupleDecision;
      outcome = 'REVIEW_POLICY_EXCEPTION';
      if (P.coupleSessionPolicy === 'one_partner_may_attend_uses_credit') credit = creditBase(0, 'Class proceeds as booked; booked credit applies.');
      else credit = creditBase(null, 'Credit treatment depends on Paula\'s couple-session decision.');
    }

    if (I === 'credit_dispute') {
      flags.disputeInvestigation = true;
      add('dispute', 'Credit dispute requires investigation', ST.WARN, 'Manual investigation required by policy.', 'Credit disputes require manual investigation');
      add('history', 'Historical booking record available', ST.FAIL, ctx.historyMeta.validity + (cls.historicalRef ? ' (referenced: ' + cls.historicalRef.text + ' → ' + U.fmtKey(cls.historicalRef.date) + ')' : ''));
      add('source', 'Data source unavailable', ST.WARN, 'Session attendance / Zoom logs are not available to the assistant.');
      outcome = 'INVESTIGATE_CREDIT_DISPUTE';
      credit = creditBase(null, 'Potential +1 credit only if Paula\'s investigation confirms the class failed. No adjustment proposed yet.');
    }

    if (['immersion_inquiry', 'package_inquiry', 'package_renewal', 'package_completion'].indexOf(I) >= 0) {
      add('route', 'Package / programme inquiry', ST.NA, 'No scheduling policy applies; requires Paula or sales information not in approved data.');
      if (intents.indexOf('package_completion') >= 0) add('lastclass', 'Package nearly complete', ST.WARN, st.credits + ' credit(s) remaining; next booking ' + (ctx.sessions[0] ? U.fmtShort(ctx.sessions[0].start) : 'none') + '.');
      outcome = 'ROUTE_PACKAGE_INQUIRY';
      credit = creditBase(0, 'Inquiry only — no credit impact.');
    }

    if (I === 'new_booking') {
      add('balance', 'Credit balance available', st.credits > 0 ? ST.PASS : ST.FAIL, st.credits + ' credit(s) available.');
      outcome = st.credits > 0 && requested && requested.available ? 'APPROVE_BOOKING' : 'OFFER_ALTERNATIVE';
      credit = creditBase(-1, 'A credit is taken when a class is booked.');
    }

    if (I === 'other_unclear') { outcome = 'REQUEST_CLARIFICATION'; credit = creditBase(0, 'No change.'); }

    // credit balance check / inquiry
    if (!checks.some(function (c) { return c.key === 'balance'; })) {
      add('balance', 'Credit balance available', st.credits > 0 ? ST.PASS : ST.WARN, st.credits + ' credit(s) on record · source ' + creditMeta.source + ' · ' + creditMeta.validity);
    }
    if (intents.indexOf('credit_inquiry') >= 0) {
      flags.creditInquiry = true;
      notes.push('Student asked about remaining credits: records show ' + st.credits + ' (' + creditMeta.validity + '). Verify in Zoho before quoting.');
    }
    if (cls.missingInformation && cls.missingInformation.length) add('missing', 'Student information incomplete', ST.WARN, cls.missingInformation.join('; '));
    if (cls.ambiguities && cls.ambiguities.length) add('ambiguity', 'Interpretation ambiguities', ST.WARN, cls.ambiguities.join(' '));
    if (flags.exceptionRequired) add('exceptionReq', 'Policy exception required', ST.WARN, 'Paula must decide.');
    if (!outcome) { outcome = 'ESCALATE'; notes.push('No policy rule matched — escalate. The assistant does not invent policies.'); }
    return pack();
  }

  return { evaluate: evaluate, STATUS: ST };
})();
