// Values from DSH design-platform.css. Prefer the live host's computed aliases
// (including any user font overrides) when the window comes from the sidebar.
const palette={
  'bg-base':['#ffffff','#151517'], 'bg-layer-1':['#ffffff','#232324'],
  'border-l1':['rgb(0 0 0 / 4%)','rgb(255 255 255 / 6%)'],
  'border-l2':['rgb(0 0 0 / 10%)','rgb(255 255 255 / 12%)'],
  'button-floating-fill':['#ffffff','#2c2c2e'],
  'interactive-bg-hover':['rgb(38 49 72 / 6%)','rgb(255 255 255 / 8%)'],
  'label-primary':['#0f1115','#f9fafb'],'label-secondary':['#61666b','#cfd3d6'],
  'label-on-color':['#fff','#fff'],'label-error':['#ec1313','#f25a5a'],
  'scrollbar-bg-l2':['#e5e5e5','#545557'],'scrollbar-hover-l2':['#d4d4d4','#65676b'],
  'state-business-primary':['#4176e6','#7aaaff'],'state-error-primary':['#ec1313','#f25a5a'],
  'state-success-primary':['#22c55e','#22c55e'],
};
const font='--dsw-font-family';
export function captureTheme(element:HTMLElement) {
  const {body,documentElement:html}=document;
  const style=getComputedStyle(element);
  const explicit=body.dataset.theme||html.dataset.theme;
  const dark=body.hasAttribute('data-ds-dark-theme')||body.classList.contains('dark')||html.classList.contains('dark')||
    (explicit?explicit==='dark':!body.hasAttribute('data-ds-light-theme')&&
      (style.colorScheme==='dark'||(!style.getPropertyValue('--dsw-alias-bg-base')&&matchMedia('(prefers-color-scheme: dark)').matches)));
  const tokens:Record<string,string>={[font]:style.fontFamily};
  for(const alias of Object.keys(palette)){
    const key='--dsw-alias-'+alias;
    const value=style.getPropertyValue(key).trim();
    if(value)tokens[key]=value;
  }
  return {theme:dark?'dark':'light',tokens};
}

export function applyTheme(theme='light',tokens:Record<string,string>={}) {
  const dark=theme==='dark';
  const {body,documentElement:html}=document;
  html.dataset.theme=body.dataset.theme=dark?'dark':'light';
  body.toggleAttribute('data-ds-dark-theme',dark);
  body.toggleAttribute('data-ds-light-theme',!dark);
  body.classList.toggle('dark',dark);
  html.style.colorScheme=html.dataset.theme;
  for(const [alias,colors] of Object.entries(palette)){
    const key='--dsw-alias-'+alias;
    html.style.setProperty(key,CSS.supports('color',tokens[key])?tokens[key]:colors[dark?1:0]);
  }
  if(tokens[font]&&CSS.supports('font-family',tokens[font]))html.style.setProperty(font,tokens[font]);
  html.style.backgroundColor='var(--dsw-alias-bg-base)';
}
