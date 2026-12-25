import React from 'react';
import {Icon} from './icons.tsx';

interface Props {
  onStandalone?:()=>void; opening?:boolean;
  updateAvailable?:boolean;
  home: boolean; novelTitle?: string; tab: string; busy: boolean; refreshing: boolean; showTabs?: boolean;
  onHome: () => void; onTab: (tab: string) => void; onRefresh: () => void; onSettings: () => void; onAbout: () => void;
}

export function WorkbenchHeader({
  onStandalone, opening,
  updateAvailable, home, novelTitle, tab, busy, refreshing, onHome, onTab, onRefresh, onSettings, onAbout,
  showTabs=true,
}: Props) {
  return <header className="workbench-header workbench-navigation">
    <div className="navigation-origin"><button className="navigation-home" aria-label="作品首页" title="作品首页" aria-current={home ? 'page' : undefined} disabled={busy} onClick={onHome}><Icon name="home"/><span>首页</span></button>
      {novelTitle && !home && <span className="navigation-book" title={novelTitle}>{novelTitle}</span>}
    </div>
    {novelTitle && !home && showTabs && <nav className="navigation-tabs" aria-label="小说功能">{([
      ['chapters', '正文', 'book', '正文目录与章节写作（作者与 AI 共创）'],
      ['plan', '规划', 'plan', '剧情规划与节点推演（作者与 AI 共创）'],
      ['memory', '设定', 'world', '人物卡与世界观设定（作者与 AI 共创）'],
      ['creativeMemory', '记忆', 'pen', '自动提供给 AI 的长期写作要求'],
    ] as const).map(([id, name, icon, hint]) => <button key={id} disabled={busy} className={tab === id ? 'selected' : ''} aria-pressed={tab === id} title={hint} onClick={() => onTab(id)}><Icon name={icon}/><span>{name}</span></button>)}</nav>}
    <div className="navigation-actions">
      {onStandalone&&<button className="navigation-action" aria-label={opening?'正在打开…':'独立窗口'} aria-busy={opening} title={opening?'正在打开…':'独立窗口'} disabled={opening||busy} onClick={onStandalone}>
        <svg className="app-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M11 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6M10 14 21 3m-7 0h7v7"/></svg>
        <span style={opening?{display:'inline',whiteSpace:'nowrap'}:undefined}>{opening?'正在打开…':'独立窗口'}</span></button>}
      <button className={`navigation-action ${refreshing ? 'is-refreshing' : ''}`} aria-label="刷新当前页面" aria-busy={refreshing} title="刷新数据，保留草稿与当前视野" disabled={busy || refreshing} onClick={onRefresh}><Icon name="refresh"/><span>刷新</span></button>
      <button className={updateAvailable?'navigation-action has-update':'navigation-action'} aria-label="设置" title="设置" onClick={onSettings}><Icon name="settings"/><span>设置</span></button>
      <button className="navigation-action navigation-about" aria-label="关于催更姬" title="关于催更姬 · 交流与支持" onClick={onAbout}><Icon name="about"/><span>关于</span></button>
    </div>
  </header>;
}
