/**
 * DataService.gs — retrieval of approved student & scheduling records.
 * Every item carries source system, retrieval timestamp and validity status.
 * In Test Mode all data is synthetic. In Connected Mode, adapters are required
 * (RetoolService / ZohoService) and are not implemented until Mateo confirms endpoints.
 */
var DataService = (function () {

  function meta(sourceSystem, lastSyncedAt) {
    var mode = ConfigService.getMode();
    var validity;
    if (mode === 'TEST') validity = 'Synthetic test data';
    else if (/Google Sheets/i.test(sourceSystem)) validity = 'Freshness unknown — Sheets refresh frequency unconfirmed';
    else validity = lastSyncedAt ? 'Retrieved' : 'Unknown';
    return { source: sourceSystem, retrievedAt: U.nowIso(), lastSyncedAt: lastSyncedAt || '', validity: validity };
  }

  function students() { return SheetService.getAll('Students'); }

  /** Retrieve ONLY records belonging to one verified student id. */
  function getStudentContext(studentId) {
    if (!studentId) return null;
    if (ConfigService.getMode() === 'CONNECTED') {
      throw new Error('Connected Mode data adapters (Retool/Zoho) are not implemented — endpoints pending Mateo\'s confirmation.');
    }
    var s = SheetService.find('Students', studentId);
    if (!s) throw new Error('Student record not found for verified id ' + studentId);
    var sessions = SheetService.getAll('Sessions')
      .filter(function (x) { return x.studentId === studentId && x.status === 'Booked'; })
      .sort(function (a, b) { return new Date(a.start) - new Date(b.start); })
      .map(function (x) { x.meta = meta(x.sourceSystem, x.lastSyncedAt); return x; });
    var availability = SheetService.getAll('CoachAvailability')
      .filter(function (a) { return a.coach === s.coach && a.status === 'Open'; })
      .sort(function (a, b) { return new Date(a.start) - new Date(b.start); })
      .map(function (x) { x.meta = meta(x.sourceSystem, x.lastSyncedAt); return x; });
    return {
      student: s,
      studentMeta: meta(s.sourceSystem, s.lastSyncedAt),
      creditMeta: meta('Zoho (synthetic)', s.lastSyncedAt),
      sessions: sessions,
      availability: availability,
      history: [],
      historyMeta: { source: 'Retool (synthetic)', retrievedAt: U.nowIso(), validity: 'Unavailable — no historical session records in dataset' }
    };
  }

  function saveTestStudent(st, user) {
    if (ConfigService.getMode() !== 'TEST') throw new Error('Student records are read-only in Connected Mode.');
    var existing = SheetService.find('Students', st.studentId);
    if (!existing || !existing.synthetic) throw new Error('Only synthetic test records can be edited.');
    var patch = {};
    ['name', 'email', 'packageName', 'coach'].forEach(function (k) { if (st[k] !== undefined) patch[k] = String(st[k]).trim(); });
    ['credits', 'reschedulesUsed', 'packageSize'].forEach(function (k) {
      if (st[k] !== undefined) {
        var n = Number(st[k]);
        if (!isFinite(n) || n < 0 || Math.floor(n) !== n) throw new Error(k + ' must be a non-negative whole number.');
        patch[k] = n;
      }
    });
    if (patch.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(patch.email)) throw new Error('Invalid email address.');
    patch.lastSyncedAt = U.nowIso();
    SheetService.update('Students', st.studentId, patch);
    AuditService.activity('TEST_RECORD_EDITED', null, 'DataService', 'Synthetic student ' + st.studentId + ' edited: ' + Object.keys(patch).join(', '), 'Warning');
    var stale = WorkflowService.markStaleForStudent(st.studentId, 'Student test record edited');
    return { ok: true, requestsMarkedStale: stale };
  }

  return { getStudentContext: getStudentContext, students: students, saveTestStudent: saveTestStudent, meta: meta };
})();
