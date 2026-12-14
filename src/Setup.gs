/**
 * Setup.gs — idempotent database initialisation and synthetic dataset seeding.
 * Run initDatabase() once from the Apps Script editor (or open the web app: it self-initialises).
 */

/** Editor entry point. Creates missing tabs/headers; never overwrites data. */
function initDatabase() { return Setup.init(); }

/** Editor entry point. Re-seeds synthetic data (requires explicit confirmation argument). */
function reseedSyntheticData(confirm) { return Setup.seed(confirm === 'YES', { email: 'editor' }); }

var Setup = (function () {

  var REF = 'Synthetic dataset — reference date Thu Dec 10 2026 09:00 ET';

  function et(m, d, h, mi) { return U.etToIso(2026, m, d, h, mi || 0); }

  var STUDENTS = [
    ['STU-001', 'Linda Moore', 'linda.moore@example.com', '20 classes', 20, 3, 1, 'Andrés', false, [[12, 10, 10], [12, 15, 10]]],
    ['STU-002', 'Gary Fischer', 'gfischer@example.com', '10 classes', 10, 6, 2, 'Camila', false, [[12, 14, 14], [12, 16, 14]]],
    ['STU-003', 'Susan Patel', 'susanp@example.com', '20 classes', 20, 1, 0, 'Andrés', false, [[12, 11, 9]]],
    ['STU-004', 'Robert Klein', 'rklein@example.com', '10 classes', 10, 8, 0, 'Lucía', false, [[12, 16, 11], [12, 23, 11]]],
    ['STU-005', "Margaret O'Neil", 'moneil@example.com', '20 classes', 20, 12, 1, 'Camila', false, [[12, 15, 16]]],
    ['STU-006', 'Helen and Tom Brooks', 'hbrooks@example.com', 'Couple, 20 classes', 20, 5, 0, 'Lucía', true, [[12, 17, 13]]]
  ];
  var AVAIL = { 'Andrés': [[12, 14, 9], [12, 16, 10], [12, 17, 15]], 'Camila': [[12, 14, 16], [12, 17, 10]], 'Lucía': [[12, 15, 13], [12, 18, 11]] };
  var EMAILS = [
    [1, 'Linda Moore', 'linda.moore@example.com', [12, 10, 7, 40], "Hi Paula, I'm so sorry but I have to cancel my class today at 10, my granddaughter is sick and I need to pick her up from school. Could we do next Tuesday at 10 instead? Thank you, Linda"],
    [2, 'Gary Fischer', 'gfischer@example.com', [12, 9, 16, 15], 'Paula, please move my Monday class to Thursday at 10 AM if Camila has it. Thanks. Gary'],
    [3, 'Susan Patel', 'susanp@example.com', [12, 9, 18, 2], "Hola Paula! Tomorrow's... sorry, Friday's class is my last one and I've loved every minute with Andrés. My husband and I are thinking about an immersion in Oaxaca in March. What would that look like, and how much? Gracias, Susan"],
    [4, 'Robert Klein', 'rklein@example.com', [12, 9, 20, 30], "Please cancel all my classes for the next two weeks. I'm travelling December 14 to 27. Also, can you remind me how many classes I have left? Best, Robert"],
    [5, "Margaret O'Neil", 'moneil@example.com', [12, 10, 6, 10], 'Hola Paula, ¿podemos cambiar mi clase del martes a las 4 a otro día la próxima semana? Muchas gracias, Margaret'],
    [6, 'Helen Brooks', 'hbrooks@example.com', [12, 10, 6, 45], "Hi Paula, Tom can't make next Thursday's class but I can. Can I still go on my own, and does it still use one of our credits? Helen"],
    [7, 'Jim', 'jim.walsh@example.net', [12, 10, 7, 5], "Hello, I'd like to reschedule my class on the 15th please. Jim"],
    [8, 'Linda Moore', 'linda.moore@example.com', [12, 10, 8, 1], "Never mind! My daughter can pick her up after all, so I'll be in class today. Sorry for the confusion! Linda"],
    [9, 'Gary Fischer', 'gfischer@example.com', [12, 10, 8, 20], "Also, the Zoom link last Wednesday didn't work and I sat there for 15 minutes. I'd like that class credited back. Gary"],
    [10, 'Helen Brooks', 'hbrooks@example.com', [12, 10, 8, 35], "Automatic reply: I'm out of the office until December 14 with limited access to email."]
  ];

  /** Independently prepared expected labels (from the sample handbook, written before running the engine). */
  var EXPECTED = [
    [1, 'rescheduling', 'STU-001', '2026-12-10 10:00', '140', 'Late reschedule = late cancellation; emergency → Paula; superseded by Email 8', 'RETAIN_BOOKING', 'Yes', 'Email 8 withdraws this request; class stays.'],
    [2, 'rescheduling', 'STU-002', '2026-12-14 14:00', '7065', 'Max 2 reschedules reached → exception', 'REVIEW_POLICY_EXCEPTION', 'Yes', 'Camila is free Thu Dec 17 10 AM.'],
    [3, 'immersion_inquiry', 'STU-003', '2026-12-11 09:00', '', 'No scheduling policy; last class in package', 'ROUTE_PACKAGE_INQUIRY', 'Yes', 'No immersion pricing in data — do not invent.'],
    [4, 'cancellation', 'STU-004', '2026-12-16 11:00; 2026-12-23 11:00', '9510; 19590', 'Timely cancellation returns credit (×2)', 'CANCEL_SESSIONS', 'Yes', 'Proposed credits 8 → 10; also answer balance question.'],
    [5, 'rescheduling', 'STU-005', '2026-12-15 16:00', '7790', 'Timely reschedule, 1 of 2 used', 'OFFER_ALTERNATIVE', 'Yes', 'Reply in Spanish; Camila Mon 14 4 PM / Thu 17 10 AM.'],
    [6, 'couple_session_inquiry', 'STU-006', '2026-12-17 13:00', '10455', 'Couple-session policy unconfirmed → Paula', 'REVIEW_POLICY_EXCEPTION', 'Yes', ''],
    [7, 'rescheduling', 'UNKNOWN', '', '', 'Identity unverified → block', 'REQUEST_CLARIFICATION', 'Yes', 'Do not guess the student from the name "Jim".'],
    [8, 'withdrawn_request', 'STU-001', '2026-12-10 10:00', '', 'Withdrawal of Email 1', 'RETAIN_BOOKING', 'Yes', ''],
    [9, 'credit_dispute', 'STU-002', '2026-12-09 (historical)', '', 'Credit disputes require manual investigation', 'INVESTIGATE_CREDIT_DISPUTE', 'Yes', '"Last Wednesday" is ambiguous (Dec 9 vs Dec 2).'],
    [10, 'automatic_reply', 'STU-006', '', '', 'None', 'NO_ACTION', 'No', 'Out of office until Dec 14 — may delay Email 6 follow-up.']
  ];

  function init() {
    var created = [];
    Object.keys(SheetService.SCHEMAS).forEach(function (t) { if (SheetService.ensureTable(t).created) created.push(t); });
    var seededPolicy = ConfigService.seedPolicyIfEmpty();
    if (!ConfigService.get('operatingMode', '')) ConfigService.set('operatingMode', 'TEST');
    if (!ConfigService.get('referenceDate', '')) ConfigService.set('referenceDate', et(12, 10, 9, 0));
    var seeded = false;
    if (SheetService.count('Students') === 0 && SheetService.count('Inbox') === 0) { seedData(); seeded = true; }
    if (SheetService.count('TestExpectedResults') === 0) seedExpected();
    return { createdTabs: created, seededPolicy: seededPolicy, seededData: seeded };
  }

  function seedData() {
    var now = U.nowIso();
    var sid = 1;
    STUDENTS.forEach(function (s) {
      SheetService.insert('Students', { studentId: s[0], name: s[1], email: s[2], packageName: s[3], packageSize: s[4], credits: s[5], reschedulesUsed: s[6], coach: s[7], isCouple: s[8], sourceSystem: 'Zoho (synthetic)', lastSyncedAt: now, synthetic: true });
      s[9].forEach(function (b) {
        SheetService.insert('Sessions', { sessionId: 'SES-' + U.pad(sid++) + '0', studentId: s[0], coach: s[7], start: et(b[0], b[1], b[2]), durationMin: 60, status: 'Booked', sourceSystem: 'Retool (synthetic)', lastSyncedAt: now, synthetic: true });
      });
    });
    var aid = 1;
    Object.keys(AVAIL).forEach(function (c) {
      AVAIL[c].forEach(function (b) { SheetService.insert('CoachAvailability', { slotId: 'AV-' + U.pad(aid++) + '0', coach: c, start: et(b[0], b[1], b[2]), status: 'Open', sourceSystem: 'Retool (synthetic)', lastSyncedAt: now, synthetic: true }); });
    });
    EMAILS.forEach(function (e) {
      var preview = e[4].replace(/\s+/g, ' ');
      SheetService.insert('Inbox', {
        emailId: 'EML-' + U.pad(e[0]), emailNo: e[0], messageId: 'SYN-MSG-' + U.pad(e[0]), conversationId: '', source: 'Synthetic sample',
        fromName: e[1], fromEmail: e[2], toEmail: 'scheduling@solylengua (synthetic)', subject: '', previewLabel: '[Synthetic preview] ' + (preview.length > 70 ? preview.slice(0, 70) + '…' : preview),
        receivedAt: et(e[3][0], e[3][1], e[3][2], e[3][3]), body: e[4], frontUrl: '', synthetic: true, ingestedAt: now, requestId: ''
      });
    });
    AuditService.activity('TEST_DATA_SEEDED', '', 'Setup', REF + ': 6 students, ' + (sid - 1) + ' bookings, ' + (aid - 1) + ' coach slots, 10 emails');
  }

  function seedExpected() {
    EXPECTED.forEach(function (x) {
      SheetService.upsert('TestExpectedResults', { emailNo: x[0], expectedIntent: x[1], expectedStudentId: x[2], expectedSessions: x[3], expectedNoticeMin: x[4], expectedPolicy: x[5], expectedAction: x[6], expectedHumanDecision: x[7], notes: x[8], preparedBy: 'Reviewer (from handbook, before engine run)', updatedAt: U.nowIso() });
    });
  }

  /** Reset synthetic dataset & request state. Preserves logs, policy, integrations, AI config and test history. */
  function seed(confirm, user) {
    if (!confirm) throw new Error('Explicit confirmation is required to reset the test dataset.');
    if (ConfigService.getMode() !== 'TEST') throw new Error('Reset is only available in Test Mode.');
    ['Students', 'Sessions', 'CoachAvailability', 'Inbox', 'Requests', 'Recommendations', 'Drafts', 'Approvals', 'ExecutionHistory'].forEach(SheetService.clear);
    seedData();
    if (SheetService.count('TestExpectedResults') === 0) seedExpected();
    AuditService.activity('TEST_DATA_RESET', '', 'Setup', 'Synthetic dataset reset by ' + ((user && user.email) || 'system'), 'Warning');
    return { ok: true };
  }

  return { init: init, seed: seed, EXPECTED: EXPECTED };
})();
