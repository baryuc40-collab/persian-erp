// The diagram of a BPMN process on the process page (STORY-097): bpmn-js's viewer (no editing), with the badges of
// each step as overlays and the chosen step marked. The canvas stays left to right, as BPMN tools draw it; only the
// labels are right to left (EPIC-021, risks). The bpmn.io mark stays on the canvas, as bpmn-js's license asks.

import NavigatedViewer from 'bpmn-js/lib/NavigatedViewer';
import 'bpmn-js/dist/assets/bpmn-js.css';
import 'bpmn-js/dist/assets/diagram-js.css';
import React, { useEffect, useRef, useState } from 'react';
import { BADGE_COLORS, StepCount, badgeTitle } from './StepBadges';

type Viewer = InstanceType<typeof NavigatedViewer>;
type Element = { id: string; type: string; waypoints?: unknown };

export interface BpmnDiagramProps {
  xml: string;
  steps: Record<string, StepCount>;
  selected: string | null;
  onSelect(stepId: string | null): void;
  /** The titles of the badges and of the average time, in the user's language. */
  titles: { active: string; late: string; incidents: string; average(ms: number): string };
  onError?(message: string): void;
}

const STYLE = `
.bpm-diagram .djs-container text, .bpm-diagram .djs-container tspan { direction: rtl; text-anchor: end; }
.bpm-diagram .bpm-selected .djs-visual > :first-child { stroke: #1677ff !important; stroke-width: 3px !important; }
.bpm-diagram .bpm-badges { display: flex; gap: 2px; pointer-events: none; }
.bpm-diagram .bpm-badge { min-width: 18px; padding: 0 5px; border-radius: 9px; color: #fff; font: 600 12px/18px sans-serif;
  text-align: center; box-shadow: 0 0 0 1px #fff; pointer-events: auto; }
`;

/** Elements a person can wait at: not the process, a flow or a label. */
const isStep = (element: Element) =>
  !!element && !element.waypoints && !/^(bpmn:Process|bpmn:Collaboration|label)$/.test(element.type);

function badges(count: StepCount, titles: BpmnDiagramProps['titles']) {
  const box = document.createElement('div');
  box.className = 'bpm-badges';
  for (const kind of ['active', 'late', 'incidents'] as const) {
    if (!count[kind]) continue;
    const badge = document.createElement('span');
    badge.className = `bpm-badge bpm-badge-${kind}`;
    badge.style.background = BADGE_COLORS[kind];
    badge.textContent = String(count[kind]);
    badge.title = badgeTitle(kind, count, titles);
    badge.setAttribute('data-kind', kind);
    box.appendChild(badge);
  }
  return box;
}

export const BpmnDiagram = ({ xml, steps, selected, onSelect, titles, onError }: BpmnDiagramProps) => {
  const container = useRef<HTMLDivElement>(null);
  const viewer = useRef<Viewer | null>(null);
  const [loaded, setLoaded] = useState(0);
  const select = useRef(onSelect);
  select.current = onSelect;

  useEffect(() => {
    const instance = new NavigatedViewer({ container: container.current });
    viewer.current = instance;
    instance.on('element.click', (event: { element: Element }) =>
      select.current(isStep(event.element) ? event.element.id : null),
    );
    return () => {
      instance.destroy();
      viewer.current = null;
    };
  }, []);

  useEffect(() => {
    let current = true;
    viewer.current
      ?.importXML(xml)
      .then(() => {
        if (!current) return;
        const canvas = viewer.current.get('canvas') as any;
        canvas.zoom('fit-viewport', 'auto');
        // Room around the model for the badges on the top edge of its shapes.
        const box = canvas.viewbox();
        canvas.viewbox({ x: box.x - 30, y: box.y - 30, width: box.width + 60, height: box.height + 60 });
        setLoaded((n) => n + 1);
      })
      .catch((error: Error) => current && onError?.(error.message));
    return () => {
      current = false;
    };
  }, [xml, onError]);

  // The badges, on the top edge of each step's shape, clear of its icon and of the events on its bottom edge.
  useEffect(() => {
    if (!loaded || !viewer.current) return;
    const overlays = viewer.current.get('overlays') as any;
    const registry = viewer.current.get('elementRegistry') as any;
    overlays.remove({ type: 'bpm-count' });
    for (const [id, count] of Object.entries(steps)) {
      const element = registry.get(id);
      if (!element || !(count.active || count.late || count.incidents)) continue;
      overlays.add(id, 'bpm-count', { position: { top: -11, right: 8 }, html: badges(count, titles) });
    }
  }, [loaded, steps, titles]);

  useEffect(() => {
    if (!loaded || !viewer.current || !selected) return;
    const canvas = viewer.current.get('canvas') as any;
    if (!(viewer.current.get('elementRegistry') as any).get(selected)) return;
    canvas.addMarker(selected, 'bpm-selected');
    return () => canvas.removeMarker(selected, 'bpm-selected');
  }, [loaded, selected]);

  return (
    <div className="bpm-diagram" dir="ltr">
      <style>{STYLE}</style>
      <div ref={container} data-testid="bpmn-canvas" style={{ height: 420, border: '1px solid #f0f0f0' }} />
    </div>
  );
};

export default BpmnDiagram;
