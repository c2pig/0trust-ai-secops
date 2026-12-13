import React from 'react';
import { CodeProofBlock, InspectionDrawer, StatusBadge } from '@c2pig/lab-shell';

export interface ForensicItem {
  title: string;
  httpStatus: number;
  outcomeCode: string;
  subtitle?: string;
  sections: Array<{ title: string; value: unknown; language?: string }>;
}

/**
 * Right-docked slide-over inspection drawer (Clinical Security Workbench DS).
 * Opens from cited [evt-*] telemetry chips or read-only Control Plane rows.
 */
export const ForensicDrawer: React.FC<{ item: ForensicItem | null; onClose: () => void }> = ({ item, onClose }) => {
  return (
    <InspectionDrawer
      open={Boolean(item)}
      onClose={onClose}
      title={item?.title ?? ''}
      subtitle={item?.subtitle}
      badge={
        item ? (
          <StatusBadge tone={item.httpStatus < 400 ? 'allowed' : 'blocked'} mono>
            {item.httpStatus} {item.outcomeCode}
          </StatusBadge>
        ) : undefined
      }
    >
      {item?.sections.map((section) => (
        <CodeProofBlock
          key={section.title}
          title={section.title}
          language={section.language ?? 'json'}
          code={typeof section.value === 'string' ? section.value : JSON.stringify(section.value, null, 2)}
        />
      ))}
    </InspectionDrawer>
  );
};
