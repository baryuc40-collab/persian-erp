import fs from 'fs';
import path from 'path';
import { parseDiagram, pathStates, workflowOrder } from '../bpmnDiagram';

// The diagram of the instance page (STORY-098), read from the layout of the purchase request model.

const xml = fs.readFileSync(path.resolve(__dirname, '../../../../../../../bpmn/purchase-request.bpmn'), 'utf8');

const run = (elementId: string, state: 'active' | 'completed' | 'terminated') => ({
  id: elementId,
  elementId,
  name: null,
  type: null,
  state,
  startedAt: null,
  endedAt: null,
});

describe('BPMN diagram of the instance page', () => {
  it('reads the shapes and flows of the model with their names', () => {
    const diagram = parseDiagram(xml);
    expect(diagram).not.toBeNull();
    expect(diagram.shapes.find((s) => s.id === 'approve')).toMatchObject({
      kind: 'task',
      name: 'تأیید مدیر',
      width: 100,
    });
    expect(diagram.shapes.find((s) => s.id === 'gw')).toMatchObject({ kind: 'gateway' });
    expect(diagram.shapes.find((s) => s.id === 'done')).toMatchObject({ kind: 'event', end: true });
    expect(diagram.edges.find((e) => e.id === 'yes')).toMatchObject({ source: 'gw', target: 'gwFinance', name: 'بله' });
    expect(diagram.box.width).toBeGreaterThan(0);
    expect(parseDiagram('not xml')).toBeNull();
    expect(parseDiagram(null)).toBeNull();
  });

  it('colours where the instance has been, where it is now, and the flows it took', () => {
    const diagram = parseDiagram(xml);
    const elements = [
      run('start', 'completed'),
      run('approve', 'completed'),
      run('gw', 'completed'),
      run('gwFinance', 'completed'),
      run('approveFinance', 'active'),
    ];
    // Camunda 8 names the flows.
    const given = pathStates(diagram, elements, ['f1', 'f2', 'yes', 'needsFinance']);
    expect(given.states.get('approve')).toBe('done');
    expect(given.states.get('approveFinance')).toBe('current');
    expect(given.states.get('order')).toBeUndefined();
    expect([...given.taken]).toEqual(['f1', 'f2', 'yes', 'needsFinance']);
    // Operaton does not: a flow from a step done to a step reached counts as taken.
    const inferred = pathStates(diagram, elements, null);
    expect([...inferred.taken].sort()).toEqual(['f1', 'f2', 'needsFinance', 'yes']);
    // A step that was stopped by a move is not done, and a run that waits wins over one that ended.
    const moved = pathStates(diagram, [run('approve', 'terminated'), run('approve', 'active')], []);
    expect(moved.states.get('approve')).toBe('current');
  });

  it('puts the nodes of a workflow in the order they run', () => {
    const nodes = [
      { id: 3, upstreamId: 1, downstreamId: null, branchIndex: 1 },
      { id: 2, upstreamId: 1, downstreamId: null, branchIndex: null },
      { id: 1, upstreamId: null, downstreamId: 2, branchIndex: null },
    ];
    expect(workflowOrder(nodes).map(({ node, depth }) => [node.id, depth])).toEqual([
      [1, 0],
      [3, 1],
      [2, 0],
    ]);
  });
});
