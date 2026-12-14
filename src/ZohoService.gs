/**
 * ZohoService.gs — Zoho adapter (READ-ONLY).
 * OAuth refresh happens server-side; tokens are never stored in Sheets or sent to the browser.
 * Status: OAuth refresh + a read-only test call implemented (not live-tested);
 * student/credit retrieval NOT implemented until module and field mappings are confirmed.
 */
var ZohoService = (function () {

  function accessToken(cfg, clientSecret, refreshToken) {
    if (!cfg.clientId || !clientSecret || !refreshToken) throw new Error('OAuth client ID, secret and refresh token are required.');
    if (typeof UrlFetchApp === 'undefined') { var e = new Error('UrlFetchApp not available in browser preview — connection cannot be tested here.'); e.preview = true; throw e; }
    var domain = String(cfg.domain || 'zoho.com').replace(/^https?:\/\//, '').replace(/^accounts\./, '');
    var resp = UrlFetchApp.fetch('https://accounts.' + domain + '/oauth/v2/token', {
      method: 'post', muteHttpExceptions: true,
      payload: { refresh_token: refreshToken, client_id: cfg.clientId, client_secret: clientSecret, grant_type: 'refresh_token' }
    });
    var j = {};
    try { j = JSON.parse(resp.getContentText()); } catch (x) {}
    if (resp.getResponseCode() !== 200 || !j.access_token) {
      var err = new Error('Zoho OAuth refresh failed (HTTP ' + resp.getResponseCode() + (j.error ? ', ' + j.error : '') + ')');
      throw err;
    }
    return j.access_token;
  }

  function testConnection(cfg, clientSecret, refreshToken) {
    var tok = accessToken(cfg, clientSecret, refreshToken);
    var domain = String(cfg.domain || 'zoho.com').replace(/^https?:\/\//, '');
    var url = cfg.serviceType === 'CRM' ? 'https://www.zohoapis.' + domain.replace(/^zoho\./, '') + '/crm/v2/org' : 'https://www.zohoapis.' + domain.replace(/^zoho\./, '') + '/';
    return IntegrationService.safeGet(url, { Authorization: 'Zoho-oauthtoken ' + tok }).getResponseCode();
  }

  function getStudentCredits() { throw new Error('Not implemented: Zoho student module and credit field mapping pending Mateo\'s confirmation.'); }

  return { testConnection: testConnection, getStudentCredits: getStudentCredits };
})();
