import { canvasButton, canvasField, ImeSafeTextarea } from '../CanvasField';
import { Rating } from '../AdultDirectorControls';
import { useI18n } from '@/store/useI18n';
import React, { useMemo, useState } from 'react';
import type { NodeProps } from '@xyflow/react';
import RiFileTextLine from 'open-design-ui/icons/file-text-line';
import { Button } from 'open-design-ui/button';
import type { AssetRef, CanvasNode, CanvasNodeData } from '@shared/types';
import { api } from '@/api/client';
import { useAppStore } from '@/store/useAppStore';
import { NodeFrame } from './NodeFrame';

export const DirectorNode: React.FC<NodeProps> = ({ id, data, selected }) => {
  const t = useI18n().canvasAdult;
  const nodeData = data as CanvasNodeData;
  const locale = useAppStore((s) => s.locale);
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const project = useAppStore((s) => s.getActiveProject());
  const canvas = useAppStore((s) => s.getActiveCanvas());
  const runNode = useAppStore((s) => s.runNode);
  const updateNode = useAppStore((s) => s.updateNode);
  const extractEntities = useAppStore((s) => s.extractEntities);
  const [extracting, setExtracting] = useState(false);
  const isZh = locale === 'zh-CN';

  const isRunning = nodeData.status === 'running' || nodeData.status === 'queued';
  const shotCount = nodeData.scriptShots?.length ?? 0;
  const entities = project?.entities ?? [];
  const active = entities.map(e => e.id).filter(entityId => nodeData.selectedEntityIds?.includes(entityId));

  const { upstreamText, upstreamRefImages } = useMemo(() => {
    if (!canvas) {
      return {
        upstreamText: '',
        upstreamRefImages: [] as Array<{ nodeId: string; label: string; url: string }>,
      };
    }
    const byId = new Map<string, CanvasNode>(canvas.nodes.map((n) => [n.id, n]));
    const incoming = canvas.edges
      .filter((e) => e.target === id)
      .map((e) => byId.get(e.source))
      .filter((n): n is CanvasNode => Boolean(n));

    const textParts: string[] = [];
    const seenText = new Set<string>();
    const refImages: Array<{ nodeId: string; label: string; url: string }> = [];
    const seenImgs = new Set<string>();

    for (const up of incoming) {
      if ((up.type === 'text' || up.type === 'script' || up.type === 'director') && !seenText.has(up.id)) {
        seenText.add(up.id);
        const txt = (up.data.outputText || up.data.prompt || '').trim();
        if (txt) textParts.push(txt);
      }
      if ((up.type === 'image' || up.type === 'stage3d') && !seenImgs.has(up.id)) {
        const asset: AssetRef | undefined =
          up.data.outputAssets?.find((a) => a.kind === 'image') ??
          up.data.inputAssets?.find((a) => a.kind === 'image');
        if (asset) {
          seenImgs.add(up.id);
          refImages.push({
            nodeId: up.id,
            label: up.data.label || asset.name,
            url: api.getAssetFileUrl(activeProjectId, asset),
          });
        }
      }
    }

    return { upstreamText: textParts.join('\n\n'), upstreamRefImages: refImages };
  }, [canvas, id, activeProjectId]);

  const handleExtract = async () => {
    const sourceText = nodeData.prompt?.trim() || nodeData.outputText?.trim() || upstreamText;
    if (!sourceText || extracting) return;
    setExtracting(true);
    try {
      await extractEntities({ text: sourceText, createCharacterNodes: true });
    } finally {
      setExtracting(false);
    }
  };

  return (
    <NodeFrame
      id={id}
      nodeType="director"
      data={nodeData}
      selected={selected}
      wide
      eyebrowRight={nodeData.contentRating === 'adult' ? t.director : shotCount > 0 ? (isZh ? `${shotCount} 镜` : `${shotCount} shots`) : undefined}
    >
      <Rating id={id} data={nodeData} />
      <ImeSafeTextarea
        className="otv-node-clean-textarea otv-director-prompt"
        rows={3}
        value={nodeData.prompt ?? ''}
        onCommit={text => updateNode(id, { prompt: text })}
        placeholder={
          isZh
            ? '输入故事创意或剧本大纲，自动拆解分镜…'
            : 'Describe your story premise to break down shots…'
        }
      />

      <label className="nodrag" style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--od-space-6)', fontSize: 'var(--od-text-xs)', cursor: 'pointer' }}>
        <input {...canvasField()}
          type="checkbox"
          checked={nodeData.autoCreateWorkflow !== false}
          onChange={(e) => updateNode(id, { autoCreateWorkflow: e.target.checked })}
        />
        <span className="otv-muted">{isZh ? '自动搭建分镜工作流，保留已有分支' : 'Build shot workflow and keep existing branches'}</span>
      </label>

      {(upstreamText || upstreamRefImages.length > 0) && (
        <div className="otv-node-inputs-strip nodrag">
          {upstreamText && (
            <span className="otv-node-input-chip" title={upstreamText}>
              <RiFileTextLine size={11} aria-hidden="true" />
              <span>{isZh ? '已接入剧本/文本' : 'Text Brief'}</span>
            </span>
          )}
          {upstreamRefImages.map((img) => (
            <span key={img.nodeId} className="otv-node-input-chip" title={img.label}>
              {img.url && <img src={img.url} alt={img.label} className="otv-node-input-thumb" />}
              <span>{img.label}</span>
            </span>
          ))}
        </div>
      )}

      {entities.length > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-6)', flexWrap: 'wrap' }}>
          {entities.map(ent => (
            <Button key={ent.id} variant="plain" size="xs" type="button" {...canvasButton}
              className={canvasButton.className + ' otv-node-entity-tag'}
              title={t.toggleEntity} aria-pressed={active.includes(ent.id)}
              onClick={() => updateNode(id, {
                selectedEntityIds: active.includes(ent.id) ? active.filter(key => key !== ent.id) : [...active, ent.id],
              })}>
              {active.includes(ent.id) && <span aria-hidden="true">✓ </span>}{ent.name}
            </Button>
          ))}
        </div>
      )}

      <div className="otv-node-footer-actions nodrag">
        <Button
          type="button"
          variant="primary"
          size="sm"
          loading={isRunning}
          onClick={() => void runNode(id, { autoCreateWorkflow: nodeData.autoCreateWorkflow !== false })}
          style={{ flex: '1 1 0', height: 32, fontSize: 'var(--od-text-sm)' }}
        >
          <span>{isZh ? '拆解分镜工作流' : 'Build Workflow'}</span>
        </Button>

        <Button
          type="button"
          variant="secondary"
          size="sm"
          loading={extracting}
          disabled={!nodeData.prompt?.trim() && !nodeData.outputText?.trim() && !upstreamText}
          style={{ flex: '0 0 auto', height: 32, fontSize: 'var(--od-text-xs)' }}
          onClick={() => void handleExtract()}
          title={isZh ? '提取角色三视图与场景设定' : 'Extract characters & scenes'}
        >
          <span>{isZh ? '提取角色' : 'Characters'}</span>
        </Button>
      </div>
    </NodeFrame>
  );
};
