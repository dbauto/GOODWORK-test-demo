/**
 * Sol y Lengua — Scheduling Inbox Assistant
 * Code.gs — web app entry point, API router and shared utilities.
 *
 * Boundary reminder: this application never sends email and never writes to
 * Front, Retool or Zoho. Every "approve" button only changes internal state.
 */

function doGet() {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('DB_READY') !== '1') { Setup.init(); props.setProperty('DB_READY', '1'); }
  return HtmlService.createTemplateFromFile('Index')
    .evaluate()
    .setTitle('Sol y Lengua — Scheduling Inbox Assistant')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function include(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

/** Per-execution context (current user etc.). */
var __CTX = { user: null };

/**
 * Single whitelisted entry point used by google.script.run.
 * Payloads and responses are JSON strings to avoid serialisation surprises.
 */
function api(method, payloadJson) {
  var payload = {};
  try { payload = payloadJson ? JSON.parse(payloadJson) : {}; } catch (e) { payload = {}; }
  try {
    if (!Object.prototype.hasOwnProperty.call(Api, method)) throw new Error('Unknown API method: ' + method);
    SheetService.resetCache();
    var user = Auth.currentUser();
    __CTX.user = user;
    Auth.assertCan(user, method);
    var data = Api[method](payload, user);
    return JSON.stringify({ ok: true, data: data === undefined ? null : data });
  } catch (err) {
    var msg = String((err && err.message) || err);
    try { AuditService.error('API_ERROR', payload && payload.requestId, 'Api', method + ': ' + msg, err && err.stack); } catch (e2) {}
    return JSON.stringify({ ok: false, error: AuditService.sanitize(msg) });
  }
}

/** API surface. Each handler returns plain data. */
var Api = {
  // ---- read
  getState: function () { return WorkflowService.getState(); },
  exportRequests: function () { return WorkflowService.exportRequestsCsv(); },
  exportTests: function () { return TestService.exportCsv(); },
  exportLogs: function () { return AuditService.exportCsv(); },

  // ---- processing
  processEmails: function (p) { return WorkflowService.processMany(p.emailIds || [], { all: !!p.all }); },
  reprocess: function (p) { return WorkflowService.reprocess(p.requestId, 'Manual re-evaluation'); },

  // ---- checkpoint 1: identity & request
  verifyIdentity: function (p, u) { return ReviewService.verifyIdentity(p.requestId, p.confirm || {}, u); },
  correctStudent: function (p, u) { return ReviewService.correctStudent(p.requestId, p.studentId, p.note, u); },
  rejectMatch: function (p, u) { return ReviewService.rejectMatch(p.requestId, p.note, u); },
  requestClarification: function (p, u) { return ReviewService.requestClarification(p.requestId, p.note, u); },

  // ---- checkpoint 2: action decision
  decideAction: function (p, u) { return ReviewService.decideAction(p.requestId, p.decision, p.note, p.editedAction, u); },

  // ---- execution tracking
  updateExecution: function (p, u) { return ExecutionService.update(p.requestId, p.tasks || {}, p.outcome || null, u); },

  // ---- drafts / checkpoint 3
  generateDraft: function (p, u) { return ReplyService.generate(p.requestId, p.stage || 'INITIAL', p.language, u); },
  reviseDraft: function (p, u) { return ReplyService.revise(p.requestId, p.instruction, p.language, u); },
  saveDraftEdit: function (p, u) { return ReplyService.saveEdit(p.requestId, p.text, u); },
  approveDraft: function (p, u) { return ReviewService.approveDraft(p.requestId, u); },
  confirmSent: function (p, u) { return ReviewService.confirmSent(p.requestId, u); },

  // ---- configuration (admin)
  savePolicy: function (p, u) { return ConfigService.savePolicy(p.policy || {}, u); },
  resetPolicy: function (p, u) { return ConfigService.resetPolicy(u); },
  setMode: function (p, u) { return ConfigService.setMode(p.mode, p.confirm, u); },
  setCompanyAccount: function (p, u) {
    ConfigService.set('companyAccountConfirmed', p.confirmed ? 'true' : 'false', u);
    AuditService.activity('COMPANY_AI_ACCOUNT', null, 'ConfigService', 'Company-owned AI account ' + (p.confirmed ? 'confirmed' : 'unconfirmed') + ' by administrator', 'Warning');
    return { confirmed: !!p.confirmed };
  },
  saveIntegration: function (p, u) { return IntegrationService.save(p.provider, p.config || {}, p.secrets || {}, u); },
  testIntegration: function (p, u) { return IntegrationService.test(p.provider, u); },
  disableIntegration: function (p, u) { return IntegrationService.disable(p.provider, u); },
  clearIntegrationSecrets: function (p, u) { return IntegrationService.clearSecrets(p.provider, u); },
  saveAIConfig: function (p, u) { return AIService.saveConfig(p.config || {}, p.apiKey, u); },
  testAI: function (p, u) { return AIService.testConnection(u); },
  setAIEnabled: function (p, u) { return AIService.setEnabled(!!p.enabled, u); },
  clearAICredentials: function (p, u) { return AIService.clearCredentials(u); },

  // ---- test center
  saveExpected: function (p, u) { return TestService.saveExpected(p.rows || [], u); },
  runTests: function (p, u) { return TestService.run(p.emailNos || null, p.label || '', u); },
  annotateTest: function (p, u) { return TestService.annotate(p.resultId, p.verdict, p.issue, p.corrective, u); },

  // ---- data admin (test mode only)
  seedData: function (p, u) { return Setup.seed(!!p.confirm, u); },
  saveStudent: function (p, u) { return DataService.saveTestStudent(p.student || {}, u); }
};

/** Shared utilities. */
var U = {
  TZ: 'America/New_York',
  MONTHS: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  MONTHS_ES: ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'],
  DAYS: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  DAYS_ES: ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'],

  uuid: function (prefix) {
    var raw = (typeof Utilities !== 'undefined' && Utilities.getUuid) ? Utilities.getUuid()
      : 'xxxxxxxx-xxxx'.replace(/x/g, function () { return (Math.random() * 16 | 0).toString(16); });
    var parts = raw.split('-');
    return (prefix ? prefix + '-' : '') + (parts[0] + parts[1]).toUpperCase().slice(0, 10);
  },
  nowIso: function () { return new Date().toISOString(); },
  clone: function (o) { return o == null ? o : JSON.parse(JSON.stringify(o)); },
  pad: function (n) { return (n < 10 ? '0' : '') + n; },

  /** Wall-clock parts of an instant in the business timezone. */
  etParts: function (iso, tz) {
    tz = tz || U.TZ;
    var d = new Date(iso);
    var y, m, day, h, mi;
    if (typeof Utilities !== 'undefined' && Utilities.formatDate) {
      var s = Utilities.formatDate(d, tz, 'yyyy-MM-dd-HH-mm').split('-');
      y = +s[0]; m = +s[1]; day = +s[2]; h = +s[3]; mi = +s[4];
    } else {
      var f = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
      var map = {};
      f.formatToParts(d).forEach(function (p) { map[p.type] = p.value; });
      y = +map.year; m = +map.month; day = +map.day; h = +map.hour % 24; mi = +map.minute;
    }
    var dow = new Date(Date.UTC(y, m - 1, day)).getUTCDay();
    return { y: y, m: m, d: day, h: h, mi: mi, dow: dow, key: y + '-' + U.pad(m) + '-' + U.pad(day) };
  },

  /** Convert a wall-clock time in the business timezone to an ISO string with offset. */
  etToIso: function (y, m, d, h, mi, tz) {
    var target = Date.UTC(y, m - 1, d, h, mi || 0);
    var guess = target + 5 * 3600000;
    for (var i = 0; i < 3; i++) {
      var p = U.etParts(new Date(guess).toISOString(), tz);
      var wall = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi);
      if (wall === target) break;
      guess += (target - wall);
    }
    var offMin = Math.round((target - guess) / 60000);
    var sign = offMin <= 0 ? '-' : '+';
    var a = Math.abs(offMin);
    return y + '-' + U.pad(m) + '-' + U.pad(d) + 'T' + U.pad(h) + ':' + U.pad(mi || 0) + ':00' + sign + U.pad(Math.floor(a / 60)) + ':' + U.pad(a % 60);
  },

  keyToParts: function (key) { var s = key.split('-'); return { y: +s[0], m: +s[1], d: +s[2] }; },
  addDays: function (key, n) {
    var p = U.keyToParts(key);
    var dt = new Date(Date.UTC(p.y, p.m - 1, p.d + n));
    return dt.getUTCFullYear() + '-' + U.pad(dt.getUTCMonth() + 1) + '-' + U.pad(dt.getUTCDate());
  },
  dowOfKey: function (key) { var p = U.keyToParts(key); return new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay(); },

  fmtTime: function (h, mi, lang) {
    if (lang === 'es') return h + ':' + U.pad(mi);
    var ap = h >= 12 ? 'PM' : 'AM';
    var hh = h % 12 === 0 ? 12 : h % 12;
    return hh + ':' + U.pad(mi) + ' ' + ap;
  },
  /** "Thursday, December 10 at 10:00 AM" / "jueves 10 de diciembre a las 10:00" */
  fmtLong: function (iso, lang) {
    var p = U.etParts(iso);
    if (lang === 'es') return U.DAYS_ES[p.dow] + ' ' + p.d + ' de ' + U.MONTHS_ES[p.m - 1] + ' a las ' + U.fmtTime(p.h, p.mi, 'es');
    return U.DAYS[p.dow] + ', ' + U.MONTHS[p.m - 1] + ' ' + p.d + ' at ' + U.fmtTime(p.h, p.mi);
  },
  fmtShort: function (iso) {
    var p = U.etParts(iso);
    return U.DAYS[p.dow].slice(0, 3) + ' ' + U.MONTHS[p.m - 1].slice(0, 3) + ' ' + p.d + ', ' + U.fmtTime(p.h, p.mi) + ' ET';
  },
  fmtKey: function (key) {
    var p = U.keyToParts(key);
    var dow = U.dowOfKey(key);
    return U.DAYS[dow].slice(0, 3) + ' ' + U.MONTHS[p.m - 1].slice(0, 3) + ' ' + p.d;
  },
  /** 140 -> "2h 20m"; 7065 -> "117h 45m (4d 21h 45m)" */
  fmtDuration: function (minutes) {
    var neg = minutes < 0;
    var a = Math.abs(Math.round(minutes));
    var h = Math.floor(a / 60), m = a % 60;
    var s = h + 'h ' + m + 'm';
    if (h >= 24) s += ' (' + Math.floor(h / 24) + 'd ' + (h % 24) + 'h ' + m + 'm)';
    return (neg ? '-' : '') + s;
  },
  minutesBetween: function (fromIso, toIso) { return Math.round((new Date(toIso).getTime() - new Date(fromIso).getTime()) / 60000); },

  hash: function (obj) {
    var s = typeof obj === 'string' ? obj : JSON.stringify(obj);
    var h = 5381;
    for (var i = 0; i < s.length; i++) { h = ((h << 5) + h + s.charCodeAt(i)) | 0; }
    return ('00000000' + (h >>> 0).toString(16)).slice(-8);
  },
  csv: function (rows, cols) {
    function esc(v) {
      if (v == null) return '';
      var s = typeof v === 'object' ? JSON.stringify(v) : String(v);
      return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }
    var out = [cols.join(',')];
    rows.forEach(function (r) { out.push(cols.map(function (c) { return esc(r[c]); }).join(',')); });
    return out.join('\n');
  }
};
