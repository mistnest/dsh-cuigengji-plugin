export const memoryStyles=`
.cuigengji .memo-page {display:flex;position:relative;height:100%;min-height:0;flex:1;min-width:0;overflow:hidden;color:var(--cg-ink);background:var(--cg-paper);container-type:inline-size}
.cuigengji .memo-outline {width:232px;flex:none;display:flex;flex-direction:column;border-right:1px solid var(--cg-line);background:color-mix(in srgb,var(--cg-canvas) 75%,var(--cg-paper))}
.cuigengji .memo-outline header,.cuigengji .memo-bar {height:48px;flex:none;display:flex;align-items:center;gap:10px;padding:0 18px;border-bottom:1px solid var(--cg-line)}
.cuigengji .memo-outline header {padding:0 12px 0 18px;gap:6px}
.cuigengji .memo-outline strong {font-size:15px;font-weight:600}
.cuigengji .memo-outline small,.cuigengji .memo-bar [role=status] {font-size:12px;color:var(--cg-muted);white-space:nowrap}
.cuigengji .memo-outline button,.cuigengji .memo-page button:is(.icon-button,.memo-bottom),.cuigengji .memo-tools button {border:0;background:none;color:var(--cg-muted);font-size:13px;padding:5px 7px}
.cuigengji .memo-outline header button:first-of-type {margin-left:auto;color:var(--cg-accent)}
.cuigengji .memo-outline input[type=search] {width:calc(100% - 28px);margin:14px 14px 0;font-size:13px}
.cuigengji .memo-outline nav {display:flex;flex-direction:column;overflow:auto;gap:3px;padding:16px 10px}
.cuigengji .memo-outline nav button {display:flex;align-items:center;gap:6px;width:100%;flex:none;text-align:left;color:var(--cg-ink);border-radius:6px;line-height:24px;padding:6px 9px;font-size:14px}
.cuigengji .memo-outline nav span,.cuigengji .memo-bar span {white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.cuigengji .memo-outline nav [data-level="1"] {font-weight:600}
.cuigengji .memo-outline nav [data-level="2"] {padding-left:21px;font-size:13.5px}
.cuigengji .memo-outline nav [data-level="3"] {padding-left:33px;font-size:13px;color:color-mix(in srgb,var(--cg-ink) 78%,var(--cg-paper))}
.cuigengji .memo-outline nav [data-paused=true] {color:var(--cg-muted)}
.cuigengji .memo-outline nav [aria-current=true] {background:var(--cg-wash);color:var(--cg-accent);box-shadow:inset 3px 0 var(--cg-accent)}
.cuigengji .memo-paper {flex:1;min-width:0;display:flex;flex-direction:column;container-type:inline-size}
.cuigengji .memo-bar {gap:12px;z-index:4}
.cuigengji .memo-bar h2 {font-size:15px;margin:0;white-space:nowrap;font-weight:600}
.cuigengji .memo-bar>button:not(.icon-button) {margin-left:auto;padding:5px 15px;flex:none;font-size:13px}
.cuigengji .memo-page .icon-button {display:grid;place-items:center;width:28px;height:28px;padding:0;font-size:20px}
.cuigengji .memo-page .menu>summary {display:grid;place-items:center;min-width:32px;height:30px;padding:0;border:0;border-radius:6px;font-weight:600;letter-spacing:2px;color:var(--cg-muted);background:none}
.cuigengji .memo-page .menu>summary:hover,.cuigengji .memo-page .menu[open]>summary {background:var(--cg-wash);color:var(--cg-ink)}
.cuigengji .memo-page .menu-panel {right:0;left:auto;min-width:max-content;background:var(--cg-paper);color:var(--cg-ink);z-index:5}
.cuigengji .memo-page .menu-panel button {text-align:left;white-space:nowrap}
.cuigengji .memo-scroll {flex:1;min-height:0;overflow:auto;overflow-anchor:none}
.cuigengji .memo-column {width:min(740px,calc(100% - 196px));margin:0 auto;padding:44px 0 38vh}
.cuigengji .memo-section {position:relative;scroll-margin:42px;padding-bottom:26px}
.cuigengji .memo-section input.memo-title,
.cuigengji .memo-section input.memo-title:is(:hover,:focus,:focus-visible,:disabled) {
 display:block;box-sizing:border-box;width:100%;min-height:0;height:auto;max-height:none;outline:0;box-shadow:none;border:0;border-radius:0;padding:0;margin:0;background:transparent;color:var(--cg-ink);font:inherit;transition:none;resize:none;overflow:hidden}
.cuigengji .memo-page .memo-section input.memo-title:is(:enabled,:disabled) {font-size:18px;font-weight:600;line-height:1.55;margin-bottom:7px}
.cuigengji .memo-page .memo-section[data-level="1"] input.memo-title:is(:enabled,:disabled) {font-size:22px;font-weight:700}
.cuigengji .memo-page .memo-section[data-level="3"] input.memo-title:is(:enabled,:disabled) {font-size:15.5px}
.cuigengji .memo-section .memo-body-rich {position:relative;display:flow-root;min-height:1.8em;outline:0;border:0;padding:0;margin:0;cursor:text;user-select:text;white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;font-size:15px;line-height:1.8;color:color-mix(in srgb,var(--cg-ink) 90%,var(--cg-paper))}
.cuigengji .memo-body-rich :is(p,ol,ul,blockquote,pre,h1,h2,h3,h4,h5,h6) {font:inherit;color:inherit;padding:0;margin:0;white-space:inherit;min-height:1.8em}
.cuigengji .memo-body-rich :is(h1,h2,h3,h4,h5,h6) {font-size:1.07em;font-weight:650}
.cuigengji .memo-body-rich :is(strong,b) {font-weight:650}
.cuigengji .memo-body-rich em {font-style:italic}
.cuigengji .memo-body-rich s {text-decoration:line-through}
.cuigengji .memo-section .memo-body-rich>*+*,.cuigengji .memo-body-rich blockquote>*+* {margin-top:.65em}
.cuigengji .memo-body-rich :is(ol,ul) {padding-left:1.5em;list-style:decimal outside}
.cuigengji .memo-body-rich ul {list-style-type:disc}
.cuigengji .memo-body-rich ul ul {list-style-type:circle}
.cuigengji .memo-body-rich li {display:list-item;margin:0;padding:0}
.cuigengji .memo-body-rich li+li,.cuigengji .memo-body-rich li>*+* {margin-top:.35em}
.cuigengji .memo-body-rich li::marker {color:color-mix(in srgb,var(--cg-ink) 68%,var(--cg-paper));font-variant-numeric:tabular-nums}
.cuigengji .memo-body-rich blockquote {border-left:3px solid color-mix(in srgb,var(--cg-muted) 38%,var(--cg-paper));padding-left:1em;color:color-mix(in srgb,var(--cg-ink) 72%,var(--cg-paper))}
.cuigengji .memo-body-rich :is(code,pre) {background:color-mix(in srgb,var(--cg-ink) 6%,var(--cg-paper));font: .92em/1.7 Consolas,monospace;padding:.12em .35em;border-radius:4px}
.cuigengji .memo-body-rich pre {padding:.8em 1em;white-space:pre-wrap}
.cuigengji .memo-body-rich pre code {font:inherit;padding:0;background:none}
.cuigengji .memo-body-rich hr {border:0;border-top:1px solid var(--cg-line);margin:1em 0}
.cuigengji .memo-body-rich:has(>p:only-child>br:only-child)::before {content:attr(data-placeholder);pointer-events:none;position:absolute;color:var(--cg-muted)}
.cuigengji .memo-body-rich .ProseMirror-separator {display:inline!important;border:none!important;margin:0!important;width:0!important;height:0!important}
.cuigengji .memo-format {position:absolute;transform:translateX(-50%);display:flex;align-items:center;z-index:3;padding:4px;gap:2px;background:var(--cg-paper);border:1px solid var(--cg-line);border-radius:9px;box-shadow:0 4px 18px #0002}
.cuigengji .memo-format button {display:grid;place-items:center;width:30px;height:28px;min-height:0;min-width:0;font:500 15px/1 system-ui;padding:0;border:none;background:transparent;color:var(--cg-ink);border-radius:5px}
.cuigengji .memo-format button:is(:hover,[aria-pressed=true]) {color:var(--cg-accent);background:var(--cg-wash)}
.cuigengji .memo-format button:first-child {font-weight:750}
.cuigengji .memo-format button:nth-child(2) {font:italic bold 17px Georgia,serif}
.cuigengji .memo-format button:nth-child(3) {text-decoration:line-through}
.cuigengji .memo-format button:nth-child(4) {font:600 12px Consolas,monospace}
.cuigengji .memo-format button:nth-child(n+6) {font-size:19px}
.cuigengji .memo-section[data-paused=true] :is(.memo-title,.memo-body) {opacity:.54}
.cuigengji .memo-section[data-parent=true] {padding-bottom:0}
.cuigengji .memo-section .memo-level,.cuigengji .memo-tools {position:absolute;top:0;opacity:0}
.cuigengji .memo-section .memo-level {left:-46px;padding-right:14px}
.cuigengji .memo-section .memo-level .menu-panel {left:0;right:auto}
.cuigengji .memo-section .memo-level>summary {font-size:12px;font-weight:500;letter-spacing:0}
.cuigengji .memo-tools {left:100%;padding-left:6px;display:flex;white-space:nowrap}
.cuigengji .memo-tools button {font-size:12px;padding:5px;height:28px}
.cuigengji .memo-tools button.memo-delete:hover {color:var(--cg-danger)}
.cuigengji .memo-section:is(:hover,:focus-within) :is(.memo-level,.memo-tools),.cuigengji .memo-section .memo-level[open],.cuigengji .memo-section[data-paused=true] .memo-tools {opacity:1}
.cuigengji .memo-section:not(:hover,:focus-within) .memo-delete {opacity:0}
.cuigengji .memo-pause span+span,.cuigengji .memo-pause:is(:hover,:focus) span:first-child {display:none}
.cuigengji .memo-pause:is(:hover,:focus) span+span {display:inline;opacity:1}
.cuigengji .memo-page .memo-bottom {margin-top:6px;padding-left:0}
.cuigengji .memo-warning {color:#996314;font-size:13px}
.cuigengji .memo-paper>[role=alert] {margin:0;padding:8px 18px;color:var(--cg-danger);overflow-wrap:anywhere;font-size:13px;max-height:35%;overflow:auto}
.cuigengji .memo-line,.cuigengji .memo-actions {display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.cuigengji .memo-actions {justify-content:flex-end;margin-left:auto;gap:8px}
.cuigengji :is(.memo-page,.memo-modal) button.primary {background:#405fe2;border-color:transparent;color:#fff;font-weight:500;padding:8px 16px}
.cuigengji :is(.memo-page,.memo-modal) button.primary:not(:disabled):is(:hover,:focus-visible,:active){background:#304dca;color:#fff}
.cuigengji .memo-modal .memo-line {justify-content:space-between;color:color-mix(in srgb,var(--cg-ink) 70%,var(--cg-paper));font-size:13px}
.cuigengji .read-trace-reuse {margin:0;padding:13px 16px;line-height:1.6;color:var(--cg-muted);font-size:13px}
.cuigengji .memo-stack {display:flex;flex-direction:column;gap:18px}
.cuigengji .memo-stack small {font-size:12px;color:var(--cg-muted)}
.cuigengji .memo-choice input[type=checkbox] {width:15px;height:15px;vertical-align:middle;margin:0 4px 0 0;accent-color:var(--cg-accent)}
.cuigengji .memo-empty {max-width:430px;text-align:center;margin:clamp(56px,14vh,150px) auto 0}
.cuigengji .memo-empty h3 {font-size:21px;font-weight:600;margin:0}
.cuigengji .memo-empty p {margin:16px 0 24px;font-size:14px;line-height:1.9;color:color-mix(in srgb,var(--cg-ink) 72%,var(--cg-paper))}
.cuigengji .memo-examples {display:grid;justify-items:center;gap:4px;margin-top:30px}
.cuigengji .memo-examples button {background:transparent;border:0;color:var(--cg-muted)}
.cuigengji .utility-modal.memo-modal {width:min(580px,calc(100% - 28px));color:var(--cg-ink);background:var(--cg-paper)}
.cuigengji .memo-stack {font-size:14px;line-height:1.7;overflow-wrap:anywhere;padding:4px 0}
.cuigengji .memo-stack progress {width:100%;height:7px;border:0;border-radius:8px;overflow:hidden;appearance:none;margin-top:-8px}
.cuigengji .memo-stack progress::-webkit-progress-bar {background:var(--cg-canvas)}
.cuigengji .memo-stack progress::-webkit-progress-value {background:var(--cg-accent);border-radius:8px}
.cuigengji :is(.memo-stack,.memo-diff) pre {white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;color:var(--cg-ink);padding:18px 20px;border-radius:10px;background:var(--cg-canvas);margin:0}
.cuigengji .memo-diff {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:14px 0}
.cuigengji .memo-choice {display:flex;gap:8px;align-items:baseline;white-space:pre-wrap;max-height:200px;overflow:auto}
.cuigengji .memo-choice input {flex:none}
body[data-ds-dark-theme] .cuigengji .memo-warning {color:#edc17a}
@container(max-width:759px){
 .cuigengji .memo-outline {position:absolute;inset:0 auto 0 0;z-index:10;box-shadow:6px 0 24px #0001}
}
@container(max-width:620px){
 .cuigengji .memo-column {width:calc(100% - 100px);padding-top:28px}
 .cuigengji .memo-section {padding-bottom:38px}
 .cuigengji .memo-section .memo-tools {top:auto;bottom:5px;left:auto;right:-30px}
 .cuigengji .memo-section[data-parent=true] {padding-bottom:12px}
 .cuigengji .memo-bar {padding:0 8px;gap:6px}
 .cuigengji .memo-bar .memo-warning {display:none}
 .cuigengji .memo-diff {grid-template-columns:1fr}
 .cuigengji .memo-empty {padding:0 16px}
}
`;
