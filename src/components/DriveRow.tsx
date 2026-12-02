import React from 'react';
import { HardDrive, Usb } from 'lucide-react';
import { DriveInfo } from '../types';
import { formatBytes } from '../api';
import { Button, UsageBar } from './ui';
import { useI18n } from '../i18n';

interface DriveRowProps {
  drive: DriveInfo;
  onScan: (path: string) => void;
  isScanning?: boolean;
}

/** A row in the drive list: identity, usage bar, free space and a scan action. */
export const DriveRow: React.FC<DriveRowProps> = ({ drive, onScan, isScanning }) => {
  const { t } = useI18n();
  const ratio = drive.total_bytes > 0 ? drive.used_bytes / drive.total_bytes : 0;
  const Icon = drive.is_removable ? Usb : HardDrive;

  return (
    <li className="flex items-center gap-4 px-5 py-3.5 border-b border-line last:border-0">
      <div className="w-9 h-9 rounded-md bg-subtle border border-line flex items-center justify-center shrink-0">
        <Icon className="w-[18px] h-[18px] text-fg-muted" aria-hidden />
      </div>

      <div className="w-44 min-w-0 shrink-0">
        <p className="text-body font-medium text-fg truncate">
          {drive.name && drive.name !== drive.mount_point ? drive.name : drive.is_removable ? t('drive.removable') : t('drive.local')}
        </p>
        <p className="text-caption text-fg-faint">
          {drive.mount_point} · {drive.file_system || '—'}
          {drive.is_removable && ` · ${t('drive.removableTag')}`}
        </p>
      </div>

      <div className="flex-1 min-w-0">
        <UsageBar value={ratio} label={`${drive.mount_point} ${t('drive.usage')}`} />
        <div className="mt-1.5 flex justify-between text-caption text-fg-muted tabular">
          <span>
            {formatBytes(drive.used_bytes)} / {formatBytes(drive.total_bytes)}
          </span>
          <span className={ratio >= 0.9 ? 'text-danger font-medium' : undefined}>{t('drive.free').replace('{size}', formatBytes(drive.available_bytes))}</span>
        </div>
      </div>

      <span className="w-12 text-right text-small font-medium text-fg tabular shrink-0">%{Math.round(ratio * 100)}</span>

      <Button size="sm" onClick={() => onScan(drive.mount_point)} disabled={isScanning}>
        {t('common.analyze')}
      </Button>
    </li>
  );
};
