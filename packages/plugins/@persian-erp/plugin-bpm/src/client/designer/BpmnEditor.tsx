// The BPMN editor of the process designer (STORY-103): bpmn-js with the properties panel of Camunda 8, the zeebe:
// extensions, token simulation and the Persian `translate` module. This file and the packages it imports are loaded
// only when the designer opens a model (a lazy import() in ProcessDesignerPage), so the rest of the app stays small.
//
// Right to left: the canvas stays left to right, as BPMN coordinates and the drawing tools need it; the labels on
// the diagram, the properties panel and the popup menus follow the page, right to left in Persian (designer.css). The bpmn.io logo stays on
// the canvas, as the bpmn.io license asks.

import 'bpmn-js/dist/assets/diagram-js.css';
import 'bpmn-js/dist/assets/bpmn-js.css';
import 'bpmn-js/dist/assets/bpmn-font/css/bpmn-embedded.css';
import '@bpmn-io/properties-panel/dist/assets/properties-panel.css';
import 'bpmn-js-token-simulation/assets/css/bpmn-js-token-simulation.css';
import './designer.css';

import BpmnModeler from 'bpmn-js/lib/Modeler';
import {
  BpmnPropertiesPanelModule,
  BpmnPropertiesProviderModule,
  ZeebePropertiesProviderModule,
} from 'bpmn-js-properties-panel';
import TokenSimulationModule from 'bpmn-js-token-simulation/lib/modeler';
// @ts-ignore no types
import ZeebeBehaviorsModule from 'camunda-bpmn-js-behaviors/lib/camunda-cloud';
import zeebeModdle from 'zeebe-bpmn-moddle/resources/zeebe.json';
import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { PropertiesPanel } from './PropertiesPanel';
import type { PanelApi } from './sources';
import { translateModule } from './translate';
import type { ModdleElement } from './zeebe';

export const ERROR_MARKER = 'bpm-lint-error';
export const WARNING_MARKER = 'bpm-lint-warning';
const FONT = 'Vazirmatn, Tahoma, Arial, sans-serif';

/** An element of the model as the designer's tabs list it. */
export interface ModelElement {
  id: string;
  name: string | null;
  type: string;
  /** The zeebe: extensions that the tabs show: the assignment of a user task, the type of a service task. */
  assignee: string | null;
  candidateGroups: string | null;
  userTask: boolean;
  formId: string | null;
  taskType: string | null;
  /** The ID of the default flow of a gateway, and how many flows go out of it. */
  defaultFlow: string | null;
  outgoing: number;
}

export interface EditorFinding {
  id: string | null;
  category: 'error' | 'warn';
}

export interface BpmnEditorHandle {
  /** The model as a BPMN file with its diagram, formatted. */
  getXml(): Promise<string>;
  /** Marks the elements of findings on the diagram; the earlier marks go. */
  mark(findings: EditorFinding[]): void;
  /** Selects an element and brings it into view. */
  select(id: string): void;
  /** Turns the token simulation on or off. */
  simulate(active: boolean): void;
  /** The tasks, events and gateways of the model, for the designer's tabs. */
  elements(): ModelElement[];
  /** Lets the canvas measure itself again, after it was hidden. */
  resized(): void;
  /** The model's bpmn:Definitions as bpmn-js holds them, for the checks of the properties panel (STORY-104). */
  definitions(): ModdleElement | null;
}

export interface BpmnEditorProps {
  xml: string;
  lang: string;
  /** NocoBase's API client, for the lists of the properties panel (STORY-104); without it only bpmn-js's panel shows. */
  api?: PanelApi;
  /** Called when the model changes after it was opened. */
  onChange?: () => void;
  /** Called when the file cannot be opened, with the error of bpmn-js. */
  onError?: (error: Error) => void;
  /** Called when the token simulation is turned on or off, also from its own button on the canvas. */
  onSimulate?: (active: boolean) => void;
  /** Called when the file is on the canvas and the editor can be used. */
  onReady?: () => void;
}

type Shape = { id: string; type: string; businessObject: any; outgoing?: unknown[] };

const extension = (bo: any, type: string) =>
  (bo?.extensionElements?.values || []).find((value: any) => value.$instanceOf?.(type)) || null;

