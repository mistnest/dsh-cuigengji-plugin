import React, {useState} from 'react';
import type {ReadItem, ReadKind, ReadTrace} from '../../../workspace/queries/read-trace-types.ts';
import {Modal} from './Modal.tsx';
import {useResource} from './state.ts';
import {ResourceState} from './ui.tsx';
import type {FeatureCall} from './workspace-state.ts';

const groups: {title: string; kinds: ReadKind[]}[] = [
  {title: '正文', kinds: ['chapter']},
  {title: '设定', kinds: ['setting']},
  {title: '规划', kinds: ['planning']},
  {title: '记忆与指引', kinds: ['memory', 'preset', 'variables', 'guidance']},
];
const navigable = (item: ReadItem) => ['chapter', 'setting', 'planning'].includes(item.kind);
const date = (value: number) => new Date(value).toLocaleString('zh-CN', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
});
const chars = (value: number) => value.toLocaleString('zh-CN');

export function ReadTraceDialog({call, novelId, close, locate}: {
  call: FeatureCall; novelId: string; close: () => void; locate: (kind: ReadKind, id: string) => void;
}) {
  const resource = useResource<ReadTrace>(() => call('context.readTrace', {novelId, limit: 8}), [call, novelId]);
  const [selected, setSelected] = useState('');
  const rounds = resource.value?.rounds ?? [];
  const current = rounds.find(round => round.id === selected) ?? rounds[0];
  const minutes = current ? Math.max(0, Math.floor((Date.now() - current.updatedAt) / 60_000)) : 0;
  const open = (kind: ReadKind, id: string) => {close(); locate(kind, id);};

  return <Modal title="AI 参考清单" close={close} className="read-trace-modal">
    <ResourceState resource={resource}>
      {!current ? <p className="read-trace-empty">还没有记录到 AI 读取本书资料。当你让 AI 读正文、查设定或参考记忆后，这里会列出每一轮的取材清单。</p> : <>
        <header className="read-trace-summary">
          <span>{current === rounds[0] ? '最近一轮' : date(current.startedAt)} · {current.source}{current === rounds[0] && (' · ' + (minutes < 1 ? '刚刚' : minutes < 60 ? minutes + ' 分钟前' : date(current.updatedAt)))}</span>
          <span>共读取 {current.items.length} 项资料 · 约 {chars(current.items.reduce((sum, item) => sum + item.chars, 0))} 字</span>
        </header>
        <div className="read-trace-round" role="group" aria-label="读取轮次">
          {rounds.map(round => <button type="button" key={round.id} aria-pressed={current.id === round.id}
            onClick={() => setSelected(round.id)}>
            <span>{round.source}</span><small>{date(round.startedAt)} · {round.items.length} 项</small>
          </button>)}
        </div>
        <div className="read-trace-groups">
          {groups.map(group => {
            const items = current.items.filter(item => group.kinds.includes(item.kind));
            if (!items.length) return null;
            return <section key={group.title}>
              <h3>{group.title}</h3>
              <ul>{items.map(item => {
                const body = <><span>{item.title}</span><small>{item.revision ? 'v' + item.revision : ''}</small>
                  <small>{chars(item.chars)} 字{item.truncated ? ' · 片段' : ''}</small></>;
                return <li key={item.kind + ':' + item.entityId + ':' + item.revision}>
                  {navigable(item) ? <button type="button" onClick={() => open(item.kind, item.entityId)}>{body}</button> : <div>{body}</div>}
                </li>;
              })}</ul>
            </section>;
          })}
        </div>
        <footer className="read-trace-coverage">
          <p>本书共有 {resource.value?.activeSettings ?? 0} 张使用中设定卡，本轮读取了 {current.settingsRead} 张</p>
          {!!current.unreadSettings.length && <details key={current.id}>
            <summary>未读活跃设定 · {current.unreadSettings.length} 张</summary>
            <ul>{current.unreadSettings.map(node => <li key={node.id}>
              <button type="button" onClick={() => open('setting', node.id)}>{node.name}</button>
            </li>)}</ul>
          </details>}
        </footer>
      </>}
    </ResourceState>
  </Modal>;
}
