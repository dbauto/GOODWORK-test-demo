// Builds dist/preview.html: the real frontend + the real .gs backend running in the browser
// with in-memory shims (no Google services, no network calls).
const fs = require('fs');
const path = require('path');
const { sources } = require('./harness');
const root = path.join(__dirname, '..');
const src = f => fs.readFileSync(path.join(root, 'src', f), 'utf8');

const runner = `
<script>
${fs.readFileSync(path.join(root, 'preview', 'shims.js'), 'utf8')}
</script>
<script>
${sources()}
</script>
<script>
/* Browser-preview bridge: emulates google.script.run by calling the same api() router in-page. */
(function(){
  try { Setup.init(); } catch (e) { console.error(e); }
  function runner(){ var ok=null, fail=null; var r = {
    withSuccessHandler:function(fn){ ok=fn; return r; },
    withFailureHandler:function(fn){ fail=fn; return r; },
    api:function(m,p){ var o=ok, f=fail; setTimeout(function(){ try { o && o(api(m,p)); } catch(e){ f && f(e); } }, 40); return r; }
  }; return r; }
  window.google = { script: {} };
  Object.defineProperty(window.google.script, 'run', { get: runner });
})();
</script>`;

let html = src('Index.html')
  .replace("<?!= include('Styles'); ?>", () => src('Styles.html'))
  .replace("<?!= include('Components'); ?>", () => runner + '\n' + src('Components.html'))
  .replace("<?!= include('Scripts'); ?>", () => src('Scripts.html'))
  .replace('<base target="_top">', '');
html = html.replace('<body>', '<body>\n<div style="position:fixed;left:50%;transform:translateX(-50%);bottom:8px;z-index:70;background:#FFFBEB;border:1px solid #FCD34D;color:#92400E;font:600 11px system-ui;padding:4px 10px;border-radius:999px">Browser preview · same backend code, in-memory storage · no Google services, no network calls</div>');
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
fs.writeFileSync(path.join(root, 'dist', 'preview.html'), html);
console.log('dist/preview.html', (html.length / 1024).toFixed(0) + ' KB');
