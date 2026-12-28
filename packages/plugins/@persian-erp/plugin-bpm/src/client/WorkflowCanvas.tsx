// The nodes of a NocoBase workflow version on the process page (STORY-097), in the order of the workflow's canvas:
// top to bottom, with the branches of a condition or a parallel node side by side, and the badges of each node.

import { Card, Typography } from 'antd';
import React from 'react';
import { BadgeTitles, StepBadges, StepCount } from './StepBadges';

export interface WorkflowNode {
  id: string;
  key: string;
  title: string | null;
  type: string;
  upstreamId: string | null;
  branchIndex: number | null;
}

interface Props {
  nodes: WorkflowNode[];
  steps: Record<string, StepCount>;
  selected: string | null;
  onSelect(stepId: string | null): void;
  titles: BadgeTitles;
}

/** The chain of nodes that starts after `upstreamId` (the start of the workflow when null), in `branchIndex`. */
export function chain(nodes: WorkflowNode[], upstreamId: string | null, branchIndex: number | null) {
  const result: WorkflowNode[] = [];
  const seen = new Set<string>();
  let node = nodes.find((n) => n.upstreamId === upstreamId && (n.branchIndex ?? null) === branchIndex);
  while (node && !seen.has(node.id)) {
    seen.add(node.id);
    result.push(node);
    const id = node.id;
    node = nodes.find((n) => n.upstreamId === id && (n.branchIndex ?? null) === null);
  }
  return result;
}

const Chain = ({ list, ...props }: Props & { list: WorkflowNode[] }) => (
  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
    {list.map((node) => {
      const branches = [
        ...new Set(
          props.nodes
            .filter((n) => n.upstreamId === node.id && n.branchIndex !== null && n.branchIndex !== undefined)
            .map((n) => n.branchIndex as number),
        ),
      ].sort((a, b) => a - b);
      const chosen = props.selected === node.key;
      return (
        <React.Fragment key={node.id}>
          <Card
            size="small"
            hoverable
            data-testid={`workflow-node-${node.key}`}
            onClick={() => props.onSelect(chosen ? null : node.key)}
            style={{ minWidth: 200, borderColor: chosen ? '#1677ff' : undefined, borderWidth: chosen ? 2 : 1 }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
              <Typography.Text strong>{node.title || node.type}</Typography.Text>
              <StepBadges count={props.steps[node.key]} titles={props.titles} />
            </div>
            {props.steps[node.key]?.averageMs !== null && props.steps[node.key]?.averageMs !== undefined && (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {props.titles.average(props.steps[node.key].averageMs as number)}
              </Typography.Text>
            )}
          </Card>
          {branches.length > 0 && (
            <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start' }}>
              {branches.map((index) => (
                <div
                  key={index}
                  style={{ borderInlineStart: '2px dashed #d9d9d9', paddingInlineStart: 8, minWidth: 120 }}
                >
                  <Chain {...props} list={chain(props.nodes, node.id, index)} />
                </div>
              ))}
            </div>
          )}
        </React.Fragment>
      );
    })}
  </div>
);

export const WorkflowCanvas = (props: Props) => (
  <div style={{ padding: 16, overflow: 'auto', border: '1px solid #f0f0f0' }}>
    <Chain {...props} list={chain(props.nodes, null, null)} />
  </div>
);
