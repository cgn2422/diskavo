import React, { useMemo, useState } from 'react';
import { Map, Info } from 'lucide-react';
import { ScanResult } from '../types';
import { formatBytes } from '../api';
import { Banner, Card, EmptyState, Page, PageHeader } from '../components/ui';
import { useI18n } from '../i18n';

interface Block { path: string; name: string; size: number; x:number; y:number; w:number; h:number; color:string; }
const palette = ['#5b6fe0','#e8893a','#7c8cf0','#c46a2a','#4a9fd4','#8a7cc8','#6b7280','#d4a24a'];

function layout(items: {name:string;path:string;size:number}[], x:number,y:number,w:number,h:number): Block[] {
  const out: Block[] = [];
  // simple slice-and-dice treemap
  const sorted = [...items].filter(i=>i.size>0).sort((a,b)=>b.size-a.size);
  function slice(arr: typeof sorted, rx:number,ry:number,rw:number,rh:number, horiz:boolean){
    if(arr.length===0) return; if(arr.length===1){ out.push({ ...arr[0], x:rx,y:ry,w:rw,h:rh, color: palette[out.length%palette.length] }); return; }
    const sum = arr.reduce((s,v)=>s+v.size,0);
    let acc=0, idx=0; for(;idx<arr.length-1;idx++){ acc+=arr[idx].size; if(acc/sum>=0.5) { idx++; break; } }
    const a = arr.slice(0,idx||1), b = arr.slice(idx||1);
    const sa = a.reduce((s,v)=>s+v.size,0);
    if(horiz){ const aw = rw*(sa/sum); slice(a,rx,ry,aw,rh,!horiz); slice(b,rx+aw,ry,rw-aw,rh,!horiz); }
    else { const ah = rh*(sa/sum); slice(a,rx,ry,rw,ah,!horiz); slice(b,rx,ry+ah,rw,rh-ah,!horiz); }
  }
  slice(sorted,x,y,w,h, w>h);
  return out;
}

export const StorageMapPage: React.FC<{ scan: ScanResult | null }> = ({ scan }) => {
  const { t } = useI18n();
  const [sel, setSel] = useState<Block | null>(null);
  const items = useMemo(() => (scan?.top_folders||[]).slice(0,24).map(f=>({name:f.name,path:f.path,size:f.size})), [scan]);
  const blocks = useMemo(() => layout(items, 0,0,1000,520), [items]);
  return (
    <Page>
      <PageHeader title={t('map.title')} description={t('map.desc')} />
      {!scan ? <Card><EmptyState icon={Map} title={t('map.needScan.title')} description={t('map.needScan.desc')} /></Card> : (
        <>
          <Banner tone="neutral" icon={Info}>{t('map.note')}</Banner>
          <Card padded={false}>
            <div className="p-4">
              <svg viewBox="0 0 1000 520" className="w-full h-auto rounded-md overflow-hidden bg-subtle">
                {blocks.map((b,i)=>(
                  <g key={i} onClick={()=>setSel(b)} className="cursor-pointer">
                    <rect x={b.x+1} y={b.y+1} width={Math.max(0,b.w-2)} height={Math.max(0,b.h-2)} fill={b.color} opacity={sel?.path===b.path?1:0.85} rx={4} />
                    {b.w>80 && b.h>28 && <text x={b.x+8} y={b.y+20} fontSize="13" fill="#fff" fontWeight="600">{b.name.slice(0,18)}</text>}
                    {b.w>80 && b.h>46 && <text x={b.x+8} y={b.y+38} fontSize="11" fill="rgba(255,255,255,0.9)">{formatBytes(b.size)}</text>}
                  </g>
                ))}
              </svg>
            </div>
          </Card>
          {sel && (
            <Card title={t('map.selected')}>
              <p className="text-small font-medium">{sel.name}</p>
              <p className="font-mono text-caption text-fg-faint break-all mt-1">{sel.path}</p>
              <p className="mt-2 text-small">{t('map.size')}: <strong className="tabular">{formatBytes(sel.size)}</strong></p>
            </Card>
          )}
        </>
      )}
    </Page>
  );
};
