// The diagram of a BPMN process on the process page (STORY-097): bpmn-js's viewer (no editing), with the badges of
// each step as overlays and the chosen step marked. The canvas stays left to right, as BPMN tools draw it; only the
// labels are right to left (EPIC-021, risks). The bpmn.io mark stays on the canvas, as bpmn-js's license asks.

import NavigatedViewer from 'bpmn-js/lib/NavigatedViewer';
import 'bpmn-js/dist/assets/bpmn-js.css';
import 'bpmn-js/dist/assets/diagram-js.css';
import React, { useEffect, useRef, useState } from 'react';
import { DiagramElement, stepOf } from './bpmnElements';
import { BADGE_COLORS, BadgeTitles, StepCount, badgeTitle } from './StepBadges';

type Viewer = InstanceType<typeof NavigatedViewer>;

export interface BpmnDiagramProps {
  xml: string;
  steps: Record<string, StepCount>;
  selected: string | null;
  onSelect(stepId: string | null): void;
  /** The titles of the badges and of the average time, in the user's language. */
  titles: BadgeTitles;
  onError?(message: string): void;
}

const STYLE = `
.bpm-diagram .djs-container text, .bpm-diagram .djs-container tspan { direction: rtl; text-anchor: end; unicode-bidi: plaintext; }
.bpm-diagram .bpm-selected .djs-visual > :first-child { stroke: #1677ff !important; stroke-width: 3px !important; }
.bpm-diagram .bpm-badges { display: flex; gap: 2px; pointer-events: none; }
.bpm-diagram .bpm-badge { min-width: 18px; padding: 0 5px; border-radius: 9px; color: #fff; font: 600 12px/18px sans-serif;
  text-align: center; box-shadow: 0 0 0 1px #fff; pointer-events: auto; }
`;

function badges(count: StepCount, titles: BadgeTitles) {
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
  // The page's callbacks change on each of its renders; the viewer reads the latest ones.
  const select = useRef(onSelect);
  select.current = onSelect;
  const failed = useRef(onError);
  failed.current = onError;

  useEffect(() => {
    const instance = new NavigatedViewer({ container: container.current });
    viewer.current = instance;
    instance.on('element.click', (event: { element: DiagramElement }) => select.current(stepOf(event.element)));
    return () => {
      instance.destroy();
      viewer.current = null;
    };
  }, []);

  useEffect(() => {
    const instance = viewer.current;
    if (!instance) return;
    let current = true;
    instance
      .importXML(xml)
      .then(() => {
        if (!current) return;
        const canvas = instance.get('canvas') as any;
        canvas.zoom('fit-viewport', 'auto');
        // Room around the model for the badges on the top edge of its shapes.
        const box = canvas.viewbox();
        canvas.viewbox({ x: box.x - 30, y: box.y - 30, width: box.width + 60, height: box.height + 60 });
        setLoaded((n) => n + 1);
      })
      .catch((error: Error) => current && failed.current?.(error.message));
    return () => {
      current = false;
    };
  }, [xml]);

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
    const instance = viewer.current;
    if (!loaded || !instance || !selected) return;
    const canvas = instance.get('canvas') as any;
    const registry = instance.get('elementRegistry') as any;
    if (!registry.get(selected)) return;
    canvas.addMarker(selected, 'bpm-selected');
    return () => {
      // By now the viewer may be gone, or show another model without this step.
      if (viewer.current === instance && registry.get(selected)) canvas.removeMarker(selected, 'bpm-selected');
    };
  }, [loaded, selected]);

  return (
    <div className="bpm-diagram" dir="ltr">
      <style>{STYLE}</style>
      <div ref={container} data-testid="bpmn-canvas" style={{ height: 420, border: '1px solid #f0f0f0' }} />
    </div>
  );
};

export default BpmnDiagram;
