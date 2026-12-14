/**
 * Auth.gs — current user and role checks.
 * Roles: Administrator, Scheduling Lead, Viewer.
 * The first user to open an empty deployment is bootstrapped as Administrator + Scheduling Lead.
 */
var Auth = (function () {
  var ADMIN_ONLY = {
    savePolicy: 1, resetPolicy: 1, setMode: 1, saveIntegration: 1, testIntegration: 1, disableIntegration: 1,
    clearIntegrationSecrets: 1, setCompanyAccount: 1, saveAIConfig: 1, testAI: 1, setAIEnabled: 1, clearAICredentials: 1, seedData: 1, saveStudent: 1
  };
  var READ_ONLY = { getState: 1, exportRequests: 1, exportTests: 1, exportLogs: 1 };

  function activeEmail() {
    var email = '';
    try { email = Session.getActiveUser().getEmail() || ''; } catch (e) {}
    if (!email) { try { email = Session.getEffectiveUser().getEmail() || ''; } catch (e) {} }
    return String(email || 'unknown-user@local').trim().toLowerCase();
  }

  function currentUser() {
    var email = activeEmail();
    var users = SheetService.getAll('Users');
    var u = users.filter(function (x) { return String(x.email).toLowerCase() === email; })[0];
    if (!u) {
      if (!users.length) {
        u = { email: email, name: email.split('@')[0], roles: 'Administrator,Scheduling Lead', active: true, createdAt: U.nowIso() };
        SheetService.insert('Users', u);
        AuditService.activity('USER_BOOTSTRAPPED', null, 'Auth', 'First user registered as Administrator + Scheduling Lead', 'Info', email);
      } else {
        return { email: email, name: email, roles: ['Viewer'] };
      }
    }
    if (u.active === false) return { email: email, name: u.name, roles: ['Viewer'] };
    return { email: u.email, name: u.name || u.email, roles: String(u.roles || 'Viewer').split(',').map(function (r) { return r.trim(); }) };
  }

  function has(user, role) { return user && user.roles.indexOf(role) >= 0; }

  function assertCan(user, method) {
    if (READ_ONLY[method]) return;
    if (ADMIN_ONLY[method]) {
      if (!has(user, 'Administrator')) throw new Error('Administrator role required for this action.');
      return;
    }
    if (!has(user, 'Scheduling Lead') && !has(user, 'Administrator')) throw new Error('Scheduling Lead role required for review actions.');
  }

  return { currentUser: currentUser, assertCan: assertCan, has: has };
})();
