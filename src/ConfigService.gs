/**
 * ConfigService.gs — application configuration, operating mode and scheduling policies.
 * Business rules live here (Policies tab), never inside an AI prompt.
 */
var ConfigService = (function () {

  var POLICY_FIELDS = [
    { key: 'cancelNoticeHours', label: 'Minimum cancellation notice (hours)', type: 'number', min: 0, max: 168, def: 24 },
    { key: 'rescheduleNoticeHours', label: 'Minimum rescheduling notice (hours)', type: 'number', min: 0, max: 168, def: 24 },
    { key: 'maxReschedules', label: 'Maximum reschedules per package', type: 'number', min: 0, max: 20, def: 2 },
    { key: 'returnCreditTimelyCancel', label: 'Return credit for timely cancellation', type: 'boolean', def: true },
    { key: 'lateCancelTreatment', label: 'Late cancellation credit treatment', type: 'enum', options: ['consume_booked_credit', 'paula_decides'], def: 'consume_booked_credit' },
    { key: 'lateRescheduleTreatment', label: 'Late rescheduling treatment', type: 'enum', options: ['treat_as_late_cancellation', 'paula_decides'], def: 'treat_as_late_cancellation' },
    { key: 'emergencyHandling', label: 'Emergency exception handling', type: 'enum', options: ['paula_judgment'], def: 'paula_judgment' },
    { key: 'duplicateHandling', label: 'Duplicate booking handling', type: 'enum', options: ['flag_and_block'], def: 'flag_and_block' },
    { key: 'coupleSessionPolicy', label: 'Couple-session policy', type: 'enum', options: ['unconfirmed_paula_decides', 'one_partner_may_attend_uses_credit', 'both_partners_required'], def: 'unconfirmed_paula_decides' },
    { key: 'creditDisputeHandling', label: 'Credit dispute handling', type: 'enum', options: ['manual_investigation'], def: 'manual_investigation' },
    { key: 'businessTimezone', label: 'Business timezone', type: 'enum', options: ['America/New_York'], def: 'America/New_York' }
  ];

  function get(key, def) {
    var r = SheetService.find('AppConfig', key);
    return r ? r.value : def;
  }
  function set(key, value, user) {
    SheetService.upsert('AppConfig', { key: key, value: String(value), updatedAt: U.nowIso(), updatedBy: (user && user.email) || 'system' });
  }

  // ---------- mode
  function getMode() { return get('operatingMode', 'TEST'); }

  function setMode(mode, confirm, user) {
    if (mode === 'TEST') {
      set('operatingMode', 'TEST', user);
      AuditService.activity('MODE_CHANGED', null, 'ConfigService', 'Operating mode set to TEST MODE', 'Warning');
      return { mode: 'TEST' };
    }
    if (mode !== 'CONNECTED') throw new Error('Unknown mode.');
    var gate = connectedModeGate();
    if (!gate.ready) throw new Error('Connected Mode unavailable: ' + gate.missing.join('; '));
    if (confirm !== 'ENABLE CONNECTED MODE') throw new Error('Explicit administrator confirmation text is required.');
    set('operatingMode', 'CONNECTED', user);
    AuditService.activity('MODE_CHANGED', null, 'ConfigService', 'Operating mode set to CONNECTED MODE by administrator', 'Warning');
    return { mode: 'CONNECTED' };
  }

  /** Connected Mode requires verified read-only connections and a tested, company-owned AI account. */
  function connectedModeGate() {
    var missing = [];
    var integ = {};
    SheetService.getAll('Integrations').forEach(function (i) { integ[i.provider] = i; });
    if (!integ.Front || integ.Front.connectionStatus !== 'Connected' || !integ.Front.enabled) missing.push('Front read-only connection not verified');
    var dataOk = ['Retool', 'Zoho', 'Google Sheets'].some(function (p) { return integ[p] && integ[p].enabled && integ[p].connectionStatus === 'Connected'; });
    if (!dataOk) missing.push('No verified student/schedule data source (Retool, Zoho or Google Sheets)');
    var ai = AIService.getPublicConfig();
    if (!ai.enabled || ai.status !== 'Connected') missing.push('AI provider not tested and enabled');
    if (get('companyAccountConfirmed', 'false') !== 'true') missing.push('Company-owned AI account not confirmed by administrator (Settings)');
    missing.push('Retool/Zoho read endpoints and field mappings still require Mateo\'s confirmation (adapters not implemented)');
    return { ready: missing.length === 0, missing: missing };
  }

  // ---------- policy
  function defaults() {
    var o = {};
    POLICY_FIELDS.forEach(function (f) { o[f.key] = f.def; });
    return o;
  }

  function coerce(f, v) {
    if (f.type === 'number') return Number(v);
    if (f.type === 'boolean') return v === true || String(v) === 'true' || String(v) === 'TRUE';
    return String(v);
  }

  function getPolicy() {
    var rows = SheetService.getAll('Policies');
    var p = defaults();
    rows.forEach(function (r) {
      var f = POLICY_FIELDS.filter(function (x) { return x.key === r.key; })[0];
      if (f) p[r.key] = coerce(f, r.value);
    });
    return p;
  }

  function policyMeta() {
    return {
      version: get('policyVersion', 'v1'),
      effectiveDate: get('policyEffectiveDate', '2026-12-01'),
      modifiedBy: get('policyModifiedBy', 'Sample handbook'),
      modifiedAt: get('policyModifiedAt', '')
    };
  }

  function validate(input) {
    var errors = [];
    var clean = {};
    POLICY_FIELDS.forEach(function (f) {
      var v = input[f.key];
      if (v === undefined || v === '') { errors.push(f.label + ' is required.'); return; }
      if (f.type === 'number') {
        var n = Number(v);
        if (!isFinite(n) || Math.floor(n) !== n) errors.push(f.label + ' must be a whole number.');
        else if (n < f.min || n > f.max) errors.push(f.label + ' must be between ' + f.min + ' and ' + f.max + '.');
        clean[f.key] = n;
      } else if (f.type === 'boolean') {
        clean[f.key] = coerce(f, v);
      } else {
        if (f.options.indexOf(String(v)) < 0) errors.push(f.label + ' has an unsupported value.');
        clean[f.key] = String(v);
      }
    });
    return { errors: errors, clean: clean };
  }

  function writePolicy(clean, user, reason) {
    var before = getPolicy();
    var changes = {};
    POLICY_FIELDS.forEach(function (f) {
      if (String(before[f.key]) !== String(clean[f.key])) changes[f.key] = { from: before[f.key], to: clean[f.key] };
    });
    POLICY_FIELDS.forEach(function (f) {
      SheetService.upsert('Policies', { key: f.key, value: String(clean[f.key]), type: f.type, label: f.label });
    });
    var meta = policyMeta();
    var nextVersion = 'v' + (parseInt(String(meta.version).replace(/\D/g, ''), 10) + 1 || 2);
    var now = U.nowIso();
    set('policyVersion', nextVersion, user);
    set('policyEffectiveDate', now.slice(0, 10), user);
    set('policyModifiedBy', (user && user.email) || 'system', user);
    set('policyModifiedAt', now, user);
    SheetService.insert('PolicyHistory', {
      historyId: U.uuid('POLH'), version: nextVersion, effectiveDate: now.slice(0, 10), modifiedBy: (user && user.email) || 'system',
      modifiedAt: now, changesJson: { reason: reason, changes: changes }, snapshotJson: clean
    });
    AuditService.activity('POLICY_UPDATED', null, 'ConfigService', reason + ' → ' + nextVersion + ' (' + Object.keys(changes).length + ' field(s) changed)', 'Warning');
    var stale = WorkflowService.markStaleForPolicy(nextVersion);
    return { version: nextVersion, changes: changes, requestsMarkedStale: stale };
  }

  function savePolicy(input, user) {
    var v = validate(input);
    if (v.errors.length) throw new Error(v.errors.join(' '));
    return writePolicy(v.clean, user, 'Policy saved');
  }

  function resetPolicy(user) { return writePolicy(defaults(), user, 'Reset to sample handbook defaults'); }

  function seedPolicyIfEmpty() {
    if (SheetService.count('Policies') > 0) return false;
    var d = defaults();
    POLICY_FIELDS.forEach(function (f) { SheetService.insert('Policies', { key: f.key, value: String(d[f.key]), type: f.type, label: f.label }); });
    set('policyVersion', 'v1');
    set('policyEffectiveDate', '2026-12-01');
    set('policyModifiedBy', 'Sample handbook');
    set('policyModifiedAt', U.nowIso());
    SheetService.insert('PolicyHistory', {
      historyId: U.uuid('POLH'), version: 'v1', effectiveDate: '2026-12-01', modifiedBy: 'Sample handbook', modifiedAt: U.nowIso(),
      changesJson: { reason: 'Initial sample handbook policies', changes: {} }, snapshotJson: d
    });
    return true;
  }

  return {
    POLICY_FIELDS: POLICY_FIELDS, get: get, set: set, getMode: getMode, setMode: setMode, connectedModeGate: connectedModeGate,
    getPolicy: getPolicy, policyMeta: policyMeta, savePolicy: savePolicy, resetPolicy: resetPolicy, seedPolicyIfEmpty: seedPolicyIfEmpty, validatePolicy: validate
  };
})();
