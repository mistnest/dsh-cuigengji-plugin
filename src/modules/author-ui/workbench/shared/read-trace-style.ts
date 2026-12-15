export const readTraceStyle = `
.cuigengji .read-trace-modal {width:min(640px,100%);}
.cuigengji .read-trace-summary,.cuigengji .read-trace-round,.cuigengji .read-trace-coverage {padding:12px 18px; border-bottom:1px solid var(--cg-line);}
.cuigengji .read-trace-summary {display:flex; justify-content:space-between; flex-wrap:wrap; gap:6px 12px; font-size:12px; color:var(--cg-muted); font-variant-numeric:tabular-nums;}
.cuigengji .read-trace-round {display:flex; gap:8px; overflow:auto; padding-top:4px; padding-bottom:0;}
.cuigengji .read-trace-round button {flex:none; display:grid; gap:3px; border:0; border-bottom:2px solid transparent; border-radius:0; background:transparent; padding:7px 7px 9px; text-align:left; color:var(--cg-muted); font-size:12px; box-shadow:none;}
.cuigengji .read-trace-round button[aria-pressed="true"] {border-bottom-color:var(--cg-accent); color:var(--cg-ink);}
.cuigengji .read-trace-round button:hover {background:var(--cg-wash);}
.cuigengji .read-trace-round small {color:var(--cg-muted); font-size:11px; font-variant-numeric:tabular-nums;}
.cuigengji .read-trace-groups {padding:0 18px;}
.cuigengji .read-trace-groups h3 {margin:0; padding:12px 0 5px; color:var(--cg-muted); font-size:11.5px; font-weight:600;}
.cuigengji .read-trace-modal ul {margin:0; padding:0; list-style:none;}
.cuigengji .read-trace-groups li {border-bottom:1px solid var(--cg-line);}
.cuigengji .read-trace-groups li > :is(div,button) {display:grid; grid-template-columns:minmax(0,1fr) 42px minmax(76px,auto); align-items:center; gap:8px; width:100%; padding:8px 2px; border:0; border-radius:0; background:none; text-align:left; font-size:13px; box-shadow:none; color:var(--cg-ink);}
.cuigengji .read-trace-groups li > button:hover {background:var(--cg-wash); color:var(--cg-accent);}
.cuigengji .read-trace-groups small {font-size:11.5px; font-variant-numeric:tabular-nums; color:var(--cg-muted); white-space:nowrap; text-align:right;}
.cuigengji .read-trace-coverage {border-bottom:0; font-size:12px; color:var(--cg-muted);}
.cuigengji .read-trace-coverage p {margin:0 0 6px;}
.cuigengji .read-trace-coverage summary {cursor:pointer; color:var(--cg-ink);}
.cuigengji .read-trace-coverage button {background:none; border:0; padding:3px 0; font-size:12px;}
.cuigengji .read-trace-empty {padding:12px 18px; max-width:45ch; color:var(--cg-muted);}
.cuigengji .history-version-control {display:inline-flex; align-items:center; flex-wrap:wrap; gap:6px; color:var(--cg-muted);}
.cuigengji .history-version-control button {display:inline-grid; place-items:center; padding:4px; color:var(--cg-muted);}
.cuigengji .history-version-control button[aria-pressed="true"] {color:var(--cg-accent); background:var(--cg-wash);}
.cuigengji .history-version-control small {font-size:11.5px; font-variant-numeric:tabular-nums;}
`;
