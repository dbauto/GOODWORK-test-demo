/**
 * RecommendationService.gs — suggested actions built from verified data + deterministic policy results.
 * When AI is enabled it may only choose/annotate among rule-permitted candidate actions;
 * anything outside that set fails validation and the deterministic set is used.
 */
var RecommendationService = (function () {

  var ACTIONS = {
    APPROVE_BOOKING: { title: 'Approve standard booking request', exec: true },
    APPROVE_RESCHEDULE: { title: 'Approve eligible rescheduling', exec: true },
    CANCEL_SESSIONS: { title: 'Cancel specified sessions', exec: true },
    RETURN_CREDITS: { title: 'Return eligible credits', exec: true },
    RETAIN_CONSUMED_CREDIT: { title: 'Retain consumed credit', exec: true },
    OFFER_ALTERNATIVE: { title: 'Offer alternative coach availability', exec: false },
    REVIEW_POLICY_EXCEPTION: { title: 'Review policy exception', exec: true },
    INVESTIGATE_CREDIT_DISPUTE: { title: 'Investigate credit dispute', exec: true },
    REQUEST_CLARIFICATION: { title: 'Request clarification', exec: false },
    ROUTE_PACKAGE_INQUIRY: { title: 'Route package inquiry', exec: false },
    RETAIN_BOOKING: { title: 'Retain existing booking', exec: false },
    NO_ACTION: { title: 'No action required', exec: false },
    ESCALATE: { title: 'Escalate issue', exec: false }
  };

  var COMMON_TAIL = ['Recheck the latest email in Front before acting.', 'Confirm actual completion in the assistant.'];

  function card(key, a) {
    return {
      key: key, title: ACTIONS[key].title, requiresExecution: ACTIONS[key].exec,
      recommendedAction: a.recommendedAction || ACTIONS[key].title, reason: a.reason || '', policy: a.policy || '',
      student: a.student || '', sessions: a.sessions || [], proposedChange: a.proposedChange || 'None', creditImpact: a.creditImpact || null,
      alternatives: a.alternatives || [], humanDecision: a.humanDecision || 'Approve or reject', warnings: a.warnings || [],
      missingInfo: a.missingInfo || [], manualSteps: a.manualSteps || []
    };
  }

  function creditText(c) {
    if (!c) return 'Unknown';
    if (c.adjustment == null) return 'Pending decision (current ' + c.current + ')';
    return (c.adjustment >= 0 ? '+' : '') + c.adjustment + ' → projected ' + c.projected + ' (proposal)';
  }

  function build(a) {
    var pol = a.policy, cls = a.classification, ctx = a.context, idn = a.identity;
    var st = ctx && ctx.student;
    var stu = st ? st.name + ' (' + st.studentId + ')' : 'Unverified sender ' + idn.senderEmail;
    var sessions = (pol.affectedSessions || []).map(function (s) { return s.label + ' · ' + s.coach; });
    var warnings = [];
    if (cls.ambiguities) warnings = warnings.concat(cls.ambiguities);
    if (cls.assumptions) warnings = warnings.concat(cls.assumptions);
    (pol.notes || []).forEach(function (n) { warnings.push(n); });
    if (ctx && ctx.creditMeta && /unknown|Synthetic/i.test(ctx.creditMeta.validity)) warnings.push('Credit data: ' + ctx.creditMeta.validity + '.');
    var cards = [];
    var o = pol.outcome;
    var alts = (pol.alternatives || []).map(function (x) { return x.label + ' (' + x.coach + ')'; });
    var noticeTxt = (pol.notices || []).map(function (n) { return n.label + ': ' + n.display + (n.timely ? ' ✓' : ' — under ' + n.requiredHours + 'h'); }).join('; ');

    if (o === 'NO_ACTION') {
      cards.push(card('NO_ACTION', { reason: 'Automatic out-of-office reply; no request to act on.', student: stu, humanDecision: 'Confirm no action', manualSteps: ['Confirm no reply is needed.', 'Note any related open request from this sender (replies may be delayed).'], warnings: warnings }));
    } else if (o === 'REQUEST_CLARIFICATION') {
      var idBlocked = pol.flags.identityBlocked;
      cards.push(card('REQUEST_CLARIFICATION', {
        reason: idBlocked ? 'Sender email does not match exactly one student record (' + idn.status + '). Student-specific recommendations are blocked.' : 'Required details are missing or the affected session could not be identified.',
        student: stu, sessions: sessions, missingInfo: (cls.missingInformation || []).concat(idBlocked ? ['Registered email address or student identity'] : []),
        humanDecision: idBlocked ? 'Investigate identity, then request clarification or correct the student' : 'Request clarification',
        alternatives: idBlocked ? ['Correct student (manual verification)', 'Escalate'] : ['Escalate'],
        manualSteps: idBlocked ? ['Search Retool/Zoho for the sender yourself — the assistant will not guess by name.', 'If found, use "Correct student" to bind the right record.', 'Otherwise send the clarification draft.'] : ['Send the clarification draft.', 'Wait for the student\'s reply.'],
        warnings: warnings
      }));
    } else if (o === 'RETAIN_BOOKING') {
      cards.push(card('RETAIN_BOOKING', {
        reason: pol.flags.superseded ? 'A later message from the student withdraws this request.' : 'Student withdrew an earlier request; the class remains as booked.',
        student: stu, sessions: sessions, proposedChange: 'None — keep booking', creditImpact: pol.creditImpact,
        humanDecision: 'Confirm no change was made for the earlier request', policy: 'No policy change applies',
        manualSteps: ['Recheck Retool: confirm the booking was NOT cancelled or moved.', 'If it was changed, restore it manually and verify Zoho credits.', 'Notify coach via WhatsApp only if they were told about a change.'].concat(COMMON_TAIL),
        warnings: warnings
      }));
    } else if (o === 'APPROVE_RESCHEDULE') {
      cards.push(card('APPROVE_RESCHEDULE', {
        reason: 'Notice satisfied (' + noticeTxt + '), reschedule ' + pol.rescheduleProjection.projected + ' of ' + pol.rescheduleProjection.max + ', requested slot open.',
        policy: 'Reschedule ≥ ' + pol.policySnapshot.rescheduleNoticeHours + 'h notice, max ' + pol.policySnapshot.maxReschedules + ' per package',
        student: stu, sessions: sessions, proposedChange: sessions.join(', ') + ' → ' + pol.requestedSlot.label, creditImpact: pol.creditImpact, alternatives: alts,
        manualSteps: ['Recheck coach availability in Retool.', 'Move the session in Retool.', 'Verify Retool → Zoho sync (credits unchanged).', 'Update reschedule count if not automatic.', 'Notify coach via WhatsApp if needed.'].concat(COMMON_TAIL), warnings: warnings
      }));
    } else if (o === 'OFFER_ALTERNATIVE') {
      var why = pol.flags.duplicate ? 'Requested time duplicates an existing booking (' + pol.requestedSlot.label + ').' :
        (pol.requestedSlot && !pol.requestedSlot.available) ? 'Coach has no open slot at ' + pol.requestedSlot.label + '.' : 'No specific time requested.';
      cards.push(card('OFFER_ALTERNATIVE', {
        reason: why + ' Notice: ' + (noticeTxt || 'n/a') + '. Reschedules used ' + (pol.rescheduleProjection ? pol.rescheduleProjection.current + '/' + pol.rescheduleProjection.max : 'n/a') + '.',
        policy: 'Reschedule within limits; duplicate bookings blocked', student: stu, sessions: sessions,
        proposedChange: alts.length ? 'Offer: ' + alts.join(' · ') : 'No open slots in window — ask for other times', creditImpact: pol.creditImpact,
        alternatives: ['Escalate'], humanDecision: 'Approve offering these alternatives (no booking change yet)',
        manualSteps: ['Recheck coach availability in Retool for the offered slots.', 'Send reply offering alternatives.', 'When the student picks a slot, process it as a new rescheduling request.'], warnings: warnings
      }));
    } else if (o === 'REVIEW_POLICY_EXCEPTION') {
      var reasonEx = pol.flags.coupleDecision ? 'Couple-session policy is unconfirmed: can one partner attend alone, and does it use a credit?' :
        pol.flags.lateReschedule ? 'Late notice (' + noticeTxt + ') with emergency circumstances (' + (a.classification.emergencySignals || []).join(', ') + ').' :
          'Student has already used ' + (pol.rescheduleProjection ? pol.rescheduleProjection.current : '?') + ' of ' + pol.policySnapshot.maxReschedules + ' reschedules.';
      cards.push(card('REVIEW_POLICY_EXCEPTION', {
        reason: reasonEx, policy: pol.flags.coupleDecision ? 'Unconfirmed couple-session policy requires Paula' : 'Exceptions require Paula\'s judgment',
        student: stu, sessions: sessions,
        proposedChange: pol.requestedSlot ? 'If approved: ' + sessions.join(', ') + ' → ' + pol.requestedSlot.label + (pol.requestedSlot.available ? ' (slot open)' : ' (slot NOT open)') : (pol.flags.coupleDecision ? 'Decide attendance and credit treatment' : 'Decide exception'),
        creditImpact: pol.creditImpact, humanDecision: 'Approve policy exception, or reject and offer policy-compliant options',
        alternatives: pol.flags.coupleDecision ? ['Allow solo attendance (uses one credit)', 'Allow solo attendance (no credit)', 'Reschedule the couple class'] : ['Reject exception and keep booking', 'Offer alternative after exception decision', 'Escalate'],
        manualSteps: ['Review the student\'s circumstances.', 'Decide whether to approve an exception.', 'If approved, recheck coach availability.', 'Manually update the session in Retool.', 'Verify the resulting Zoho records.', 'Confirm actual completion in the assistant.'],
        warnings: warnings
      }));
    } else if (o === 'RETAIN_CONSUMED_CREDIT') {
      cards.push(card('RETAIN_CONSUMED_CREDIT', {
        reason: 'Late reschedule (' + noticeTxt + ') is treated as a late cancellation.', policy: 'Late rescheduling = late cancellation; credit consumed',
        student: stu, sessions: sessions, proposedChange: 'Cancel late session (credit consumed); replacement booking would use a new credit', creditImpact: pol.creditImpact,
        alternatives: ['Review policy exception', 'Offer alternative'], manualSteps: ['Cancel the session in Retool.', 'Verify Zoho shows the credit as consumed (no extra deduction).'].concat(COMMON_TAIL), warnings: warnings
      }));
    } else if (o === 'CANCEL_SESSIONS') {
      cards.push(card('CANCEL_SESSIONS', {
        reason: 'Cancellation of ' + sessions.length + ' session(s). ' + noticeTxt, policy: 'Cancellation ≥ ' + pol.policySnapshot.cancelNoticeHours + 'h returns the booked credit; late cancellation consumes it',
        student: stu, sessions: sessions, proposedChange: 'Cancel: ' + sessions.join('; '), creditImpact: pol.creditImpact,
        manualSteps: ['Recheck the latest email in Front.', 'Cancel each session in Retool.', 'Verify Retool → Zoho cancellation sync.', 'Reconcile credits in Zoho if sync did not return them.', 'Notify coach via WhatsApp.', 'Confirm actual completion in the assistant.'],
        warnings: warnings
      }));
      if (pol.creditImpact && pol.creditImpact.adjustment > 0) {
        cards.push(card('RETURN_CREDITS', {
          reason: pol.creditImpact.reason, policy: 'Timely cancellation returns the booked credit', student: stu, sessions: sessions,
          proposedChange: creditText(pol.creditImpact), creditImpact: pol.creditImpact, humanDecision: 'Covered by the cancellation approval',
          manualSteps: ['Verify returned credits in Zoho after cancellation sync.'], warnings: []
        }));
      }
    } else if (o === 'INVESTIGATE_CREDIT_DISPUTE') {
      cards.push(card('INVESTIGATE_CREDIT_DISPUTE', {
        reason: 'Student reports a failed class and requests a credit back. ' + (cls.historicalRef ? 'Referenced: "' + cls.historicalRef.text + '" (' + U.fmtKey(cls.historicalRef.date) + ', unverified).' : ''),
        policy: 'Credit disputes require manual investigation', student: stu, proposedChange: 'None until investigated', creditImpact: pol.creditImpact,
        missingInfo: ['Historical booking record for the referenced class', 'Coach / Zoom confirmation'], humanDecision: 'Investigate, then decide whether to return a credit',
        alternatives: ['Escalate to Mateo (Zoom link issue)'],
        manualSteps: ['Find the referenced class in Retool history.', 'Check with the coach (WhatsApp) / Zoom logs.', 'Decide on credit return.', 'If approved, adjust credit in Zoho manually.', 'Confirm actual completion in the assistant.'],
        warnings: warnings
      }));
    } else if (o === 'ROUTE_PACKAGE_INQUIRY') {
      cards.push(card('ROUTE_PACKAGE_INQUIRY', {
        reason: 'Inquiry about ' + [cls.primaryIntent].concat(cls.additionalIntents || []).map(function (i) { return ClassificationService.INTENT_LABELS[i]; }).join(', ') + '. Pricing/programme details are not in approved data — the assistant will not invent them.',
        student: stu, sessions: sessions, policy: 'No scheduling policy applies', humanDecision: 'Route to the right person or answer with approved programme info',
        manualSteps: ['Gather approved immersion/package details and pricing.', 'Edit the reply with confirmed information.', 'Consider a renewal conversation (package nearly complete).'], warnings: warnings
      }));
    } else {
      cards.push(card('ESCALATE', { reason: 'No policy rule matched.', student: stu, manualSteps: ['Escalate to the appropriate person.'], warnings: warnings }));
    }

    if (pol.flags.creditInquiry && st) {
      cards.push(card('NO_ACTION', {
        recommendedAction: 'Answer credit balance question', reason: 'Student asked how many classes remain. Records: ' + st.credits + ' credit(s) (' + (ctx.creditMeta.validity) + ').',
        student: stu, humanDecision: 'Verify balance in Zoho before quoting', manualSteps: ['Verify current balance in Zoho.', 'Quote verified balance in the final reply.'], warnings: []
      }));
    }

    return {
      primaryKey: cards[0].key,
      cards: cards,
      humanDecisionRequired: cards[0].key !== 'NO_ACTION' || !!pol.flags.creditInquiry,
      candidates: candidateKeys(o),
      summary: summaryText(a, cards[0]),
      source: 'Rules (deterministic)'
    };
  }

  function candidateKeys(o) {
    var base = [o, 'REQUEST_CLARIFICATION', 'ESCALATE'];
    if (o === 'OFFER_ALTERNATIVE' || o === 'APPROVE_RESCHEDULE') base.push('OFFER_ALTERNATIVE');
    if (o === 'REVIEW_POLICY_EXCEPTION') base.push('OFFER_ALTERNATIVE', 'RETAIN_BOOKING');
    return base.filter(function (k, i) { return base.indexOf(k) === i; });
  }

  function summaryText(a, top) {
    var cls = a.classification, idn = a.identity, st = a.context && a.context.student;
    var who = st ? st.name : 'An unverified sender (' + idn.senderEmail + ')';
    var label = ClassificationService.INTENT_LABELS[cls.primaryIntent];
    var extra = (cls.additionalIntents || []).map(function (i) { return ClassificationService.INTENT_LABELS[i]; });
    return who + ' — ' + label + (extra.length ? ' (+ ' + extra.join(', ') + ')' : '') + '. Suggested: ' + top.title + '.' + (cls.reason ? ' Reason given: "' + cls.reason + '"' : '');
  }

  /** Optional AI enhancement: may only re-rank/annotate rule-permitted candidates. */
  function enhanceWithAI(a, rec, requestId) {
    var ai = AIService.getPublicConfig();
    if (!(ai.enabled && ai.status === 'Connected')) return rec;
    try {
      var resp = AIService.callJSON(PromptService.suggestion(a, rec), 'suggested_actions', requestId);
      var j = resp.json || {};
      var errs = [];
      if (rec.candidates.indexOf(j.primaryActionKey) < 0) errs.push('primaryActionKey "' + j.primaryActionKey + '" not permitted by rules (' + rec.candidates.join(', ') + ')');
      if (typeof j.summary !== 'string' || !j.summary) errs.push('summary missing');
      if (j.rationale && typeof j.rationale !== 'string') errs.push('rationale must be string');
      if (errs.length) {
        AuditService.error('AI_OUTPUT_VALIDATION_FAILED', requestId, 'RecommendationService', errs.join('; '));
        rec.aiValidationErrors = errs;
        return rec;
      }
      if (j.primaryActionKey !== rec.primaryKey) {
        rec.warnings = (rec.warnings || []).concat(['AI preferred "' + ACTIONS[j.primaryActionKey].title + '" — shown as an alternative; rules outcome kept as primary.']);
      }
      rec.aiSummary = j.summary;
      rec.aiRationale = j.rationale || '';
      rec.source = 'Rules + AI annotation (' + resp.provider + ')';
      return rec;
    } catch (e) {
      AuditService.error('AI_CALL_FAILED', requestId, 'RecommendationService', String(e.message || e));
      return rec;
    }
  }

  return { ACTIONS: ACTIONS, build: build, enhanceWithAI: enhanceWithAI };
})();
