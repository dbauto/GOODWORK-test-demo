/* Apps Script service shims for the browser preview and Node tests.
 * SpreadsheetApp is intentionally NOT defined → SheetService uses its in-memory backend.
 * UrlFetchApp is NOT defined → no network calls; connection tests report "Configured but untested". */
(function (g) {
  var store = {};
  try { var s = g.localStorage && g.localStorage.getItem('syl_props'); if (s) store = JSON.parse(s); } catch (e) {}
  function persist() { try { g.localStorage && g.localStorage.setItem('syl_props', JSON.stringify(store)); } catch (e) {} }
  var scriptProps = {
    getProperty: function (k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
    setProperty: function (k, v) { store[k] = String(v); persist(); return this; },
    deleteProperty: function (k) { delete store[k]; persist(); return this; }
  };
  g.PropertiesService = { getScriptProperties: function () { return scriptProps; } };
  g.LockService = { getScriptLock: function () { return { tryLock: function () { return true; }, releaseLock: function () {} }; } };
  g.Session = {
    getActiveUser: function () { return { getEmail: function () { return g.__PREVIEW_USER || 'paula.preview@solylengua.test'; } }; },
    getEffectiveUser: function () { return { getEmail: function () { return g.__PREVIEW_USER || 'paula.preview@solylengua.test'; } }; }
  };
  g.Utilities = { getUuid: function () { return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) { var r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16); }); } };
})(typeof globalThis !== 'undefined' ? globalThis : this);
