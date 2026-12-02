import React, { useMemo, useRef, useState } from 'react';

interface Props<T> { items: T[]; rowHeight: number; height?: number; renderRow: (item: T, index: number) => React.ReactNode; overscan?: number; }
export function VirtualList<T>({ items, rowHeight, height = 480, renderRow, overscan = 6 }: Props<T>) {
  const ref = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const total = items.length * rowHeight;
  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const end = Math.min(items.length, Math.ceil((scrollTop + height) / rowHeight) + overscan);
  const visible = useMemo(() => items.slice(start, end), [items, start, end]);
  return (
    <div ref={ref} style={{ height, overflowY: 'auto', position: 'relative' }} onScroll={(e) => setScrollTop((e.target as HTMLDivElement).scrollTop)}>
      <div style={{ height: total, position: 'relative' }}>
        {visible.map((item, i) => {
          const index = start + i;
          return <div key={index} style={{ position: 'absolute', top: index * rowHeight, left: 0, right: 0, height: rowHeight }}>{renderRow(item, index)}</div>;
        })}
      </div>
    </div>
  );
}
