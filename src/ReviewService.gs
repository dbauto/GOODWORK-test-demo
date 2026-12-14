/**
 * ReviewService.gs — the three human checkpoints.
 *  1. Identity & request  2. Suggested action  3. Final email reply
 * Approvals only change internal application state; nothing here calls an external system.
 * Every approval stores a basis hash; any material change invalidates it.
 */
var ReviewService = (function () {

  function actionKey(req) {
    var r = req.reviewJson || {};
    if (r.decision && r.decision.editedAction && r.decision.editedAction.key) return r.decision.editedAction.key;
    return req.analysisJson && req.analysisJson.recommendation ? req.analysisJson.recommendation.primaryKey : '';
  }

  function basisHash(req) {
    var a = req.analysisJson || {};
    return U.hash({
      student: req.studentId || '', identity: req.identityStatus || '',
      sessions: ((a.policy && a.policy.affectedSessions) || []).map(function (s) { return s.sessionId; }),
      policy: req.policyVersion || '', action: actionKey(req),
      requested: a.policy && a.policy.requestedSlot ? a.policy.requestedSlot.start : ''
    });
  }

  function addHistory(review, user, event, detail) {
    review.history = review.history || [];
    review.history.push({ at: U.nowIso(), by: (user && user.email) || 'system', event: event, detail: detail || '' });
  }

  function saveReview(req, review) { SheetService.update('Requests', req.requestId, { reviewJson: review, updatedAt: U.nowIso() }); }

  function record(req, checkpoint, decision, note, user) {
    var row = { approvalId: U.uuid('APR'), requestId: req.requestId, checkpoint: checkpoint, decision: decision, basisHash: basisHash(req), reviewer: (user && user.email) || '', createdAt: U.nowIso(), note: note || '', valid: true, invalidatedReason: '' };
    SheetService.insert('Approvals', row);
    AuditService.activity('HUMAN_APPROVAL_RECORDED', req.requestId, 'ReviewService', 'Checkpoint ' + checkpoint + ': ' + decision + (note ? ' — ' + note : ''), 'Info');
    return row;
  }

  function invalidateApprovals(requestId, checkpoint, reason) {
    var n = 0;
    SheetService.getAll('Approvals').forEach(function (a) {
      if (a.requestId === requestId && a.valid && (checkpoint == null || String(a.checkpoint) === String(checkpoint))) {
        SheetService.update('Approvals', a.approvalId, { valid: false, invalidatedReason: reason });
        n++;
      }
    });
    if (n) AuditService.activity('APPROVAL_INVALIDATED', requestId, 'ReviewService', n + ' approval(s) invalidated: ' + reason, 'Warning');
    return n;
  }

  function validApproval(req, checkpoint) {
    var h = basisHash(req);
    return SheetService.getAll('Approvals').filter(function (a) {
      return a.requestId === req.requestId && a.valid && String(a.checkpoint) === String(checkpoint) && a.basisHash === h;
    }).pop() || null;
  }

  // ---------------------------------------------------------------- checkpoint 1
  function verifyIdentity(requestId, confirm, user) {
    var req = WorkflowService.getRequest(requestId);
    if (req.stale) throw new Error('Recommendation is stale — re-evaluate first.');
    var idn = req.analysisJson.identity;
    if (!IdentityService.isVerified(idn)) throw new Error('Identity is not verified. Use "Correct student" or "Request clarification".');
    var need = ['student', 'session', 'intent', 'interpretation'];
    var missing = need.filter(function (k) { return confirm[k] !== true; });
    if (missing.length) throw new Error('Confirm all items before verifying: ' + missing.join(', '));
    var review = req.reviewJson || {};
    review.checkpoint1 = { by: user.email, at: U.nowIso(), confirm: confirm, basisHash: basisHash(req) };
    addHistory(review, user, 'Checkpoint 1 confirmed', 'Student, session, intent and interpretation verified');
    saveReview(req, review);
    record(req, 1, 'Identity & request verified', '', user);
    return WorkflowService.getRequest(requestId);
  }

  function correctStudent(requestId, studentId, note, user) {
    var req = WorkflowService.getRequest(requestId);
    if (req.status === 'Completed') throw new Error('Completed requests cannot be changed.');
    var st = SheetService.find('Students', studentId);
    if (!st) throw new Error('Student not found.');
    if (!note || String(note).trim().length < 5) throw new Error('Explain how the identity was confirmed (min. 5 characters).');
    var prev = req.analysisJson && req.analysisJson.identity;
    var forced = { status: IdentityService.STATUS.MANUAL, studentId: studentId, senderEmail: prev ? prev.senderEmail : '', method: 'Manually verified by ' + user.email, note: note, previousStatus: prev ? prev.status : '', previousStudentId: prev ? prev.studentId : null };
    AuditService.activity('IDENTITY_CORRECTED', requestId, 'ReviewService', 'Student set to ' + studentId + ' (was ' + (forced.previousStudentId || 'none') + '): ' + note, 'Warning');
    return WorkflowService.reprocess(requestId, 'Identity corrected to ' + studentId, forced);
  }

  function rejectMatch(requestId, note, user) {
    var req = WorkflowService.getRequest(requestId);
    var prev = req.analysisJson && req.analysisJson.identity;
    var forced = { status: IdentityService.STATUS.REJECTED, studentId: null, senderEmail: prev ? prev.senderEmail : '', method: 'Match rejected by ' + user.email, note: note || '', previousStudentId: prev ? prev.studentId : null };
    AuditService.activity('IDENTITY_VERIFICATION_FAILED', requestId, 'ReviewService', 'Match rejected by reviewer' + (note ? ': ' + note : ''), 'Warning');
    return WorkflowService.reprocess(requestId, 'Identity match rejected', forced);
  }

  function requestClarification(requestId, note, user) {
    return decideAction(requestId, 'clarify', note, null, user);
  }

  // ---------------------------------------------------------------- checkpoint 2
  var DECIDABLE = ['Identity Verification Required', 'Data Validation Required', 'Pending Action Approval', 'Policy Exception Required', 'Action Rejected',
    'Pending Manual Execution', 'Manual Execution Failed', 'Pending Final Reply', 'Pending Reply Approval', 'Awaiting Student Clarification', 'Escalated'];

  function decideAction(requestId, decision, note, editedAction, user) {
    var req = WorkflowService.getRequest(requestId);
    var a = req.analysisJson;
    if (DECIDABLE.indexOf(req.status) < 0) throw new Error('No decision can be recorded in status "' + req.status + '".');
    if (req.stale && decision !== 'escalate') throw new Error('Recommendation is stale (' + req.staleReason + '). Re-evaluate first.');
    var review = req.reviewJson || {};
    var flags = a.policy.flags || {};
    var c1 = review.checkpoint1 && review.checkpoint1.basisHash;
    var needsC1 = ['approve', 'approve_exception', 'edit', 'reject', 'no_action'].indexOf(decision) >= 0;
    if (needsC1) {
      if (!IdentityService.isVerified(a.identity)) throw new Error('Identity must be verified before this decision.');
      if (!c1) throw new Error('Complete Checkpoint 1 (identity & request) first.');
    }
    var key = a.recommendation.primaryKey;
    if (decision === 'approve') {
      if (flags.exceptionRequired) throw new Error('This request needs a policy-exception decision — use "Approve policy exception" or reject.');
      if (flags.duplicate && key === 'APPROVE_RESCHEDULE') throw new Error('Duplicate booking is blocking this action.');
    }
    if (decision === 'approve_exception' && !flags.exceptionRequired) throw new Error('No policy exception is pending for this request.');
    if (decision === 'edit') {
      if (!editedAction || !RecommendationService.ACTIONS[editedAction.key]) throw new Error('Choose a valid action.');
      if (!editedAction.description || String(editedAction.description).trim().length < 5) throw new Error('Describe the edited action.');
    }
    if (decision === 'no_action' && !(key === 'NO_ACTION' || key === 'RETAIN_BOOKING')) {
      if (!note) throw new Error('Add a note explaining why no action is needed.');
    }

    // a new decision supersedes previous action/reply approvals and execution records
    invalidateApprovals(requestId, 2, 'Decision changed');
    invalidateApprovals(requestId, 3, 'Decision changed');
    ReplyService.invalidateAll(requestId, 'Decision changed');
    review.decision = { decision: decision, note: note || '', editedAction: decision === 'edit' ? editedAction : null, by: user.email, at: U.nowIso() };
    addHistory(review, user, 'Decision: ' + decision, note || '');
    var effKey = decision === 'edit' ? editedAction.key : key;
    var needsExec = (decision === 'approve' || decision === 'approve_exception' || decision === 'edit') && RecommendationService.ACTIONS[effKey].exec;
    review.execution = needsExec ? { status: 'Pending manual execution', tasks: ExecutionService.tasksFor(effKey, a), outcome: null, updatedAt: U.nowIso() } : { status: 'Not required', tasks: [], outcome: null, updatedAt: U.nowIso() };
    saveReview(req, review);
    req = WorkflowService.getRequest(requestId);
    review.decision.basisHash = basisHash(req);
    saveReview(req, review);
    record(req, 2, decision + (decision === 'edit' ? ' → ' + effKey : ''), note, user);

    if (decision === 'escalate') { WorkflowService.setStatus(requestId, 'Escalated', 'Escalated by reviewer'); return WorkflowService.getRequest(requestId); }
    if (decision === 'clarify') { WorkflowService.setStatus(requestId, 'Pending Final Reply', 'Clarification requested'); ReplyService.generate(requestId, 'FINAL', null, user); return WorkflowService.getRequest(requestId); }
    if (decision === 'reject') {
      WorkflowService.setStatus(requestId, 'Action Rejected', 'Suggested action rejected');
      WorkflowService.setStatus(requestId, 'Pending Final Reply', 'Reply to explain the decision');
      return WorkflowService.getRequest(requestId);
    }
    if (decision === 'no_action') {
      if (a.classification.automaticReply) WorkflowService.setStatus(requestId, 'No Action Required', 'Reviewer confirmed no action');
      else WorkflowService.setStatus(requestId, 'Pending Final Reply', 'No operational change needed; reply pending');
      return WorkflowService.getRequest(requestId);
    }
    WorkflowService.setStatus(requestId, 'Action Approved', 'Action approved (internal only — nothing executed)');
    WorkflowService.setStatus(requestId, needsExec ? 'Pending Manual Execution' : 'Pending Final Reply', needsExec ? 'Awaiting Paula\'s manual execution' : 'No external change required');
    return WorkflowService.getRequest(requestId);
  }

  // ---------------------------------------------------------------- checkpoint 3
  function approveDraft(requestId, user) {
    var req = WorkflowService.getRequest(requestId);
    if (req.status !== 'Pending Reply Approval') throw new Error('Reply approval is only available when status is "Pending Reply Approval".');
    var d = ReplyService.current(requestId);
    if (!d || d.stage !== 'FINAL') throw new Error('Generate the FINAL draft first — initial drafts cannot be approved for sending.');
    var review = req.reviewJson || {};
    var v = ReplyService.validate(d.text, 'FINAL', review.execution && review.execution.status);
    if (!v.ok) throw new Error('Draft failed validation: ' + v.errors.join(' '));
    if (d.basisHash !== basisHash(req)) throw new Error('Draft is based on an outdated decision — regenerate it.');
    SheetService.update('Drafts', d.draftId, { approved: true, approvedBy: user.email, approvedAt: U.nowIso() });
    review.reply = { approvedDraftId: d.draftId, approvedVersion: d.version, approvedAt: U.nowIso(), approvedBy: user.email };
    addHistory(review, user, 'Final reply approved', 'Draft v' + d.version);
    saveReview(req, review);
    record(WorkflowService.getRequest(requestId), 3, 'Final reply approved (v' + d.version + ')', '', user);
    WorkflowService.setStatus(requestId, 'Reply Approved', 'Reply approved');
    WorkflowService.setStatus(requestId, 'Pending Manual Sending', 'Waiting for Paula to send from Front');
    return WorkflowService.getRequest(requestId);
  }

  function confirmSent(requestId, user) {
    var req = WorkflowService.getRequest(requestId);
    if (req.status !== 'Pending Manual Sending') throw new Error('Nothing is waiting to be sent.');
    if (!validApproval(req, 3)) throw new Error('Reply approval is no longer valid — re-approve the final draft.');
    var review = req.reviewJson || {};
    review.reply = review.reply || {};
    review.reply.sentConfirmedAt = U.nowIso();
    review.reply.sentConfirmedBy = user.email;
    addHistory(review, user, 'Manual sending confirmed', 'Paula confirmed the reply was sent from Front');
    saveReview(req, review);
    AuditService.activity('MANUAL_SEND_CONFIRMED', requestId, 'ReviewService', 'Reviewer confirmed the approved reply was sent manually from Front.');
    var ex = review.execution || {};
    if (review.decision && review.decision.decision === 'clarify') WorkflowService.setStatus(requestId, 'Awaiting Student Clarification', 'Clarification sent');
    else if (ex.status === 'Completed' || ex.status === 'Not required') { WorkflowService.setStatus(requestId, 'Completed', 'Request completed'); AuditService.activity('REQUEST_COMPLETED', requestId, 'WorkflowService', 'Request completed'); }
    else WorkflowService.setStatus(requestId, 'Pending Manual Execution', 'Holding reply sent; execution still open');
    return WorkflowService.getRequest(requestId);
  }

  return {
    basisHash: basisHash, invalidateApprovals: invalidateApprovals, validApproval: validApproval, verifyIdentity: verifyIdentity, correctStudent: correctStudent,
    rejectMatch: rejectMatch, requestClarification: requestClarification, decideAction: decideAction, approveDraft: approveDraft, confirmSent: confirmSent, actionKey: actionKey
  };
})();
