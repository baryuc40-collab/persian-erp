// The badges of a step on the process page (STORY-097): blue for the instances waiting there, orange for those of
// them past their deadline, red for errors.

import React from 'react';

export interface StepCount {
  active: number;
  late: number;
  incidents: number;
  averageMs: number | null;
}

export const BADGE_COLORS = { active: '#1677ff', late: '#fa8c16', incidents: '#f5222d' } as const;

export type BadgeKind = keyof typeof BADGE_COLORS;

export interface BadgeTitles {
  active: string;
  late: string;
  incidents: string;
  average(ms: number): string;
}

/** The tooltip of a badge: what it counts, and the average time of the step on the blue one. */
export const badgeTitle = (kind: BadgeKind, count: StepCount, titles: BadgeTitles) =>
  kind === 'active' && count.averageMs !== null ? `${titles.active}\n${titles.average(count.averageMs)}` : titles[kind];

export const StepBadges = ({ count, titles }: { count: StepCount | undefined; titles: BadgeTitles }) => {
  if (!count) return null;
  return (
    <span style={{ display: 'inline-flex', gap: 2 }}>
      {(['active', 'late', 'incidents'] as const)
        .filter((kind) => count[kind])
        .map((kind) => (
          <span
            key={kind}
            data-kind={kind}
            title={badgeTitle(kind, count, titles)}
            style={{
              minWidth: 18,
              paddingInline: 5,
              borderRadius: 9,
              background: BADGE_COLORS[kind],
              color: '#fff',
              fontSize: 12,
              fontWeight: 600,
              lineHeight: '18px',
              textAlign: 'center',
            }}
          >
            {count[kind]}
          </span>
        ))}
    </span>
  );
};
