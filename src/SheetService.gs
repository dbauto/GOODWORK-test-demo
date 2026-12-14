/**
 * SheetService.gs — data access layer.
 * Google Sheets is the application database. Columns ending in "Json" hold
 * serialised objects; NUMERIC columns are coerced to numbers on read.
 * Outside Apps Script (browser preview / Node tests) an in-memory backend is used.
 */
var SheetService = (function () {
  var SCHEMAS = {
    AppConfig: ['key', 'value', 'updatedAt', 'updatedBy'],
    Users: ['email', 'name', 'roles', 'active', 'createdAt'],
    Inbox: ['emailId', 'emailNo', 'messageId', 'conversationId', 'source', 'fromName', 'fromEmail', 'toEmail', 'subject', 'previewLabel', 'receivedAt', 'body', 'frontUrl', 'synthetic', 'ingestedAt', 'requestId'],
    Requests: ['requestId', 'emailId', 'messageId', 'status', 'studentId', 'identityStatus', 'primaryIntent', 'intentsJson', 'language', 'exception', 'warnings', 'assignedReviewer', 'aiMode', 'policyVersion', 'analysisJson', 'reviewJson', 'stale', 'staleReason', 'createdAt', 'updatedAt', 'error'],
    Students: ['studentId', 'name', 'email', 'packageName', 'packageSize', 'credits', 'reschedulesUsed', 'coach', 'isCouple', 'sourceSystem', 'lastSyncedAt', 'synthetic'],
    Sessions: ['sessionId', 'studentId', 'coach', 'start', 'durationMin', 'status', 'sourceSystem', 'lastSyncedAt', 'synthetic'],
    CoachAvailability: ['slotId', 'coach', 'start', 'status', 'sourceSystem', 'lastSyncedAt', 'synthetic'],
    Policies: ['key', 'value', 'type', 'label'],
    PolicyHistory: ['historyId', 'version', 'effectiveDate', 'modifiedBy', 'modifiedAt', 'changesJson', 'snapshotJson'],
    Integrations: ['provider', 'connectionName', 'configJson', 'configStatus', 'connectionStatus', 'lastSuccessAt', 'lastSyncAt', 'lastError', 'accessLevel', 'enabled', 'updatedAt'],
    Recommendations: ['recId', 'requestId', 'version', 'source', 'createdAt', 'valid', 'invalidatedReason', 'basisHash', 'json'],
    Drafts: ['draftId', 'requestId', 'version', 'stage', 'language', 'text', 'source', 'createdAt', 'createdBy', 'approved', 'approvedBy', 'approvedAt', 'valid', 'invalidatedReason', 'basisHash', 'validationJson'],
    Approvals: ['approvalId', 'requestId', 'checkpoint', 'decision', 'basisHash', 'reviewer', 'createdAt', 'note', 'valid', 'invalidatedReason'],
    ExecutionHistory: ['execId', 'requestId', 'status', 'tasksJson', 'outcomeJson', 'reviewer', 'createdAt'],
    ActivityLogs: ['logId', 'timestamp', 'eventType', 'requestId', 'severity', 'component', 'message', 'user'],
    ErrorLogs: ['logId', 'timestamp', 'eventType', 'requestId', 'severity', 'component', 'message', 'user', 'detail'],
    TestExpectedResults: ['emailNo', 'expectedIntent', 'expectedStudentId', 'expectedSessions', 'expectedNoticeMin', 'expectedPolicy', 'expectedAction', 'expectedHumanDecision', 'notes', 'preparedBy', 'updatedAt'],
    TestResults: ['resultId', 'runId', 'runLabel', 'runAt', 'emailNo', 'emailId', 'actualJson', 'expectedJson', 'verdict', 'fieldResultsJson', 'observedIssue', 'correctiveAction', 'reviewer'],
    AIUsage: ['usageId', 'timestamp', 'requestId', 'provider', 'model', 'operation', 'inputTokens', 'outputTokens', 'actual', 'estimatedCost', 'success', 'error']
  };
  var KEYS = {
    AppConfig: 'key', Users: 'email', Inbox: 'emailId', Requests: 'requestId', Students: 'studentId', Sessions: 'sessionId',
    CoachAvailability: 'slotId', Policies: 'key', PolicyHistory: 'historyId', Integrations: 'provider', Recommendations: 'recId',
    Drafts: 'draftId', Approvals: 'approvalId', ExecutionHistory: 'execId', ActivityLogs: 'logId', ErrorLogs: 'logId',
    TestExpectedResults: 'emailNo', TestResults: 'resultId', AIUsage: 'usageId'
  };
  var NUMERIC = { emailNo: 1, packageSize: 1, credits: 1, reschedulesUsed: 1, durationMin: 1, version: 1, warnings: 1, inputTokens: 1, outputTokens: 1, estimatedCost: 1 };
  var BOOL = { active: 1, synthetic: 1, exception: 1, stale: 1, valid: 1, approved: 1, enabled: 1, actual: 1, success: 1, isCouple: 1 };

  var cache = {};
  function resetCache() { cache = {}; }
  function isGas() { return typeof SpreadsheetApp !== 'undefined'; }

  // ---------- value encoding
  function encode(col, v) {
    if (v === undefined || v === null) return '';
    if (/Json$/.test(col)) return JSON.stringify(v);
    if (BOOL[col]) return v ? 'TRUE' : 'FALSE';
    return String(v);
  }
  function decode(col, v) {
    if (/Json$/.test(col)) { if (v === '' || v == null) return null; try { return JSON.parse(v); } catch (e) { return null; } }
    if (BOOL[col]) return v === true || String(v).toUpperCase() === 'TRUE';
    if (NUMERIC[col]) return v === '' || v == null ? null : Number(v);
    return v == null ? '' : String(v);
  }

  // ---------- Apps Script backend
  function ss() {
    var props = PropertiesService.getScriptProperties();
    var id = props.getProperty('SPREADSHEET_ID');
    if (id) return SpreadsheetApp.openById(id);
    var active = null;
    try { active = SpreadsheetApp.getActiveSpreadsheet(); } catch (e) {}
    if (active) { props.setProperty('SPREADSHEET_ID', active.getId()); return active; }
    var created = SpreadsheetApp.create('Sol y Lengua — Scheduling Assistant DB');
    props.setProperty('SPREADSHEET_ID', created.getId());
    return created;
  }
  function sheet(table) {
    var sh = ss().getSheetByName(table);
    if (!sh) throw new Error('Missing tab "' + table + '". Run initDatabase() first.');
    return sh;
  }

  // ---------- in-memory backend (preview / tests)
  function mem() {
    var g = (typeof globalThis !== 'undefined') ? globalThis : this;
    if (!g.__MEM_DB) {
      g.__MEM_DB = {};
      try { var saved = g.localStorage && g.localStorage.getItem('syl_db'); if (saved) g.__MEM_DB = JSON.parse(saved); } catch (e) {}
    }
    return g.__MEM_DB;
  }
  function memPersist() {
    var g = (typeof globalThis !== 'undefined') ? globalThis : this;
    try { if (g.localStorage) g.localStorage.setItem('syl_db', JSON.stringify(g.__MEM_DB)); } catch (e) {}
  }

  // ---------- public API
  function ensureTable(table) {
    var cols = SCHEMAS[table];
    if (!isGas()) { var db = mem(); if (!db[table]) db[table] = []; return { created: !db.__init || true }; }
    var book = ss();
    var sh = book.getSheetByName(table);
    if (!sh) {
      sh = book.insertSheet(table);
      sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
      sh.getRange(1, 1, sh.getMaxRows(), cols.length).setNumberFormat('@');
      sh.setFrozenRows(1);
      return { created: true };
    }
    // add any missing header columns without touching data
    var lastCol = Math.max(sh.getLastColumn(), 1);
    var header = sh.getRange(1, 1, 1, lastCol).getValues()[0];
    cols.forEach(function (c) {
      if (header.indexOf(c) < 0) {
        var at = sh.getLastColumn() + 1;
        sh.getRange(1, at).setValue(c).setFontWeight('bold');
        sh.getRange(1, at, sh.getMaxRows(), 1).setNumberFormat('@');
      }
    });
    return { created: false };
  }

  function getAll(table) {
    if (cache[table]) return cache[table].map(U.clone);
    var rows;
    if (!isGas()) {
      rows = (mem()[table] || []).map(U.clone);
    } else {
      var sh = sheet(table);
      var values = sh.getDataRange().getValues();
      var header = values.shift() || [];
      rows = values.filter(function (r) { return r.join('') !== ''; }).map(function (r) {
        var o = {};
        header.forEach(function (c, i) { if (c) o[c] = decode(c, r[i]); });
        return o;
      });
    }
    cache[table] = rows;
    return rows.map(U.clone);
  }

  function find(table, id) {
    var k = KEYS[table];
    return getAll(table).filter(function (r) { return String(r[k]) === String(id); })[0] || null;
  }

  function insert(table, obj) {
    var cols = SCHEMAS[table];
    if (!isGas()) {
      var row = {};
      cols.forEach(function (c) { row[c] = decode(c, encode(c, obj[c])); });
      mem()[table] = mem()[table] || [];
      mem()[table].push(row);
      memPersist();
    } else {
      var sh = sheet(table);
      var header = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
      sh.appendRow(header.map(function (c) { return encode(c, obj[c]); }));
    }
    delete cache[table];
    return obj;
  }

  function update(table, id, patch) {
    var k = KEYS[table];
    if (!isGas()) {
      var list = mem()[table] || [];
      var hit = null;
      list.forEach(function (r) { if (String(r[k]) === String(id)) { Object.keys(patch).forEach(function (c) { r[c] = decode(c, encode(c, patch[c])); }); hit = r; } });
      memPersist();
      delete cache[table];
      if (!hit) throw new Error(table + ' record not found: ' + id);
      return U.clone(hit);
    }
    var sh = sheet(table);
    var values = sh.getDataRange().getValues();
    var header = values[0];
    var ki = header.indexOf(k);
    for (var i = 1; i < values.length; i++) {
      if (String(values[i][ki]) === String(id)) {
        var current = {};
        header.forEach(function (c, j) { current[c] = decode(c, values[i][j]); });
        Object.keys(patch).forEach(function (c) { current[c] = patch[c]; });
        sh.getRange(i + 1, 1, 1, header.length).setValues([header.map(function (c) { return encode(c, current[c]); })]);
        delete cache[table];
        return current;
      }
    }
    throw new Error(table + ' record not found: ' + id);
  }

  function upsert(table, obj) {
    var k = KEYS[table];
    if (find(table, obj[k])) return update(table, obj[k], obj);
    return insert(table, obj);
  }

  function clear(table) {
    if (!isGas()) { mem()[table] = []; memPersist(); delete cache[table]; return; }
    var sh = sheet(table);
    if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).clearContent();
    delete cache[table];
  }

  function count(table) { return getAll(table).length; }

  return {
    SCHEMAS: SCHEMAS, KEYS: KEYS, resetCache: resetCache, ensureTable: ensureTable, getAll: getAll, find: find,
    insert: insert, update: update, upsert: upsert, clear: clear, count: count, isGas: isGas
  };
})();
