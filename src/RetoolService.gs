/**
 * RetoolService.gs — Retool adapter (READ-ONLY).
 * Generic Retool API access does not expose underlying business data. A dedicated,
 * approved read endpoint/workflow (and its field mapping) must be confirmed by Mateo.
 * Status: connection test implemented; data retrieval NOT implemented.
 */
var RetoolService = (function () {
  function testConnection(cfg, token) {
    if (!cfg.baseUrl) throw new Error('Approved endpoint not configured.');
    var url = String(cfg.baseUrl).replace(/\/$/, '') + (cfg.sessionEndpoint || '');
    var h = {};
    if (token) h[cfg.authMethod === 'header' ? 'X-Workflow-Api-Key' : 'Authorization'] = cfg.authMethod === 'header' ? token : 'Bearer ' + token;
    return IntegrationService.safeGet(url, h).getResponseCode();
  }
  function getSessions() { throw new Error('Not implemented: Retool session endpoint and schema pending Mateo\'s confirmation.'); }
  function getAvailability() { throw new Error('Not implemented: Retool availability endpoint pending Mateo\'s confirmation.'); }
  return { testConnection: testConnection, getSessions: getSessions, getAvailability: getAvailability };
})();
