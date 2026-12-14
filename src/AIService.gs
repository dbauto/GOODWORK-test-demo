/**
 * AIService.gs — AI provider adapters, structured-output parsing, usage tracking.
 * Implemented: Anthropic (Messages API). Others are displayed as "Not implemented".
 * API keys live only in Script Properties and are never returned to the browser.
 */
var AIService = (function () {
  var KEY_PROP = 'AI_API_KEY';
  var PROVIDERS = {
    anthropic: { label: 'Anthropic', implemented: true, defaultEndpoint: 'https://api.anthropic.com/v1/messages', defaultModel: 'claude-sonnet-4-5' },
    openai: { label: 'OpenAI', implemented: false },
    gemini: { label: 'Google Gemini', implemented: false },
    custom: { label: 'Custom approved AI provider', implemented: false }
  };
  var DEFAULTS = { provider: 'anthropic', model: '', endpoint: '', maxOutputTokens: 1200, timeoutSec: 30, retryLimit: 1, monthlyBudget: 25, inputPrice: 3, outputPrice: 15, enabled: false, status: 'Not configured', lastTestAt: '', lastError: '' };

  function props() { return PropertiesService.getScriptProperties(); }

  function getConfig() {
    var raw = ConfigService.get('aiConfig', '');
    var c = {};
    try { c = raw ? JSON.parse(raw) : {}; } catch (e) { c = {}; }
    Object.keys(DEFAULTS).forEach(function (k) { if (c[k] === undefined) c[k] = DEFAULTS[k]; });
    return c;
  }
  function putConfig(c, user) { ConfigService.set('aiConfig', JSON.stringify(c), user); }

  function maskedKey() {
    var k = props().getProperty(KEY_PROP);
    if (!k) return '';
    return k.slice(0, 6) + '••••••••' + k.slice(-4);
  }

  function getPublicConfig() {
    var c = getConfig();
    c.keyMasked = maskedKey();
    c.hasKey = !!c.keyMasked;
    c.providers = PROVIDERS;
    c.usage = usageStats();
    return c;
  }

  function saveConfig(input, apiKey, user) {
    var c = getConfig();
    var errs = [];
    if (!PROVIDERS[input.provider]) errs.push('Unknown provider.');
    var num = function (k, min, max) { var n = Number(input[k]); if (!isFinite(n) || n < min || n > max) errs.push(k + ' must be between ' + min + ' and ' + max + '.'); return n; };
    var nc = {
      provider: input.provider, model: String(input.model || '').trim(), endpoint: String(input.endpoint || '').trim(),
      maxOutputTokens: num('maxOutputTokens', 64, 8000), timeoutSec: num('timeoutSec', 5, 120), retryLimit: num('retryLimit', 0, 3),
      monthlyBudget: num('monthlyBudget', 0, 100000), inputPrice: num('inputPrice', 0, 1000), outputPrice: num('outputPrice', 0, 1000)
    };
    if (nc.endpoint && !/^https:\/\//i.test(nc.endpoint)) errs.push('Endpoint must use HTTPS.');
    if (!nc.model) errs.push('Model identifier is required.');
    if (errs.length) throw new Error(errs.join(' '));
    var changed = nc.provider !== c.provider || nc.model !== c.model || nc.endpoint !== c.endpoint || !!apiKey;
    Object.keys(nc).forEach(function (k) { c[k] = nc[k]; });
    if (apiKey) props().setProperty(KEY_PROP, String(apiKey).trim());
    if (changed) { c.status = maskedKey() ? 'Configured but untested' : 'Not configured'; c.enabled = false; }
    putConfig(c, user);
    AuditService.activity('AI_CONFIG_SAVED', null, 'AIService', 'AI configuration saved (' + PROVIDERS[c.provider].label + ', ' + c.model + ')' + (apiKey ? '; API key replaced' : ''), 'Warning');
    return getPublicConfig();
  }

  function clearCredentials(user) {
    props().deleteProperty(KEY_PROP);
    var c = getConfig(); c.status = 'Not configured'; c.enabled = false; putConfig(c, user);
    AuditService.activity('AI_CREDENTIALS_CLEARED', null, 'AIService', 'AI API key cleared', 'Warning');
    return getPublicConfig();
  }

  function setEnabled(on, user) {
    var c = getConfig();
    if (on && c.status !== 'Connected') throw new Error('Run a successful connection test before enabling the provider.');
    if (on && !PROVIDERS[c.provider].implemented) throw new Error('Provider adapter not implemented.');
    c.enabled = on; putConfig(c, user);
    AuditService.activity(on ? 'AI_ENABLED' : 'AI_DISABLED', null, 'AIService', 'AI provider ' + (on ? 'enabled' : 'disabled'), 'Warning');
    return getPublicConfig();
  }

  // ---------------------------------------------------------------- transport
  function rawCall(c, system, user, maxTokens) {
    if (!PROVIDERS[c.provider] || !PROVIDERS[c.provider].implemented) throw new Error('Provider "' + c.provider + '" adapter is not implemented.');
    var key = props().getProperty(KEY_PROP);
    if (!key) throw new Error('No API key configured.');
    if (typeof UrlFetchApp === 'undefined') throw new Error('UrlFetchApp is not available in this environment (browser preview).');
    var url = c.endpoint || PROVIDERS.anthropic.defaultEndpoint;
    var resp = UrlFetchApp.fetch(url, {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      payload: JSON.stringify({ model: c.model, max_tokens: maxTokens || c.maxOutputTokens, system: system, messages: [{ role: 'user', content: user }] })
    });
    var code = resp.getResponseCode();
    var body = resp.getContentText();
    if (code === 401) throw new Error('Authentication failed (401).');
    if (code === 403) throw new Error('Permission denied (403).');
    if (code === 429) throw new Error('Rate limited (429).');
    if (code >= 400) throw new Error('Provider error ' + code + ': ' + AuditService.sanitize(body).slice(0, 300));
    var j = JSON.parse(body);
    var text = (j.content || []).filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join('');
    var usage = j.usage ? { input: j.usage.input_tokens, output: j.usage.output_tokens, actual: true } : { input: Math.ceil((system.length + user.length) / 4), output: Math.ceil(text.length / 4), actual: false };
    return { text: text, usage: usage, model: j.model || c.model };
  }

  function recordUsage(c, operation, requestId, usage, ok, err) {
    var cost = ((usage.input || 0) * c.inputPrice + (usage.output || 0) * c.outputPrice) / 1e6;
    SheetService.insert('AIUsage', {
      usageId: U.uuid('AIU'), timestamp: U.nowIso(), requestId: requestId || '', provider: c.provider, model: c.model, operation: operation,
      inputTokens: usage.input || 0, outputTokens: usage.output || 0, actual: !!usage.actual, estimatedCost: Math.round(cost * 1e6) / 1e6, success: ok, error: err ? AuditService.sanitize(err) : ''
    });
  }

  function extractJson(text) {
    var t = String(text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
    var s = t.indexOf('{'), e = t.lastIndexOf('}');
    if (s < 0 || e < s) throw new Error('No JSON object in AI output.');
    return JSON.parse(t.slice(s, e + 1));
  }

  /** Call the provider and parse a JSON object; enforces budget, retries, logging. */
  function callJSON(prompt, operation, requestId) {
    var c = getConfig();
    if (!c.enabled) throw new Error('AI provider is disabled.');
    var stats = usageStats();
    if (c.monthlyBudget > 0 && stats.monthCost >= c.monthlyBudget) throw new Error('Monthly AI budget reached.');
    var lastErr = null;
    for (var attempt = 0; attempt <= c.retryLimit; attempt++) {
      try {
        var r = rawCall(c, prompt.system, prompt.user);
        var json;
        try { json = extractJson(r.text); } catch (pe) { recordUsage(c, operation, requestId, r.usage, false, 'Invalid JSON'); throw pe; }
        recordUsage(c, operation, requestId, r.usage, true);
        AuditService.activity('AI_CALL', requestId, 'AIService', operation + ' ok (' + r.usage.input + ' in / ' + r.usage.output + ' out tokens, ' + (r.usage.actual ? 'actual' : 'estimated') + ')');
        return { json: json, provider: PROVIDERS[c.provider].label, model: r.model, usage: r.usage };
      } catch (e) {
        lastErr = e;
        if (/401|403|budget|not implemented|not available/i.test(String(e.message))) break;
      }
    }
    if (/timed? ?out/i.test(String(lastErr && lastErr.message))) AuditService.error('API_TIMEOUT', requestId, 'AIService', String(lastErr.message));
    throw lastErr || new Error('AI call failed');
  }

  function testConnection(user) {
    var c = getConfig();
    var result;
    try {
      if (!PROVIDERS[c.provider].implemented) throw new Error('Adapter not implemented for ' + PROVIDERS[c.provider].label + '.');
      var r = rawCall(c, 'Reply with the JSON object {"ok":true} only.', 'ping', 20);
      recordUsage(c, 'connection_test', '', r.usage, true);
      c.status = 'Connected'; c.lastError = ''; result = { ok: true, message: 'Connected — model responded (' + r.model + ').' };
    } catch (e) {
      var m = String(e.message || e);
      c.status = /401|Authentication/i.test(m) ? 'Authentication failed' : /403|Permission/i.test(m) ? 'Permission denied' : /timeout|timed out/i.test(m) ? 'Connection timeout' : /not available/i.test(m) ? 'Configured but untested' : 'Invalid configuration';
      c.lastError = AuditService.sanitize(m); c.enabled = false;
      AuditService.error('INTEGRATION_CONNECTION_FAILED', null, 'AIService', 'AI connection test failed: ' + m);
      result = { ok: false, message: c.status + ': ' + c.lastError };
    }
    c.lastTestAt = U.nowIso();
    putConfig(c, user);
    result.config = getPublicConfig();
    return result;
  }

  function usageStats() {
    var rows = [];
    try { rows = SheetService.getAll('AIUsage'); } catch (e) {}
    var month = new Date().toISOString().slice(0, 7);
    var s = { calls: rows.length, failures: 0, inputTokens: 0, outputTokens: 0, actualCalls: 0, estimatedCalls: 0, monthCost: 0, totalCost: 0 };
    rows.forEach(function (r) {
      if (!r.success) s.failures++;
      s.inputTokens += r.inputTokens || 0; s.outputTokens += r.outputTokens || 0;
      if (r.actual) s.actualCalls++; else s.estimatedCalls++;
      s.totalCost += r.estimatedCost || 0;
      if (String(r.timestamp).slice(0, 7) === month) s.monthCost += r.estimatedCost || 0;
    });
    return s;
  }

  return { PROVIDERS: PROVIDERS, getPublicConfig: getPublicConfig, saveConfig: saveConfig, clearCredentials: clearCredentials, setEnabled: setEnabled, callJSON: callJSON, testConnection: testConnection, usageStats: usageStats };
})();