const BpmnEditor = forwardRef<BpmnEditorHandle, BpmnEditorProps>(function BpmnEditor(
  { xml, lang, api, onChange, onError, onSimulate, onReady },
  ref,
) {
  // The element of the properties panel of STORY-104: the selected shape's, else the process's; revision redraws it
  // when the model changes under it (an undo, bpmn-js's own panel).
  const [selected, setSelected] = useState<{ element: ModdleElement | null; revision: number }>({
    element: null,
    revision: 0,
  });
  const canvasRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const modelerRef = useRef<any>(null);
  const marked = useRef<{ id: string; marker: string }[]>([]);
  const handlers = useRef({ onChange, onError, onSimulate, onReady });
  handlers.current = { onChange, onError, onSimulate, onReady };

  useEffect(() => {
    const modeler = new BpmnModeler({
      container: canvasRef.current,
      propertiesPanel: { parent: panelRef.current },
      textRenderer: { defaultStyle: { fontFamily: FONT }, externalStyle: { fontFamily: FONT } },
      additionalModules: [
        BpmnPropertiesPanelModule,
        BpmnPropertiesProviderModule,
        ZeebePropertiesProviderModule,
        ZeebeBehaviorsModule,
        TokenSimulationModule,
        translateModule(lang),
      ],
      moddleExtensions: { zeebe: zeebeModdle },
    });
    modelerRef.current = modeler;
    const eventBus = modeler.get('eventBus');
    eventBus.on('commandStack.changed', () => {
      handlers.current.onChange?.();
      setSelected((current) => ({ ...current, revision: current.revision + 1 }));
    });
    const root = () => modeler.get('canvas').getRootElement()?.businessObject ?? null;
    eventBus.on('selection.changed', (event: { newSelection: Shape[] }) =>
      setSelected((current) => ({
        element: event.newSelection.length === 1 ? event.newSelection[0].businessObject : root(),
        revision: current.revision + 1,
      })),
    );
    eventBus.on('import.done', () => setSelected((current) => ({ element: root(), revision: current.revision + 1 })));
    eventBus.on('tokenSimulation.toggleMode', (event: { active: boolean }) =>
      handlers.current.onSimulate?.(event.active),
    );
    return () => {
      modelerRef.current = null;
      modeler.destroy();
    };
    // One modeler for the life of the editor; a new model is imported below.
  }, [lang]);

  useEffect(() => {
    const modeler = modelerRef.current;
    if (!modeler) return;
    let current = true;
    modeler
      .importXML(xml)
      .then(() => {
        if (!current) return;
        // The whole diagram in view, a little smaller and to the right, so the palette on the left covers none of it.
        const canvas = modeler.get('canvas');
        canvas.zoom('fit-viewport', 'auto');
        const palette = canvasRef.current?.querySelector('.djs-palette') as HTMLElement | null;
        const zoom = canvas.zoom() * 0.85;
        canvas.zoom(zoom, 'auto');
        if (palette) canvas.scroll({ dx: palette.offsetWidth / 2, dy: 0 });
        handlers.current.onReady?.();
      })
      .catch((error: Error) => current && handlers.current.onError?.(error));
    return () => {
      current = false;
    };
  }, [xml, lang]);

  useImperativeHandle(
    ref,
    () => ({
      async getXml() {
        const { xml: saved } = await modelerRef.current.saveXML({ format: true });
        return saved as string;
      },
      mark(findings) {
        const canvas = modelerRef.current?.get('canvas');
        const registry = modelerRef.current?.get('elementRegistry');
        if (!canvas) return;
        for (const { id, marker } of marked.current) if (registry.get(id)) canvas.removeMarker(id, marker);
        marked.current = [];
        // One mark for each element: an error before a warning.
        const marks = new Map<string, string>();
        for (const finding of findings) {
          if (!finding.id || !registry.get(finding.id) || registry.get(finding.id).type === 'bpmn:Process') continue;
          if (finding.category === 'error' || !marks.has(finding.id)) {
            marks.set(finding.id, finding.category === 'error' ? ERROR_MARKER : WARNING_MARKER);
          }
        }
        for (const [id, marker] of marks) {
          canvas.addMarker(id, marker);
          marked.current.push({ id, marker });
        }
      },
      select(id) {
        const modeler = modelerRef.current;
        const element = modeler?.get('elementRegistry').get(id);
        if (!element) return;
        modeler.get('selection').select(element);
        if (element.type !== 'bpmn:Process') modeler.get('canvas').scrollToElement(element);
      },
      simulate(active) {
        const toggle = modelerRef.current?.get('toggleMode');
        if (toggle && toggle._active !== active) toggle.toggleMode(active);
      },
      elements() {
        const registry = modelerRef.current?.get('elementRegistry');
        if (!registry) return [];
        return (registry.getAll() as Shape[])
          .filter((element) => /^bpmn:(.*Task|.*Gateway|.*Event)$/.test(element.type) && element.type !== 'bpmn:Label')
          .map((element) => {
            const bo = element.businessObject;
            const assignment = extension(bo, 'zeebe:AssignmentDefinition');
            return {
              id: element.id,
              name: bo.name || null,
              type: element.type,
              assignee: assignment?.assignee || null,
              candidateGroups: assignment?.candidateGroups || null,
              userTask: !!extension(bo, 'zeebe:UserTask'),
              formId:
                extension(bo, 'zeebe:FormDefinition')?.formId ||
                extension(bo, 'zeebe:FormDefinition')?.externalReference ||
                null,
              taskType: extension(bo, 'zeebe:TaskDefinition')?.type || null,
              defaultFlow: bo.default?.id || null,
              outgoing: (bo.outgoing || []).length,
            };
          });
      },
      resized() {
        modelerRef.current?.get('canvas').resized();
      },
      definitions() {
        return modelerRef.current?.getDefinitions() ?? null;
      },
    }),
    [],
  );

  return (
    <div className="bpm-designer-editor">
      <div className="bpm-designer-canvas" dir="ltr" ref={canvasRef} data-testid="bpmn-canvas" />
      <div className="bpm-designer-panel">
        {api && modelerRef.current && selected.element ? (
          <PropertiesPanel
            key={`${selected.element.id}-${selected.revision}`}
            api={api}
            moddle={modelerRef.current.get('moddle')}
            definitions={modelerRef.current.getDefinitions()}
            element={selected.element}
            onChange={(element) => {
              // The panel writes the model directly; bpmn-js redraws the shape and its own panel, and the designer
              // sees a change to save. These changes are not on bpmn-js's undo stack.
              const modeler = modelerRef.current;
              const shape = modeler?.get('elementRegistry').get(element.id);
              if (shape) modeler.get('eventBus').fire('elements.changed', { elements: [shape] });
              handlers.current.onChange?.();
            }}
          />
        ) : null}
        <div ref={panelRef} />
      </div>
    </div>
  );
});

export default BpmnEditor;
