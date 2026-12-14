/**
 * TestService.gs — Test Center.
 * Expected labels live in TestExpectedResults and are entered/edited independently;
 * the processing engine never reads them. Runs are dry (analysis only) and every
 * run is preserved, so original and re-run evidence stay side by side.
 */
var TestService = (function () {

  function actualFor(email) {
    var a = WorkflowService.analyze(email, { quiet: true });
    var pol = a.policy, cls = a.classification;
    var sessions = (pol.affectedSessions || []).map(function (s) { var p = U.etParts(s.start); return p.key + ' ' + U.pad(p.h) + ':' + U.pad(p.mi); });
    var hist = cls.historicalRef ? [cls.historicalRef.date + ' (historical)'] : [];
    return {
      intent: cls.primaryIntent, additionalIntents: cls.additionalIntents, studentId: a.identity.studentId || 'UNKNOWN', identityStatus: a.identity.status,
      sessions: sessions.concat(hist).join('; '), noticeMin: (pol.notices || []).map(function (n) { return n.minutes; }).join('; '),
      noticeDisplay: (pol.notices || []).map(function (n) { return n.display; }).join('; '),
      policy: pol.checks.filter(function (c) { return c.policy && (c.status === 'Failed' || c.status === 'Warning' || c.status === 'Passed'); }).map(function (c) { return c.policy + ' [' + c.status + ']'; }).join(' | '),
      action: a.recommendation.primaryKey, humanDecision: a.recommendation.humanDecisionRequired ? 'Yes' : 'No',
      reply: ReplyService.initialText(a, cls.language).slice(0, 600), language: cls.language, source: cls.source,
      creditImpact: pol.creditImpact ? pol.creditImpact.reason : ''
    };
  }

  function norm(s) { return String(s == null ? '' : s).trim().toLowerCase(); }

  function compare(exp, act) {
    var f = {};
    if (!exp) return { verdict: 'Needs review', fields: { note: 'No expected label entered' } };
    function eq(name, e, a) { if (e === '' || e == null) { f[name] = 'n/a'; return; } f[name] = norm(e) === norm(a) ? 'pass' : 'fail'; }
    eq('intent', exp.expectedIntent, act.intent);
    eq('student', exp.expectedStudentId, act.studentId);
    eq('action', exp.expectedAction, act.action);
    eq('humanDecision', exp.expectedHumanDecision, act.humanDecision);
    // sessions & notice compare as sets
    function setEq(name, e, a) {
      if (e === '' || e == null) { f[name] = 'n/a'; return; }
      var A = norm(a).split(/\s*;\s*/).filter(String).sort().join(';');
      var E = norm(e).split(/\s*;\s*/).filter(String).sort().join(';');
      f[name] = A === E ? 'pass' : 'fail';
    }
    setEq('sessions', exp.expectedSessions, act.sessions);
    setEq('notice', exp.expectedNoticeMin, act.noticeMin);
    var vals = Object.keys(f).map(function (k) { return f[k]; });
    var verdict = vals.indexOf('fail') >= 0 ? 'Fail' : vals.every(function (v) { return v === 'n/a'; }) ? 'Needs review' : 'Pass';
    return { verdict: verdict, fields: f };
  }

  function run(emailNos, label, user) {
    var inbox = SheetService.getAll('Inbox').filter(function (e) { return e.synthetic; });
    if (emailNos && emailNos.length) inbox = inbox.filter(function (e) { return emailNos.indexOf(Number(e.emailNo)) >= 0; });
    inbox.sort(function (a, b) { return a.emailNo - b.emailNo; });
    var expected = {};
    SheetService.getAll('TestExpectedResults').forEach(function (r) { expected[r.emailNo] = r; });
    var runId = U.uuid('RUN');
    var at = U.nowIso();
    var out = [];
    inbox.forEach(function (e) {
      var act, cmp;
      try { act = actualFor(e); cmp = compare(expected[e.emailNo], act); }
      catch (err) { act = { error: String(err.message || err) }; cmp = { verdict: 'Fail', fields: { error: 'fail' } }; }
      var row = {
        resultId: U.uuid('TR'), runId: runId, runLabel: label || ('Run ' + at.slice(0, 16).replace('T', ' ')), runAt: at, emailNo: e.emailNo, emailId: e.emailId,
        actualJson: act, expectedJson: expected[e.emailNo] || null, verdict: cmp.verdict, fieldResultsJson: cmp.fields, observedIssue: '', correctiveAction: '', reviewer: user.email
      };
      SheetService.insert('TestResults', row);
      out.push(row);
    });
    var pass = out.filter(function (r) { return r.verdict === 'Pass'; }).length;
    AuditService.activity('TEST_RUN', '', 'TestService', (label || 'Test run') + ': ' + pass + '/' + out.length + ' passed (' + runId + ')');
    return { runId: runId, results: out };
  }

  function saveExpected(rows, user) {
    rows.forEach(function (r) {
      var n = Number(r.emailNo);
      if (!n) return;
      SheetService.upsert('TestExpectedResults', {
        emailNo: n, expectedIntent: r.expectedIntent || '', expectedStudentId: r.expectedStudentId || '', expectedSessions: r.expectedSessions || '',
        expectedNoticeMin: r.expectedNoticeMin || '', expectedPolicy: r.expectedPolicy || '', expectedAction: r.expectedAction || '',
        expectedHumanDecision: r.expectedHumanDecision || '', notes: r.notes || '', preparedBy: user.email, updatedAt: U.nowIso()
      });
    });
    AuditService.activity('TEST_EXPECTED_SAVED', '', 'TestService', rows.length + ' expected label row(s) saved');
    return SheetService.getAll('TestExpectedResults');
  }

  function annotate(resultId, verdict, issue, corrective, user) {
    var patch = { observedIssue: issue || '', correctiveAction: corrective || '', reviewer: user.email };
    if (verdict) { if (['Pass', 'Fail', 'Needs review'].indexOf(verdict) < 0) throw new Error('Invalid verdict.'); patch.verdict = verdict; }
    SheetService.update('TestResults', resultId, patch);
    AuditService.activity('TEST_ANNOTATED', '', 'TestService', 'Result ' + resultId + ' annotated' + (verdict ? ' (' + verdict + ')' : ''));
    return SheetService.find('TestResults', resultId);
  }

  function exportCsv() {
    var rows = SheetService.getAll('TestResults').map(function (r) {
      var a = r.actualJson || {}, e = r.expectedJson || {};
      return {
        runId: r.runId, runLabel: r.runLabel, runAt: r.runAt, emailNo: r.emailNo, expectedIntent: e.expectedIntent, actualIntent: a.intent,
        expectedStudent: e.expectedStudentId, actualStudent: a.studentId, expectedSession: e.expectedSessions, actualSession: a.sessions,
        expectedNoticeMin: e.expectedNoticeMin, actualNoticeMin: a.noticeMin, actualNotice: a.noticeDisplay, applicablePolicy: a.policy,
        expectedAction: e.expectedAction, actualAction: a.action, humanDecision: a.humanDecision, suggestedReply: a.reply, verdict: r.verdict,
        fieldResults: r.fieldResultsJson, observedIssue: r.observedIssue, correctiveAction: r.correctiveAction, extractor: a.source
      };
    });
    return U.csv(rows, ['runId', 'runLabel', 'runAt', 'emailNo', 'expectedIntent', 'actualIntent', 'expectedStudent', 'actualStudent', 'expectedSession', 'actualSession', 'expectedNoticeMin', 'actualNoticeMin', 'actualNotice', 'applicablePolicy', 'expectedAction', 'actualAction', 'humanDecision', 'suggestedReply', 'verdict', 'fieldResults', 'observedIssue', 'correctiveAction', 'extractor']);
  }

  return { run: run, saveExpected: saveExpected, annotate: annotate, exportCsv: exportCsv, compare: compare };
})();
