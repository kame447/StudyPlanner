from pathlib import Path
hook=Path('src/hooks/useDialogFocus.ts')
spec=Path('tests/e2e/month-day-sheet.focus-regression.mjs')
def rewrite(path, changes):
    s=path.read_text()
    for old,new in changes:
        if s.count(old)!=1:
            raise RuntimeError((str(path),s.count(old),old))
        s=s.replace(old,new)
    path.write_text(s)
rewrite(hook,[
("const FOCUSABLE_SELECTOR = [", """// Disposable diagnostic code: only executed in isolated CI synthetic previews.
function diag(stage: string, ...nodes: Array<Element | null | undefined>): void {
  if (typeof window === 'undefined') return;
  (window as Window & { __lpMonthFocus?: (stage: string, ...nodes: Array<Element | null | undefined>) => void })
    .__lpMonthFocus?.(stage, ...nodes);
}

const FOCUSABLE_SELECTOR = ["""),
("  host.focus({ preventScroll: true });","  diag('editor-host-before', host, document.activeElement);\n  host.focus({ preventScroll: true });\n  diag('editor-host-after', host, document.activeElement);"),
("    const hostAtOpen = dialogRef.current;","    const hostAtOpen = dialogRef.current;\n    diag('hook-open', hostAtOpen, document.activeElement, keyboardLauncher, returnViaParentHost);"),
("      const focusAtClose = document.activeElement;","      const focusAtClose = document.activeElement;\n      diag('hook-cleanup', hostAtOpen, focusAtClose, previousFocus, keyboardLauncher, returnViaParentHost);"),
("        const active = document.activeElement;\n        // WebKit can move", "        const active = document.activeElement;\n        diag('restore-frame', hostAtOpen, focusAtClose, active, previousFocus, keyboardLauncher);\n        // WebKit can move"),
("          if (!inClosingContext(focusAtClose) || !inClosingContext(active)) return;", "          if (!inClosingContext(focusAtClose) || !inClosingContext(active)) {\n            diag('restore-guard-stopped', focusAtClose, active, keyboardLauncher);\n            return;\n          }\n          diag('restore-before-attempt', active, keyboardLauncher);"),
("              isVisible(keyboardLauncher)) keyboardLauncher.focus({ preventScroll: true });","              isVisible(keyboardLauncher)) keyboardLauncher.focus({ preventScroll: true });\n          diag('restore-after-attempt', document.activeElement, keyboardLauncher);\n          window.requestAnimationFrame(() => diag('restore-next-frame', document.activeElement, keyboardLauncher));"),
("        if (previousFocus?.isConnected && isVisible(previousFocus)) previousFocus.focus();","        if (previousFocus?.isConnected && isVisible(previousFocus)) previousFocus.focus();\n        diag('implicit-after-attempt', document.activeElement, previousFocus);"),
])
rewrite(spec,[
("  await page.addInitScript(() => {", """  await page.addInitScript(() => {
    const ids = new WeakMap(), events = [];
    let serial = 0;
    const snap = node => {
      if (!(node instanceof Element)) return null;
      if (!ids.has(node)) ids.set(node, ++serial);
      return [ids.get(node), node.tagName, node.getAttribute('class')?.slice(0,130),
        node.getAttribute('role'), node.getAttribute('aria-selected'),
        node.isConnected, node instanceof HTMLElement ? node.tabIndex : null,
        Boolean(node.disabled), node.getClientRects().length,
        !!node.closest('[inert]'), !!node.closest('[aria-hidden="true"]')];
    };
    window.__lpMonthFocus = (stage, ...nodes) => {
      if (events.length<260) events.push([Math.round(performance.now()), stage, ...nodes.map(snap)]);
    };
    window.__lpMonthFocusRows = events;
    for(const kind of ['focusin','focusout']){
      document.addEventListener(kind,(event)=>window.__lpMonthFocus(kind,event.target,event.relatedTarget),true);
    }
    document.addEventListener('keydown',event=>{
      if(['Escape','Tab','Enter',' '].includes(event.key))window.__lpMonthFocus('key:'+event.key,event.target,document.activeElement);
    },true);"""),
("test.use({viewport:", """test.afterEach(async ({page}, info) => {
  const rows = await page.evaluate(() => window.__lpMonthFocusRows ?? []);
  const text = JSON.stringify({ name: info.title, status: info.status, rows });
  await info.attach('linux-webkit-focus-timeline', {contentType:'application/json',body:text});
  console.log('LAPLANS_WEBKIT_FOCUS_DIAG ' + text);
});

test.use({viewport:"""),
])
