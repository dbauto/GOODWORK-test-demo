// Loads the Apps Script sources into a Node VM with in-memory shims.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ORDER = ['Code', 'SheetService', 'Auth', 'AuditService', 'ConfigService', 'IdentityService', 'DataService', 'ClassificationService',
  'PolicyEngine', 'RecommendationService', 'PromptService', 'AIService', 'ReplyService', 'ReviewService', 'ExecutionService',
  'WorkflowService', 'IntegrationService', 'FrontService', 'RetoolService', 'ZohoService', 'TestService', 'Setup'];

function sources() {
  const dir = path.join(__dirname, '..', 'src');
  return ORDER.map(n => `// ===== ${n}.gs =====\n` + fs.readFileSync(path.join(dir, n + '.gs'), 'utf8')).join('\n');
}

function load() {
  const ctx = { console, Intl, JSON, Math, Date };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'preview', 'shims.js'), 'utf8'), ctx);
  vm.runInContext(sources(), ctx);
  return ctx;
}

function call(ctx, method, payload) {
  const r = JSON.parse(ctx.api(method, JSON.stringify(payload || {})));
  if (!r.ok) throw new Error(method + ': ' + r.error);
  return r.data;
}

module.exports = { load, call, sources, ORDER };
