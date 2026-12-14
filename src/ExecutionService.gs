/**
 * ExecutionService.gs — tracks Paula's MANUAL execution in Retool/Zoho/WhatsApp.
 * The assistant only records what Paula reports; it performs no external change.
 */
var ExecutionService = (function () {
  var STATUSES = ['Not required', 'Pending manual execution', 'In progress', 'Completed', 'Failed', 'Escalated'];

  function t(id, label, required) { return { id: id, label: label, required: !!required, done: false }; }

  function tasksFor(key, a) {
    var list = [t('email', 'Recheck the latest email', true), t('student', 'Recheck student and session', true)];
    if (['APPROVE_RESCHEDULE', 'APPROVE_BOOKING', 'REVIEW_POLICY_EXCEPTION'].indexOf(key) >= 0) list.push(t('coach', 'Recheck coach availability', true));
    if (key !== 'INVESTIGATE_CREDIT_DISPUTE') list.push(t('retool', 'Manually update Retool', true), t('sync', 'Verify Retool–Zoho synchronization', true));
    list.push(t('zoho', 'Manually reconcile credits in Zoho if necessary', key === 'INVESTIGATE_CREDIT_DISPUTE' || key === 'RETURN_CREDITS'));
    list.push(t('verify', 'Verify final records', true));
    list.push(t('coachmsg', 'Notify coach through WhatsApp if needed', false));
    list.push(t('tracker', 'Update personal tracker if needed', false));
    return list;
  }

  function update(requestId, taskMap, outcome, user) {
    var req = WorkflowService.getRequest(requestId);
    if (['Pending Manual Execution', 'Manual Execution Failed'].indexOf(req.status) < 0) throw new Error('Execution can only be recorded while status is Pending Manual Execution or Manual Execution Failed.');
    if (!ReviewService.validApproval(req, 2)) throw new Error('The action approval is no longer valid (material change). Re-approve before recording execution.');
    var review = req.reviewJson || {};
    var ex = review.execution || { tasks: [] };
    ex.tasks.forEach(function (tk) { if (Object.prototype.hasOwnProperty.call(taskMap, tk.id)) tk.done = !!taskMap[tk.id]; });

    if (outcome) {
      if (STATUSES.indexOf(outcome.status) < 0) throw new Error('Invalid execution status.');
      if (outcome.status === 'Completed') {
        var open = ex.tasks.filter(function (tk) { return tk.required && !tk.done; });
        if (open.length) throw new Error('Complete required checklist items first: ' + open.map(function (x) { return x.label; }).join('; '));
        if (!outcome.actualAction || String(outcome.actualAction).trim().length < 3) throw new Error('Describe the actual action completed.');
      }
      if (outcome.actualCreditAdjustment !== '' && outcome.actualCreditAdjustment != null && !isFinite(Number(outcome.actualCreditAdjustment))) throw new Error('Actual credit adjustment must be a number.');
      ex.outcome = {
        actualAction: String(outcome.actualAction || ''), actualSessionStart: outcome.actualSessionLocal ? localToIso(outcome.actualSessionLocal) : '',
        actualCreditAdjustment: outcome.actualCreditAdjustment === '' || outcome.actualCreditAdjustment == null ? null : Number(outcome.actualCreditAdjustment),
        verifiedBalance: outcome.verifiedBalance === '' || outcome.verifiedBalance == null ? null : Number(outcome.verifiedBalance),
        notes: String(outcome.notes || ''), completedAt: outcome.status === 'Completed' ? U.nowIso() : ''
      };
      ex.status = outcome.status;
    }
    ex.updatedAt = U.nowIso();
    review.execution = ex;
    review.history = review.history || [];
    review.history.push({ at: U.nowIso(), by: user.email, event: 'Execution ' + ex.status, detail: (ex.outcome && ex.outcome.actualAction) || '' });
    SheetService.update('Requests', requestId, { reviewJson: review, updatedAt: U.nowIso() });
    SheetService.insert('ExecutionHistory', { execId: U.uuid('EXE'), requestId: requestId, status: ex.status, tasksJson: ex.tasks, outcomeJson: ex.outcome, reviewer: user.email, createdAt: U.nowIso() });

    if (outcome) {
      if (ex.status === 'Completed') {
        AuditService.activity('MANUAL_EXECUTION_CONFIRMED', requestId, 'ExecutionService', 'Paula confirmed: ' + ex.outcome.actualAction);
        WorkflowService.setStatus(requestId, 'Pending Final Reply', 'Manual execution confirmed');
        ReplyService.invalidateAll(requestId, 'Execution outcome recorded');
      } else if (ex.status === 'Failed') {
        AuditService.activity('MANUAL_EXECUTION_FAILED', requestId, 'ExecutionService', 'Manual execution failed: ' + ex.outcome.notes, 'Warning');
        WorkflowService.setStatus(requestId, 'Manual Execution Failed', 'Manual execution failed');
        ReplyService.invalidateAll(requestId, 'Execution failed');
      } else if (ex.status === 'Escalated') {
        WorkflowService.setStatus(requestId, 'Escalated', 'Execution escalated');
      } else if (req.status === 'Manual Execution Failed') {
        WorkflowService.setStatus(requestId, 'Pending Manual Execution', 'Retrying execution');
      }
    }
    return WorkflowService.getRequest(requestId);
  }

  /** "2026-12-17T10:00" (ET wall clock from <input type=datetime-local>) → ISO with offset. */
  function localToIso(s) {
    var m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
    if (!m) throw new Error('Invalid date/time.');
    return U.etToIso(+m[1], +m[2], +m[3], +m[4], +m[5]);
  }

  return { STATUSES: STATUSES, tasksFor: tasksFor, update: update };
})();
