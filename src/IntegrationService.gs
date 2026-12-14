/**
 * IntegrationService.gs — integration configuration, masked secrets, read-only connection tests.
 * Secrets: Script Properties only (never Sheets, logs, exports or the browser).
 * Transport: GET requests to HTTPS hosts only. No write endpoints exist in this codebase.
 */
var IntegrationService = (function () {

  var DEFS = {
    'Front': {
      purpose: 'Read scheduling emails and conversation history from the shared inbox.', access: 'Read-only (no send permission)',
      fields: [['connectionName', 'Connection name'], ['baseUrl', 'API base URL'], ['inboxId', 'Inbox ID'], ['syncIntervalMin', 'Synchronization interval (minutes)'], ['historySetting', 'Conversation history retrieval']],
      secrets: [['apiToken', 'API token']], defaults: { baseUrl: 'https://api2.frontapp.com', syncIntervalMin: '15', historySetting: 'latest_10_messages' }
    },
    'Retool': {
      purpose: 'Read session bookings and coach availability via an approved endpoint/workflow.', access: 'Read-only — endpoints pending Mateo',
      fields: [['connectionName', 'Connection name'], ['baseUrl', 'Approved API / workflow endpoint'], ['authMethod', 'Authentication method'], ['sessionEndpoint', 'Session endpoint (path)'], ['availabilityEndpoint', 'Coach availability endpoint (path)'], ['studentIdField', 'Student identifier field mapping']],
      secrets: [['apiToken', 'API token or key']], defaults: { authMethod: 'bearer' }
    },
    'Zoho': {
      purpose: 'Read student packages and credits.', access: 'Read-only — scopes pending Mateo',
      fields: [['serviceType', 'Zoho service type'], ['domain', 'API region/domain (e.g. zoho.com)'], ['orgId', 'Organization ID'], ['clientId', 'OAuth client ID'], ['studentModule', 'Student module'], ['creditField', 'Credit field mapping'], ['packageField', 'Package field mapping']],
      secrets: [['clientSecret', 'OAuth client secret'], ['refreshToken', 'Refresh token']], defaults: { serviceType: 'CRM', domain: 'zoho.com' }
    },
    'Google Sheets': {
      purpose: 'Read Paula\'s Zoho-connected quick-access sheet (refresh frequency unconfirmed).', access: 'Read-only via Google Workspace authorization',
      fields: [['spreadsheetId', 'Spreadsheet ID'], ['worksheet', 'Worksheet name'], ['studentIdField', 'Student ID field'], ['emailField', 'Email field'], ['creditField', 'Credit field'], ['scheduleFields', 'Schedule field mapping'], ['lastUpdatedField', 'Last updated field']],
      secrets: [], defaults: {}
    },
    'Custom API': {
      purpose: 'Administrator-approved read endpoint.', access: 'Read-only, approved HTTPS hosts only',
      fields: [['connectionName', 'Connection name'], ['baseUrl', 'Approved API base URL'], ['approvedHosts', 'Approved hosts (comma-separated)'], ['readEndpoint', 'Read endpoint (path)'], ['authType', 'Authentication type (bearer|header)'], ['headers', 'Approved headers (JSON, no secrets)'], ['fieldMapping', 'Response field mapping (JSON)']],
      secrets: [['apiToken', 'API token or key']], defaults: { authType: 'bearer' }
    }
  };

  function propKey(provider, secret) { return 'INTEG_' + provider.replace(/\W/g, '_').toUpperCase() + '_' + secret.toUpperCase(); }
  function props() { return PropertiesService.getScriptProperties(); }
  function mask(v) { return v ? (v.length > 8 ? v.slice(0, 3) + '••••••' + v.slice(-3) : '••••••') : ''; }

  function row(provider) {
    return SheetService.find('Integrations', provider) || { provider: provider, connectionName: provider, configJson: {}, configStatus: 'Not configured', connectionStatus: 'Not configured', lastSuccessAt: '', lastSyncAt: '', lastError: '', accessLevel: DEFS[provider].access, enabled: false };
  }

  function list() {
    return Object.keys(DEFS).map(function (p) {
      var r = row(p);
      var d = DEFS[p];
      var cfg = r.configJson || {};
      Object.keys(d.defaults).forEach(function (k) { if (cfg[k] === undefined) cfg[k] = d.defaults[k]; });
      return {
        provider: p, purpose: d.purpose, access: d.access, fields: d.fields, secretFields: d.secrets, config: cfg,
        secretsMasked: d.secrets.reduce(function (o, s) { o[s[0]] = mask(props().getProperty(propKey(p, s[0]))); return o; }, {}),
        configStatus: r.configStatus, connectionStatus: r.connectionStatus, lastSuccessAt: r.lastSuccessAt, lastSyncAt: r.lastSyncAt,
        lastError: r.lastError, enabled: r.enabled, mode: ConfigService.getMode(),
        dataNote: ConfigService.getMode() === 'TEST' ? 'Test Mode — application uses simulated / test data' : ''
      };
    });
  }

  function save(provider, config, secrets, user) {
    var d = DEFS[provider];
    if (!d) throw new Error('Unknown provider.');
    var clean = {};
    d.fields.forEach(function (f) { if (config[f[0]] !== undefined) clean[f[0]] = String(config[f[0]]).trim(); });
    ['baseUrl'].forEach(function (k) { if (clean[k] && !/^https:\/\//i.test(clean[k])) throw new Error('URLs must use HTTPS.'); });
    if (provider === 'Custom API') {
      var hosts = String(clean.approvedHosts || '').split(',').map(function (h) { return h.trim().toLowerCase(); }).filter(String);
      if (clean.baseUrl && hosts.indexOf(hostOf(clean.baseUrl)) < 0) throw new Error('Base URL host must be in the approved hosts list.');
      ['headers', 'fieldMapping'].forEach(function (k) { if (clean[k]) { try { JSON.parse(clean[k]); } catch (e) { throw new Error(k + ' must be valid JSON.'); } if (/token|secret|key|authorization/i.test(clean[k])) throw new Error('Do not put secrets in ' + k + '.'); } });
    }
    var secretChanged = false;
    d.secrets.forEach(function (s) { if (secrets[s[0]]) { props().setProperty(propKey(provider, s[0]), String(secrets[s[0]]).trim()); secretChanged = true; } });
    var r = row(provider);
    SheetService.upsert('Integrations', {
      provider: provider, connectionName: clean.connectionName || provider, configJson: clean, configStatus: 'Configured',
      connectionStatus: 'Configured but untested', lastSuccessAt: r.lastSuccessAt, lastSyncAt: r.lastSyncAt, lastError: '', accessLevel: d.access, enabled: false, updatedAt: U.nowIso()
    });
    AuditService.activity('INTEGRATION_CONFIGURED', null, 'IntegrationService', provider + ' configuration saved' + (secretChanged ? ' (credential replaced)' : ''), 'Warning');
    return list();
  }

  function hostOf(url) { var m = String(url).match(/^https:\/\/([^\/:?#]+)/i); return m ? m[1].toLowerCase() : ''; }

  function secret(provider, name) { return props().getProperty(propKey(provider, name)) || ''; }

  /** The ONLY HTTP helper for integrations: GET over HTTPS (plus Zoho's OAuth token refresh). */
  function safeGet(url, headers) {
    if (!/^https:\/\//i.test(url)) throw new Error('Only HTTPS endpoints are allowed.');
    if (typeof UrlFetchApp === 'undefined') { var e = new Error('UrlFetchApp not available in browser preview — connection cannot be tested here.'); e.preview = true; throw e; }
    return UrlFetchApp.fetch(url, { method: 'get', headers: headers || {}, muteHttpExceptions: true, followRedirects: false });
  }

  function statusFromCode(code) {
    if (code >= 200 && code < 300) return 'Connected';
    if (code === 401) return 'Authentication failed';
    if (code === 403) return 'Permission denied';
    if (code === 404 || code === 400) return 'Invalid configuration';
    return 'Invalid configuration';
  }

  function test(provider, user) {
    var r = row(provider);
    if (r.configStatus !== 'Configured') throw new Error('Configure the integration first.');
    var cfg = r.configJson || {};
    var status, msg;
    try {
      var code;
      if (provider === 'Front') code = FrontService.testConnection(cfg, secret('Front', 'apiToken'));
      else if (provider === 'Retool') code = RetoolService.testConnection(cfg, secret('Retool', 'apiToken'));
      else if (provider === 'Zoho') code = ZohoService.testConnection(cfg, secret('Zoho', 'clientSecret'), secret('Zoho', 'refreshToken'));
      else if (provider === 'Google Sheets') {
        if (typeof SpreadsheetApp === 'undefined') { var pe = new Error('Sheets access not available in browser preview.'); pe.preview = true; throw pe; }
        var sh = SpreadsheetApp.openById(cfg.spreadsheetId).getSheetByName(cfg.worksheet);
        if (!sh) throw new Error('Worksheet not found.');
        var header = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
        var missing = [cfg.studentIdField, cfg.emailField, cfg.creditField].filter(function (f) { return f && header.indexOf(f) < 0; });
        if (missing.length) throw new Error('Mapped columns not found: ' + missing.join(', '));
        code = 200;
      } else if (provider === 'Custom API') {
        var hosts = String(cfg.approvedHosts || '').split(',').map(function (h) { return h.trim().toLowerCase(); });
        var url = String(cfg.baseUrl || '').replace(/\/$/, '') + (cfg.readEndpoint || '');
        if (hosts.indexOf(hostOf(url)) < 0) throw new Error('Host not approved.');
        var h = cfg.headers ? JSON.parse(cfg.headers) : {};
        var tok = secret('Custom API', 'apiToken');
        if (tok) h[cfg.authType === 'header' ? 'X-API-Key' : 'Authorization'] = cfg.authType === 'header' ? tok : 'Bearer ' + tok;
        code = safeGet(url, h).getResponseCode();
      }
      status = statusFromCode(code);
      msg = status === 'Connected' ? 'Read-only test request succeeded (HTTP ' + code + ').' : 'HTTP ' + code;
    } catch (e) {
      var m = String(e.message || e);
      status = e.preview ? 'Configured but untested' : /timed? ?out|timeout/i.test(m) ? 'Connection timeout' : /not found|invalid|approved|mapped/i.test(m) ? 'Invalid configuration' : 'Invalid configuration';
      msg = m;
    }
    var patch = { connectionStatus: status, lastError: status === 'Connected' ? '' : AuditService.sanitize(msg), updatedAt: U.nowIso() };
    if (status === 'Connected') patch.lastSuccessAt = U.nowIso();
    else patch.enabled = false;
    SheetService.update('Integrations', provider, patch);
    if (status === 'Connected') AuditService.activity('INTEGRATION_TESTED', null, 'IntegrationService', provider + ': ' + msg);
    else AuditService.error(status === 'Connection timeout' ? 'API_TIMEOUT' : 'INTEGRATION_CONNECTION_FAILED', null, 'IntegrationService', provider + ' — ' + status + ': ' + msg);
    return { status: status, message: AuditService.sanitize(msg), integrations: list() };
  }

  function disable(provider, user) {
    var r = row(provider);
    if (!SheetService.find('Integrations', provider)) throw new Error('Not configured.');
    SheetService.update('Integrations', provider, { enabled: false, connectionStatus: 'Disabled', updatedAt: U.nowIso() });
    AuditService.activity('INTEGRATION_DISABLED', null, 'IntegrationService', provider + ' disabled', 'Warning');
    if (ConfigService.getMode() === 'CONNECTED') ConfigService.setMode('TEST', null, user);
    return list();
  }

  function clearSecrets(provider, user) {
    (DEFS[provider].secrets || []).forEach(function (s) { props().deleteProperty(propKey(provider, s[0])); });
    if (SheetService.find('Integrations', provider)) SheetService.update('Integrations', provider, { connectionStatus: 'Configured but untested', enabled: false, updatedAt: U.nowIso() });
    AuditService.activity('INTEGRATION_CREDENTIALS_CLEARED', null, 'IntegrationService', provider + ' credentials cleared', 'Warning');
    return list();
  }

  return { DEFS: DEFS, list: list, save: save, test: test, disable: disable, clearSecrets: clearSecrets, safeGet: safeGet, hostOf: hostOf };
})();
