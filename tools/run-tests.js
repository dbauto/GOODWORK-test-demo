// Runs the 10 sample emails through the real pipeline and the Test Center comparison,
// then exercises the human-approval workflow end to end.
const { load, call } = require('./harness');
const ctx = load();
ctx.Setup.init();

const label = process.argv[2] || 'Initial run';
const run = call(ctx, 'runTests', { label });
console.log(`\n=== Test Center: ${label} ===`);
for (const r of run.results) {
  const a = r.actualJson, f = r.fieldResultsJson;
  const bad = Object.keys(f).filter(k => f[k] === 'fail');
  console.log(`#${r.emailNo} ${r.verdict.padEnd(12)} intent=${a.intent} student=${a.studentId} sess=[${a.sessions}] notice=[${a.noticeDisplay}] action=${a.action} human=${a.humanDecision}${bad.length ? '  FAIL: ' + bad.join(',') : ''}`);
  if (a.error) console.log('   ERROR', a.error);
}
const passed = run.results.filter(r => r.verdict === 'Pass').length;
console.log(`${passed}/${run.results.length} passed`);

if (process.argv.includes('--workflow')) {
  console.log('\n=== Workflow ===');
  call(ctx, 'processEmails', { all: true });
  let st = call(ctx, 'getState');
  for (const r of st.requests.sort((a, b) => a.emailId.localeCompare(b.emailId))) {
    console.log(r.emailId, r.status.padEnd(32), r.analysisJson && r.analysisJson.recommendation.primaryKey, '| draft:', r.currentDraft ? r.currentDraft.source + (r.currentDraft.validationJson.ok ? '' : ' INVALID') : '-');
  }
  // Robert: full happy path
  const rob = st.requests.find(r => r.emailId === 'EML-04');
  call(ctx, 'verifyIdentity', { requestId: rob.requestId, confirm: { student: true, session: true, intent: true, interpretation: true } });
  call(ctx, 'decideAction', { requestId: rob.requestId, decision: 'approve' });
  try { call(ctx, 'generateDraft', { requestId: rob.requestId, stage: 'FINAL' }); console.log('BUG: final draft allowed before execution'); } catch (e) { console.log('OK blocked final draft before execution:', e.message.slice(0, 80)); }
  try { call(ctx, 'updateExecution', { requestId: rob.requestId, tasks: {}, outcome: { status: 'Completed', actualAction: 'x' } }); console.log('BUG: completed without checklist'); } catch (e) { console.log('OK checklist enforced'); }
  const tasks = {}; ['email', 'student', 'retool', 'sync', 'zoho', 'verify'].forEach(t => tasks[t] = true);
  call(ctx, 'updateExecution', { requestId: rob.requestId, tasks, outcome: { status: 'Completed', actualAction: 'Cancelled Dec 16 & Dec 23 in Retool; Zoho shows 10 credits', actualCreditAdjustment: 2, verifiedBalance: 10 } });
  const d = call(ctx, 'generateDraft', { requestId: rob.requestId, stage: 'FINAL' });
  console.log('Final draft valid:', d.validationJson.ok, '\n' + d.text);
  call(ctx, 'approveDraft', { requestId: rob.requestId });
  const done = call(ctx, 'confirmSent', { requestId: rob.requestId });
  console.log('Robert final status:', done.status);

  // Failed execution must not yield success email (Gary exception)
  const gary = st.requests.find(r => r.emailId === 'EML-02');
  call(ctx, 'verifyIdentity', { requestId: gary.requestId, confirm: { student: true, session: true, intent: true, interpretation: true } });
  try { call(ctx, 'decideAction', { requestId: gary.requestId, decision: 'approve' }); console.log('BUG: plain approve allowed on exception'); } catch (e) { console.log('OK exception requires explicit decision'); }
  call(ctx, 'decideAction', { requestId: gary.requestId, decision: 'approve_exception', note: 'Long-time student, one-off' });
  call(ctx, 'updateExecution', { requestId: gary.requestId, tasks: {}, outcome: { status: 'Failed', notes: 'Retool error when moving session' } });
  st = call(ctx, 'getState');
  const g2 = st.requests.find(r => r.emailId === 'EML-02');
  console.log('Gary status after failure:', g2.status);
  const gd = call(ctx, 'generateDraft', { requestId: gary.requestId, stage: 'FINAL' });
  console.log('Gary final draft claims success?', ctx.ReplyService.hasClaim(gd.text), '| valid:', gd.validationJson.ok);
  // Edit a draft to falsely claim success → approval must fail
  call(ctx, 'saveDraftEdit', { requestId: gary.requestId, text: gd.text + '\nYour class has been moved to Thursday.' });
  try { call(ctx, 'approveDraft', { requestId: gary.requestId }); console.log('BUG: false claim approved'); } catch (e) { console.log('OK false completion claim blocked:', e.message.slice(0, 90)); }

  // Identity correction (Jim) → invalidates and recomputes
  const jim = st.requests.find(r => r.emailId === 'EML-07');
  try { call(ctx, 'decideAction', { requestId: jim.requestId, decision: 'approve' }); console.log('BUG'); } catch (e) { console.log('OK unknown identity blocks approval'); }
  const corrected = call(ctx, 'correctStudent', { requestId: jim.requestId, studentId: 'STU-005', note: 'Test: confirmed by phone (synthetic)' });
  console.log('Jim after correction:', corrected.identityStatus, corrected.studentId, corrected.status, corrected.analysisJson.recommendation.primaryKey);

  // Policy change marks open requests stale
  const pol = Object.assign({}, st.policy, { maxReschedules: 3 });
  const res = call(ctx, 'savePolicy', { policy: pol });
  console.log('Policy', res.version, 'stale requests:', res.requestsMarkedStale);
  const g3 = call(ctx, 'reprocess', { requestId: st.requests.find(r => r.emailId === 'EML-05').requestId });
  console.log('Margaret re-evaluated under', g3.policyVersion, g3.status);

  // Duplicate message id
  st = call(ctx, 'getState');
  console.log('Re-process already processed email:', JSON.stringify(call(ctx, 'processEmails', { emailIds: ['EML-01'] }).skipped));
  console.log('Logs:', st.activity.length, 'errors:', st.errors.length, 'secrets in logs?', /sk-|Bearer [A-Za-z0-9]/.test(JSON.stringify(st.activity)));
}
