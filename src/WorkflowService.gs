/**
 * WorkflowService.gs — orchestration, controlled state model, related-message context.
 */
var WorkflowService = (function () {

  var T = {
    'New': ['Processing'],
    'Processing': ['Identity Verification Required', 'Data Validation Required', 'Processing Failed', 'Pending Action Approval', 'Policy Exception Required'],
    'Identity Verification Required': ['Processing', 'Pending Final Reply', 'Escalated'],
    'Data Validation Required': ['Processing', 'Action Approved', 'Action Rejected', 'Pending Final Reply', 'Escalated', 'No Action Required'],
    'Processing Failed': ['Processing', 'Escalated'],
    'Pending Action Approval': ['Processing', 'Action Approved', 'Action Rejected', 'Pending Final Reply', 'Escalated', 'No Action Required'],
    'Policy Exception Required': ['Processing', 'Action Approved', 'Action Rejected', 'Pending Final Reply', 'Escalated', 'No Action Required'],
    'Action Approved': ['Pending Manual Execution', 'Pending Final Reply', 'Processing'],
    'Action Rejected': ['Processing', 'Action Approved', 'Pending Final Reply', 'Escalated'],
    'Pending Manual Execution': ['Pending Final Reply', 'Manual Execution Failed', 'Escalated', 'Processing', 'Action Approved', 'Action Rejected'],
    'Manual Execution Failed': ['Pending Manual Execution', 'Pending Final Reply', 'Pending Reply Approval', 'Escalated', 'Processing', 'Action Approved', 'Action Rejected'],
    'Pending Final Reply': ['Pending Reply Approval', 'Processing', 'Action Approved', 'Action Rejected', 'Escalated', 'Pending Final Reply', 'No Action Required'],
    'Pending Reply Approval': ['Reply Approved', 'Processing', 'Action Approved', 'Action Rejected', 'Escalated', 'Pending Final Reply'],
    'Reply Approved': ['Pending Manual Sending', 'Pending Reply Approval'],
    'Pending Manual Sending': ['Completed', 'Awaiting Student Clarification', 'Pending Reply Approval', 'Pending Manual Execution'],
    'Awaiting Student Clarification': ['Processing', 'Escalated', 'Action Approved', 'Action Rejected', 'Pending Final Reply'],
    'Escalated': ['Processing', 'Action Approved', 'Action Rejected', 'Pending Final Reply', 'No Action Required'],
    'No Action Required': ['Processing'],
    'Completed': []
  };
  var STATUSES = Object.keys(T);
  var OPEN_UNAPPROVED = ['Identity Verification Required', 'Data Validation Required', 'Pending Action Approval', 'Policy Exception Required', 'Action Rejected', 'Escalated', 'Awaiting Student Clarification'];

  function getRequest(id) {
    var r = SheetService.find('Requests', id);
    if (!r) throw new Error('Request not found: ' + id);
    return r;
  }

  function setStatus(id, to, reason) {
    var r = getRequest(id);
    if (r.status === to) return r;
    if (STATUSES.indexOf(to) < 0) throw new Error('Unknown status ' + to);
    if ((T[r.status] || []).indexOf(to) < 0) throw new Error('Transition not allowed: ' + r.status + ' → ' + to);
    SheetService.update('Requests', id, { status: to, updatedAt: U.nowIso() });
    AuditService.activity('STATUS_CHANGED', id, 'WorkflowService', r.status + ' → ' + to + (reason ? ' (' + reason + ')' : ''));
    return getRequest(id);
  }

  function label(email) { return 'Email ' + email.emailNo + ' (' + email.emailId + ')'; }

  // ---------------------------------------------------------------- related context (content-based, flagged)
  function relatedContext(email, cls, identity) {
    var related = {};
    var inbox = SheetService.getAll('Inbox');
    var sender = IdentityService.normalizeEmail(email.fromEmail);
    var same = inbox.filter(function (e) { return e.emailId !== email.emailId && IdentityService.normalizeEmail(e.fromEmail) === sender; });
    var myRef = cls.existingSessionRef && cls.existingSessionRef.date;
    if (cls.primaryIntent === 'rescheduling' || cls.primaryIntent === 'cancellation') {
      same.filter(function (e) { return new Date(e.receivedAt) > new Date(email.receivedAt); }).forEach(function (e) {
        var c = ClassificationService.deterministic(e);
        var ref = c.existingSessionRef && c.existingSessionRef.date;
        if (c.withdrawn && (!ref || !myRef || ref === myRef) && !related.laterWithdrawal) {
          related.laterWithdrawal = { emailId: e.emailId, emailLabel: label(e), receivedAt: e.receivedAt, requestId: e.requestId || '' };
        }
      });
    }
    if (cls.withdrawn) {
      same.filter(function (e) { return new Date(e.receivedAt) < new Date(email.receivedAt); })
        .sort(function (a, b) { return new Date(b.receivedAt) - new Date(a.receivedAt); })
        .forEach(function (e) {
          if (related.priorRequest) return;
          var c = ClassificationService.deterministic(e);
          var ref = c.existingSessionRef && c.existingSessionRef.date;
          if ((c.primaryIntent === 'cancellation' || c.primaryIntent === 'rescheduling') && (!myRef || !ref || ref === myRef)) {
            related.priorRequest = { emailId: e.emailId, emailLabel: label(e), requestId: e.requestId || '(not yet processed)', receivedAt: e.receivedAt };
          }
        });
    }
    var others = same.map(function (e) { return { emailId: e.emailId, emailNo: e.emailNo, receivedAt: e.receivedAt, preview: e.previewLabel, later: new Date(e.receivedAt) > new Date(email.receivedAt) }; });
    related.otherMessagesFromSender = others;
    related.note = others.length ? 'Other messages from this sender exist. No thread/conversation metadata is available in the synthetic sample — relationships are inferred from content and flagged.' : '';
    return related;
  }

  // ---------------------------------------------------------------- analysis pipeline (no persistence of request state)
  function analyze(email, opts) {
    opts = opts || {};
    var requestId = opts.requestId || '';
    var steps = [];
    function step(n, msg) { steps.push({ step: n, at: U.nowIso(), msg: msg }); }
    step(1, 'Email retrieved from ' + (email.source || 'synthetic inbox'));
    var cls = ClassificationService.classify(email, requestId);
    step(4, cls.automaticReply ? 'Automatic reply detected' : cls.withdrawn ? 'Withdrawal detected' : 'No auto-reply / withdrawal');
    step(5, 'Classified: ' + cls.primaryIntent + ' via ' + cls.source);
    var students = DataService.students();
    var identity = opts.forcedIdentity || IdentityService.match(email.fromEmail, students);
    if (!opts.quiet) AuditService.activity(IdentityService.isVerified(identity) ? 'IDENTITY_MATCHED' : 'IDENTITY_VERIFICATION_FAILED', requestId, 'IdentityService', identity.status + ' for ' + identity.senderEmail, IdentityService.isVerified(identity) ? 'Info' : 'Warning');
    step(6, 'Identity: ' + identity.status);
    var context = IdentityService.isVerified(identity) ? DataService.getStudentContext(identity.studentId) : null;
    if (context && !opts.quiet) AuditService.activity('RECORDS_RETRIEVED', requestId, 'DataService', 'Records for ' + identity.studentId + ' (' + context.sessions.length + ' bookings, ' + context.availability.length + ' coach slots)');
    step(7, context ? 'Retrieved records for ' + identity.studentId + ' only' : 'No student records retrieved (identity not verified)');
    var related = relatedContext(email, cls, identity);
    step(3, 'Conversation context checked' + (related.laterWithdrawal ? ' — later withdrawal found' : '') + (related.priorRequest ? ' — earlier request linked' : ''));
    var policy = ConfigService.getPolicy();
    var meta = ConfigService.policyMeta();
    var pol = PolicyEngine.evaluate({ email: email, cls: cls, identity: identity, context: context, policy: policy, policyMeta: meta, related: related });
    if (!opts.quiet) AuditService.activity('POLICY_EVALUATED', requestId, 'PolicyEngine', 'Outcome ' + pol.outcome + ' (policy ' + meta.version + ')');
    step(11, 'Policy evaluated: ' + pol.outcome);
    var analysis = { email: { emailId: email.emailId, emailNo: email.emailNo, receivedAt: email.receivedAt, fromEmail: email.fromEmail }, classification: cls, identity: identity, context: context, related: related, policy: pol };
    var rec = RecommendationService.build(analysis);
    rec = RecommendationService.enhanceWithAI(analysis, rec, requestId);
    analysis.recommendation = rec;
    step(14, 'Suggested action: ' + rec.primaryKey + ' (' + rec.source + ')');
    analysis.steps = steps;
    analysis.aiMode = /^AI/.test(cls.source) ? 'AI' : 'Deterministic demo';
    return analysis;
  }

  function statusFor(analysis) {
    var f = analysis.policy.flags || {};
    if (!IdentityService.isVerified(analysis.identity)) return 'Identity Verification Required';
    if (f.dataValidation) return 'Data Validation Required';
    if (f.exceptionRequired) return 'Policy Exception Required';
    return 'Pending Action Approval';
  }

  function persistAnalysis(reqId, analysis) {
    var recs = SheetService.getAll('Recommendations').filter(function (r) { return r.requestId === reqId; });
    recs.forEach(function (r) { if (r.valid) SheetService.update('Recommendations', r.recId, { valid: false, invalidatedReason: 'Superseded by re-evaluation' }); });
    SheetService.insert('Recommendations', { recId: U.uuid('REC'), requestId: reqId, version: recs.length + 1, source: analysis.recommendation.source, createdAt: U.nowIso(), valid: true, invalidatedReason: '', basisHash: '', json: analysis.recommendation });
    var cls = analysis.classification;
    var warnings = analysis.policy.checks.filter(function (c) { return c.status === 'Warning' || c.status === 'Failed'; }).length;
    SheetService.update('Requests', reqId, {
      studentId: analysis.identity.studentId || '', identityStatus: analysis.identity.status, primaryIntent: cls.primaryIntent,
      intentsJson: [cls.primaryIntent].concat(cls.additionalIntents || []), language: cls.language, exception: !!analysis.policy.flags.exceptionRequired,
      warnings: warnings, aiMode: analysis.aiMode, policyVersion: analysis.policy.policyVersion, analysisJson: analysis, stale: false, staleReason: '', error: '', updatedAt: U.nowIso()
    });
  }

  function processEmail(email, opts) {
    opts = opts || {};
    var reqId = email.requestId;
    if (!reqId) {
      reqId = U.uuid('REQ');
      SheetService.insert('Requests', { requestId: reqId, emailId: email.emailId, messageId: email.messageId, status: 'New', assignedReviewer: 'Paula', createdAt: U.nowIso(), updatedAt: U.nowIso(), reviewJson: { history: [] } });
      SheetService.update('Inbox', email.emailId, { requestId: reqId });
      AuditService.activity('EMAIL_RETRIEVED', reqId, 'WorkflowService', label(email) + ' from ' + email.fromEmail + ' queued for processing');
    }
    setStatus(reqId, 'Processing', opts.reason || 'Processing started');
    try {
      var analysis = analyze(email, { requestId: reqId, forcedIdentity: opts.forcedIdentity });
      persistAnalysis(reqId, analysis);
      AuditService.activity('AI_RECOMMENDATION_GENERATED', reqId, 'RecommendationService', analysis.recommendation.primaryKey + ' via ' + analysis.recommendation.source);
      setStatus(reqId, statusFor(analysis), 'Review package ready');
      if (!analysis.classification.automaticReply) {
        var req = getRequest(reqId);
        var built = ReplyService.buildText(analysis, req, 'INITIAL', analysis.classification.language);
        ReplyService.store(req, 'INITIAL', analysis.classification.language, built.text, built.source, null);
      }
    } catch (e) {
      AuditService.error('PROCESSING_FAILED', reqId, 'WorkflowService', String(e.message || e), e.stack);
      SheetService.update('Requests', reqId, { error: AuditService.sanitize(String(e.message || e)), updatedAt: U.nowIso() });
      setStatus(reqId, 'Processing Failed', 'Error');
    }
    return getRequest(reqId);
  }

  function withLock(fn) {
    var lock = null;
    if (typeof LockService !== 'undefined') { lock = LockService.getScriptLock(); if (!lock.tryLock(20000)) throw new Error('Another processing run is in progress. Try again shortly.'); }
    try { return fn(); } finally { if (lock) lock.releaseLock(); }
  }

  function processMany(emailIds, opts) {
    return withLock(function () {
      var inbox = SheetService.getAll('Inbox');
      var targets = opts.all ? inbox.filter(function (e) { return !e.requestId; }) : inbox.filter(function (e) { return emailIds.indexOf(e.emailId) >= 0; });
      var seenMsg = {};
      inbox.forEach(function (e) { if (e.requestId) seenMsg[e.messageId] = e.emailId; });
      var processed = [], skipped = [];
      targets.sort(function (a, b) { return new Date(a.receivedAt) - new Date(b.receivedAt); }).forEach(function (e) {
        if (e.requestId) { skipped.push({ emailId: e.emailId, reason: 'Already processed (use Re-evaluate)' }); return; }
        if (seenMsg[e.messageId] && seenMsg[e.messageId] !== e.emailId) {
          skipped.push({ emailId: e.emailId, reason: 'Duplicate message ID ' + e.messageId });
          AuditService.activity('DUPLICATE_SKIPPED', '', 'WorkflowService', 'Duplicate message ID ' + e.messageId + ' (' + e.emailId + ') not processed', 'Warning');
          return;
        }
        seenMsg[e.messageId] = e.emailId;
        processed.push(processEmail(e).requestId);
      });
      return { processed: processed, skipped: skipped };
    });
  }

  function reprocess(requestId, reason, forcedIdentity) {
    return withLock(function () {
      var req = getRequest(requestId);
      if (req.status === 'Completed') throw new Error('Completed requests cannot be re-evaluated.');
      if (T[req.status].indexOf('Processing') < 0) throw new Error('Cannot re-evaluate from status "' + req.status + '".');
      var email = SheetService.find('Inbox', req.emailId);
      ReviewService.invalidateApprovals(requestId, null, reason);
      ReplyService.invalidateAll(requestId, reason);
      var keepForced = forcedIdentity || (req.analysisJson && req.analysisJson.identity && /Manually verified|Incorrect match rejected/.test(req.analysisJson.identity.status) ? req.analysisJson.identity : null);
      var review = req.reviewJson || {};
      var history = review.history || [];
      history.push({ at: U.nowIso(), by: (__CTX.user && __CTX.user.email) || 'system', event: 'Re-evaluated', detail: reason });
      SheetService.update('Requests', requestId, { reviewJson: { history: history }, stale: false, staleReason: '' });
      return processEmail(email, { forcedIdentity: keepForced, reason: reason });
    });
  }

  function markStaleForPolicy(version) {
    var n = 0;
    SheetService.getAll('Requests').forEach(function (r) {
      if (OPEN_UNAPPROVED.indexOf(r.status) >= 0 && r.policyVersion !== version) {
        SheetService.update('Requests', r.requestId, { stale: true, staleReason: 'Policy changed to ' + version });
        ReplyService.invalidateAll(r.requestId, 'Policy changed');
        n++;
      }
    });
    return n;
  }

  function markStaleForStudent(studentId, reason) {
    var n = 0;
    SheetService.getAll('Requests').forEach(function (r) {
      if (r.studentId === studentId && r.status !== 'Completed' && r.status !== 'No Action Required') {
        SheetService.update('Requests', r.requestId, { stale: true, staleReason: reason });
        ReviewService.invalidateApprovals(r.requestId, null, reason);
        n++;
      }
    });
    return n;
  }

  // ---------------------------------------------------------------- state for UI
  function getState() {
    var drafts = SheetService.getAll('Drafts');
    var approvals = SheetService.getAll('Approvals');
    var requests = SheetService.getAll('Requests').map(function (r) {
      var ds = drafts.filter(function (d) { return d.requestId === r.requestId; }).sort(function (a, b) { return a.version - b.version; });
      r.drafts = ds;
      r.currentDraft = ds.filter(function (d) { return d.valid; }).pop() || null;
      r.approvals = approvals.filter(function (a) { return a.requestId === r.requestId; });
      r.basisHash = ReviewService.basisHash(r);
      r.actionApprovalValid = !!ReviewService.validApproval(r, 2);
      r.replyApprovalValid = !!ReviewService.validApproval(r, 3);
      return r;
    });
    var acts = SheetService.getAll('ActivityLogs');
    var errs = SheetService.getAll('ErrorLogs');
    return {
      user: __CTX.user, mode: ConfigService.getMode(), connectedGate: ConfigService.connectedModeGate(),
      companyAccountConfirmed: ConfigService.get('companyAccountConfirmed', 'false') === 'true',
      referenceDate: ConfigService.get('referenceDate', '2026-12-10T09:00:00-05:00'),
      policy: ConfigService.getPolicy(), policyMeta: ConfigService.policyMeta(), policyFields: ConfigService.POLICY_FIELDS,
      policyHistory: SheetService.getAll('PolicyHistory'),
      inbox: SheetService.getAll('Inbox'), requests: requests,
      students: SheetService.getAll('Students'), sessions: SheetService.getAll('Sessions'), availability: SheetService.getAll('CoachAvailability'),
      integrations: IntegrationService.list(), ai: AIService.getPublicConfig(),
      activity: acts.slice(-500), errors: errs.slice(-200),
      expected: SheetService.getAll('TestExpectedResults'), testResults: SheetService.getAll('TestResults'),
      executionHistory: SheetService.getAll('ExecutionHistory'),
      statuses: STATUSES, actions: RecommendationService.ACTIONS, intentLabels: ClassificationService.INTENT_LABELS,
      serverTime: U.nowIso(), environment: SheetService.isGas() ? 'Google Apps Script' : 'Browser preview (in-memory)'
    };
  }

  function exportRequestsCsv() {
    var reqs = SheetService.getAll('Requests');
    var rows = reqs.map(function (r) {
      var a = r.analysisJson || {}, rv = r.reviewJson || {};
      var st = a.context && a.context.student;
      return {
        requestId: r.requestId, emailId: r.emailId, student: st ? st.name + ' (' + st.studentId + ')' : (a.identity ? a.identity.status : ''),
        classification: r.primaryIntent, suggestedAction: a.recommendation ? a.recommendation.primaryKey : '',
        approvedAction: rv.decision ? (rv.decision.editedAction ? rv.decision.editedAction.key : rv.decision.decision) : '',
        executionResult: rv.execution ? rv.execution.status : '', emailApproval: rv.reply && rv.reply.approvedAt ? 'Approved v' + rv.reply.approvedVersion : '',
        sentConfirmed: rv.reply && rv.reply.sentConfirmedAt ? rv.reply.sentConfirmedAt : '', status: r.status, reviewer: rv.decision ? rv.decision.by : '',
        processedAt: r.updatedAt, policyVersion: r.policyVersion, aiMode: r.aiMode
      };
    });
    return U.csv(rows, ['requestId', 'emailId', 'student', 'classification', 'suggestedAction', 'approvedAction', 'executionResult', 'emailApproval', 'sentConfirmed', 'status', 'reviewer', 'processedAt', 'policyVersion', 'aiMode']);
  }

  return { STATUSES: STATUSES, TRANSITIONS: T, getRequest: getRequest, setStatus: setStatus, analyze: analyze, processEmail: processEmail, processMany: processMany, reprocess: reprocess, markStaleForPolicy: markStaleForPolicy, markStaleForStudent: markStaleForStudent, getState: getState, exportRequestsCsv: exportRequestsCsv };
})();
