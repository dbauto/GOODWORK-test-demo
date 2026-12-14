/**
 * AuditService.gs — activity and error logging with secret sanitisation.
 */
var AuditService = (function () {
  var PATTERNS = [
    [/sk-ant-[A-Za-z0-9_\-]+/g, 'sk-ant-***'],
    [/sk-[A-Za-z0-9_\-]{8,}/g, 'sk-***'],
    [/(bearer\s+)[A-Za-z0-9\._\-~+\/=]+/gi, '$1***'],
    [/((?:api[_-]?key|x-api-key|token|secret|password|client_secret|refresh_token)["'\s]*[:=]\s*["']?)[^\s"',&}]+/gi, '$1***'],
    [/([?&](?:key|token|access_token|refresh_token|client_secret)=)[^&\s]+/gi, '$1***']
  ];

  function sanitize(s) {
    var out = String(s == null ? '' : s);
    PATTERNS.forEach(function (p) { out = out.replace(p[0], p[1]); });
    return out.length > 2000 ? out.slice(0, 2000) + '…' : out;
  }

  function userEmail(u) { return u || (__CTX.user && __CTX.user.email) || 'system'; }

  function activity(eventType, requestId, component, message, severity, user) {
    var row = {
      logId: U.uuid('LOG'), timestamp: U.nowIso(), eventType: eventType, requestId: requestId || '',
      severity: severity || 'Info', component: component || '', message: sanitize(message), user: userEmail(user)
    };
    try { SheetService.insert('ActivityLogs', row); } catch (e) {}
    return row;
  }

  function error(eventType, requestId, component, message, detail) {
    var row = {
      logId: U.uuid('ERR'), timestamp: U.nowIso(), eventType: eventType, requestId: requestId || '',
      severity: 'Error', component: component || '', message: sanitize(message), user: userEmail(), detail: sanitize(detail || '')
    };
    try { SheetService.insert('ErrorLogs', row); } catch (e) {}
    try { activity(eventType, requestId, component, message, 'Error'); } catch (e) {}
    return row;
  }

  function exportCsv() {
    var rows = SheetService.getAll('ActivityLogs');
    return U.csv(rows, SheetService.SCHEMAS.ActivityLogs);
  }

  return { sanitize: sanitize, activity: activity, error: error, exportCsv: exportCsv };
})();
