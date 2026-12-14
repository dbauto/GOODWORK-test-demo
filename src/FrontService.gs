/**
 * FrontService.gs — Front adapter (READ-ONLY).
 * Never requests or uses send permissions. There is intentionally no function that
 * posts messages, replies, drafts or tags to Front.
 * Status: connection test implemented; inbox import implemented but NOT live-tested
 * (no Front credentials were available during development).
 */
var FrontService = (function () {
  function headers(token) { return { Authorization: 'Bearer ' + token, Accept: 'application/json' }; }

  function testConnection(cfg, token) {
    if (!token) throw new Error('API token not configured.');
    var base = String(cfg.baseUrl || 'https://api2.frontapp.com').replace(/\/$/, '');
    var path = cfg.inboxId ? '/inboxes/' + encodeURIComponent(cfg.inboxId) : '/me';
    return IntegrationService.safeGet(base + path, headers(token)).getResponseCode();
  }

  /** Read latest conversations + messages (Connected Mode only). Returns Inbox-shaped rows; caller persists. */
  function fetchRecent(cfg, token, limit) {
    if (ConfigService.getMode() !== 'CONNECTED') throw new Error('Front import is only available in Connected Mode.');
    var base = String(cfg.baseUrl).replace(/\/$/, '');
    var resp = IntegrationService.safeGet(base + '/inboxes/' + encodeURIComponent(cfg.inboxId) + '/conversations?limit=' + (limit || 25), headers(token));
    if (resp.getResponseCode() !== 200) throw new Error('Front returned HTTP ' + resp.getResponseCode());
    var convs = JSON.parse(resp.getContentText())._results || [];
    var rows = [];
    convs.forEach(function (c) {
      var mr = IntegrationService.safeGet(base + '/conversations/' + c.id + '/messages', headers(token));
      if (mr.getResponseCode() !== 200) return;
      (JSON.parse(mr.getContentText())._results || []).filter(function (m) { return m.is_inbound; }).forEach(function (m) {
        rows.push({
          emailId: 'FRT-' + m.id, messageId: m.id, conversationId: c.id, source: 'Front', fromName: (m.author && m.author.name) || '',
          fromEmail: ((m.recipients || []).filter(function (r) { return r.role === 'from'; })[0] || {}).handle || '',
          toEmail: ((m.recipients || []).filter(function (r) { return r.role === 'to'; })[0] || {}).handle || '',
          subject: c.subject || '', previewLabel: '', receivedAt: new Date(m.created_at * 1000).toISOString(), body: m.text || '',
          frontUrl: (c._links && c._links.self) ? '' : '', synthetic: false, ingestedAt: U.nowIso()
        });
      });
    });
    AuditService.activity('EMAIL_RETRIEVED', '', 'FrontService', rows.length + ' inbound message(s) read from Front');
    return rows;
  }

  return { testConnection: testConnection, fetchRecent: fetchRecent };
})();
