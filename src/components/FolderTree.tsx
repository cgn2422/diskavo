import React, { useMemo, useState } from 'react';
import { ChevronRight, ChevronDown, Folder } from 'lucide-react';
import { FolderInfo } from '../types';
import { formatBytes } from '../api';
import { useI18n } from '../i18n';

interface Node { name: string; path: string; size?: number; children: Map<string, Node>; }
function buildTree(folders: FolderInfo[], root: string): Node {
  const r: Node = { name: root || '', path: root, children: new Map() };
  for (const f of folders) {
    const rel = f.path.startsWith(root) ? f.path.slice(root.length).replace(/^\\|\//, '') : f.path;
    const parts = rel.split(/\\|\//).filter(Boolean);
    let cur = r;
    let acc = root.replace(/[\\/]$/, '');
    for (let i = 0; i < parts.length; i++) {
      acc += '\\' + parts[i];
      if (!cur.children.has(parts[i])) cur.children.set(parts[i], { name: parts[i], path: acc, children: new Map() });
      cur = cur.children.get(parts[i])!;
      if (i === parts.length - 1) cur.size = f.size;
    }
  }
  return r;
}
const Row: React.FC<{ node: Node; depth: number }> = ({ node, depth }) => {
  const [open, setOpen] = useState(depth < 1);
  const kids = Array.from(node.children.values()).sort((a,b)=>(b.size||0)-(a.size||0));
  const hasKids = kids.length > 0;
  return (
    <div>
      <div className="flex items-center gap-2 py-1.5 pr-3 hover:bg-subtle/60 rounded-md" style={{ paddingLeft: 8 + depth * 14 }}>
        {hasKids ? (
          <button type="button" onClick={() => setOpen(!open)} className="p-0.5 text-fg-faint hover:text-fg">{open ? <ChevronDown className="w-3.5 h-3.5"/> : <ChevronRight className="w-3.5 h-3.5"/>}</button>
        ) : <span className="w-4" />}
        <Folder className="w-4 h-4 text-fg-faint shrink-0" />
        <span className="flex-1 text-small text-fg truncate" title={node.path}>{node.name}</span>
        {node.size != null && <span className="text-caption text-fg-muted tabular">{formatBytes(node.size)}</span>}
      </div>
      {open && hasKids && <div>{kids.slice(0, 50).map((c) => <Row key={c.path} node={c} depth={depth + 1} />)}</div>}
    </div>
  );
};
export const FolderTree: React.FC<{ folders: FolderInfo[]; root: string }> = ({ folders, root }) => {
  const { t } = useI18n();
  const tree = useMemo(() => buildTree(folders, root), [folders, root]);
  const kids = Array.from(tree.children.values()).sort((a,b)=>(b.size||0)-(a.size||0));
  if (!kids.length) return <p className="text-small text-fg-muted">{t('tree.empty')}</p>;
  return <div className="text-small">{kids.map((c) => <Row key={c.path} node={c} depth={0} />)}</div>;
};
