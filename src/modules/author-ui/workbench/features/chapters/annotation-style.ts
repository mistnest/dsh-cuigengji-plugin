export const annotationStyles = `
.cuigengji .editor-stage {display:flex;flex:1;min-height:0;min-width:0;position:relative;isolation:isolate;}
.cuigengji .editor-stage>.editor-scroll {min-width:0;}
.cuigengji .editor-stage .manuscript-surface {position:relative;isolation:isolate;}
.cuigengji .editor-stage .manuscript-surface>textarea {position:relative;z-index:1;}
.cuigengji .passage-marks {position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:hidden;z-index:0;}
.cuigengji .passage-marks i {position:absolute;background:color-mix(in srgb,var(--cg-accent) 18%,transparent);box-shadow:0 2px color-mix(in srgb,var(--cg-accent) 68%,transparent);border-radius:3px;}

.cuigengji .quote-float {position:absolute;z-index:20;transform:translateX(-50%);animation:cg-quote-in 120ms cubic-bezier(0.2,0.8,0.2,1);}
@keyframes cg-quote-in {from{opacity:0;transform:translateX(-50%) translateY(4px) scale(0.98);}to{opacity:1;transform:translateX(-50%) translateY(0) scale(1);}}
.cuigengji[data-motion=reduced] .quote-float {animation:none;}

.cuigengji .quote-pill {display:inline-flex;align-items:center;gap:2px;padding:3px;border-radius:10px;background-color:var(--dsw-alias-bg-elevated,var(--cg-paper,#ffffff));border:1px solid color-mix(in srgb,var(--cg-ink) 14%,var(--cg-line));box-shadow:0 8px 24px color-mix(in srgb,var(--cg-ink) 15%,transparent),0 1px 3px color-mix(in srgb,var(--cg-ink) 8%,transparent);white-space:nowrap;opacity:1;}
.cuigengji .quote-pill-sep {width:1px;height:15px;background:var(--cg-line);flex:none;margin:0 1px;}
.cuigengji button.quote-pill-btn {display:inline-flex;align-items:center;gap:5px;min-height:28px;padding:4px 9px;border:0;border-radius:7px;background:transparent;color:var(--cg-ink);font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;line-height:1.2;}
.cuigengji button.quote-pill-btn:hover {background:var(--cg-wash);}
.cuigengji button.quote-pill-btn.is-accent {color:var(--cg-accent);}
.cuigengji button.quote-pill-btn.is-muted {color:var(--cg-muted);}
.cuigengji button.quote-pill-btn.is-muted:hover {color:var(--cg-ink);}

.cuigengji .quote-inline-box {display:flex;flex-direction:column;gap:8px;padding:9px 10px;border-radius:12px;background-color:var(--dsw-alias-bg-elevated,var(--cg-paper,#ffffff));border:1px solid color-mix(in srgb,var(--cg-ink) 14%,var(--cg-line));box-shadow:0 10px 28px color-mix(in srgb,var(--cg-ink) 16%,transparent),0 1px 4px color-mix(in srgb,var(--cg-ink) 9%,transparent);color:var(--cg-ink);opacity:1;}
.cuigengji .quote-inline-head {display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0;}
.cuigengji .quote-inline-anchor {display:flex;align-items:baseline;gap:6px;min-width:0;overflow:hidden;font-size:12px;line-height:1.35;}
.cuigengji .quote-inline-loc {flex:none;color:var(--cg-accent);font-weight:600;}
.cuigengji .quote-inline-excerpt {min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--cg-muted);}
.cuigengji button.quote-inline-close {flex:none;width:22px;height:22px;min-height:22px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--cg-muted);font-size:16px;line-height:1;display:grid;place-items:center;cursor:pointer;}
.cuigengji button.quote-inline-close:hover {background:var(--cg-wash);color:var(--cg-ink);}

.cuigengji .quote-inline-form {display:flex;align-items:center;gap:6px;min-width:0;}
.cuigengji .quote-inline-form input {flex:1;min-width:0;height:32px;padding:5px 10px;border-radius:8px;border:1px solid var(--cg-line);background:color-mix(in srgb,var(--cg-ink) 3%,var(--cg-paper));color:var(--cg-ink);font-size:12.5px;line-height:1.4;}
.cuigengji .quote-inline-form input:focus {border-color:var(--cg-accent);outline:none;box-shadow:0 0 0 2px color-mix(in srgb,var(--cg-accent) 18%,transparent);}
.cuigengji button.quote-inline-submit {flex:none;height:32px;min-height:32px;padding:0 11px;border:0;border-radius:8px;background:var(--cg-accent);color:#fff;font-size:12px;font-weight:550;cursor:pointer;white-space:nowrap;}
body[data-ds-dark-theme] .cuigengji button.quote-inline-submit {color:#0f1422;}
.cuigengji button.quote-inline-submit:hover {filter:brightness(1.06);}
.cuigengji .quote-inline-error {margin:0;font-size:12px;line-height:1.45;color:var(--dsw-alias-label-error,#c24439);}
.cuigengji .quote-savebar-notice {margin-left:8px;color:var(--cg-accent);font-weight:500;}
`;
