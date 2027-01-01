import copy from '../../shared/v2/h3-image-copy.json' with { type: 'json' };
import { h3ImageBinding, prefersH3Image } from '../../shared/v2/h3-image.ts';
import { canvasVideoBinding, fl, ref } from '../v2/video-binding.ts';
import type { AgentApproval } from '../../shared/agent-types.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ProviderService } from '../providers/store.ts';
import { MissingProviderCredentialsError, ModelUnavailableError } from '../providers/errors.ts';
import { quoteModelGenerationCostUsd, resolveModelAlias } from '../../shared/model-presets.ts';
import { applyNodeOverrides } from '../../shared/node-validation.ts';
import type { AccountStatus, CanvasDocument, CanvasNode, ModelDescriptor } from '../../shared/types.ts';

// Keep the snapshot server-side. The account scope rotates on credential or workspace changes.
export function chargeScope(account: AccountStatus) {
  return JSON.stringify([account.signedIn, account.userId, account.workspaceId, account.activeWorkspace?.workspaceId ?? null, account.accountScope]);
}

type RequiredProviders = Partial<Record<'image' | 'video' | 'audio', string>>;

function spec({ id, type, data }: Pick<CanvasNode, 'id' | 'type' | 'data'>, providers: RequiredProviders) {
  const required = type === 'image' || type === 'video' || type === 'audio' ? providers[type] : undefined;
  const provider = required === 'opendesign' ? 'opendesign-account' : required ?? data.providerId;
  return {
    id, type, provider, model: data.model, mode: data.mode,
    passthrough: type === 'editor' || (type === 'text' && !data.model && data.mode?.toLowerCase() !== 'llm') ||
      (type === 'script' && data.mode?.toLowerCase() === 'manual' && !!data.scriptShots?.length),
    durationSec: data.durationSec ?? (type === 'video' ? 5 : undefined),
    resolution: data.resolution ?? (type === 'video' ? '720p' : undefined),
    aspectRatio: data.aspectRatio, audio: data.generateAudio ?? false, outscale: data.outscale,
    width: data.width, height: data.height, fps: data.fps, count: data.count ?? 1,
  };
}

function localExecution(node: ReturnType<typeof spec>) {
  if (node.passthrough) return true;
  if (node.provider !== h3ImageBinding.providerId) return false;
  return (node.type === 'video' && (node.model === ref || node.model === fl)) ||
    (node.type === 'image' && node.model === h3ImageBinding.model && node.mode !== 'upscale');
}

export function chargeSnapshot(
  account: AccountStatus, canvas: CanvasDocument, tool: string, args: Record<string, unknown>, providers: RequiredProviders, h3Only = false,
) {
  const ids = tool === 'opentv_run_node' ? [args.nodeId]
    : tool === 'opentv_run_workflow' ? args.nodeIds : [];
  const nodes = canvas.nodes.filter(node => tool !== 'opentv_extract_entities' &&
    (!Array.isArray(ids) || !ids.length || ids.includes(node.id)))
    .map(node => {
      const effective = applyNodeOverrides(node, tool === 'opentv_run_node'
        ? args.overrides as Record<string, unknown> | undefined : undefined);
      const settings = spec(effective, providers);
      if (h3Only && effective.type === 'image' && prefersH3Image(settings.model, settings.provider, settings.mode)) {
        return { ...settings, provider: h3ImageBinding.providerId, model: h3ImageBinding.model };
      }
      if (h3Only && effective.type === 'video') {
        const { providerId, model } = canvasVideoBinding(effective, canvas.edges);
        return { ...settings, provider: providerId, model };
      }
      return settings;
    });
  // A BYOK-only approval must never authorize a fallback to OpenDesign.
  const usesAccount = !nodes.length || nodes.some(node =>
    node.type !== 'editor' && (!node.provider || node.provider === 'opendesign-account' || node.provider === 'opendesign'));
  const localOnly = nodes.length > 0 && nodes.every(node =>
    h3Only ? localExecution(node) : node.type === 'editor');
  return { tool, localOnly, exempt: h3Only && localOnly, scope: usesAccount ? chargeScope(account) : null, canvasId: canvas.id, nodes };
}

export type ChargeSnapshot = ReturnType<typeof chargeSnapshot>;

export async function resolveCharge(
  service: ProviderService, account: AccountStatus, canvas: CanvasDocument, tool: string,
  args: Record<string, unknown>, providers: RequiredProviders, extractionModel?: string,
) {
  const snapshot = chargeSnapshot(account, canvas, tool, args, providers, !!service.h3Video);
  if (!service.h3Video || snapshot.localOnly) return snapshot;
  if (tool === 'opentv_extract_entities') {
    const model = typeof args.model === 'string' ? resolveModelAlias(args.model) : undefined;
    snapshot.nodes.push(spec({ id: tool, type: 'text', data: {
      label: tool, nodeType: 'text', status: 'idle', mode: 'llm', model: extractionModel || model,
      providerId: extractionModel ? 'openrouter' : undefined,
    } }, providers));
  }
  const exempt = await Promise.all(snapshot.nodes.map(async node => {
    if (localExecution(node)) return true;
    const modality = node.type === 'image' || node.type === 'audio' ? node.type : 'text';
    if (modality !== 'text' && node.provider && node.model && node.model !== 'default') return false;
    if (node.type === 'stage3d' || node.type === 'video') return false;
    try {
      const preferred = modality === 'text' && !node.model && !node.provider
        ? (await service.getUserSettings()).defaultModels?.text : undefined;
      const { provider, model } = await service.resolveModel(node.model || preferred, modality, node.provider, undefined,
        { mode: node.mode }).catch(error => {
        if (preferred && error instanceof ModelUnavailableError) return service.resolveModel(undefined, 'text');
        throw error;
      });
      node.provider = provider.id;
      node.model = model.id;
      return modality === 'text' && provider.id === 'openrouter' && model.modality === 'text';
    } catch (error) {
      // Unavailable bindings still need approval. Execution will surface the provider error.
      if (error instanceof MissingProviderCredentialsError || error instanceof ModelUnavailableError) return false;
      throw error;
    }
  }));
  snapshot.exempt = exempt.length > 0 && exempt.every(Boolean);
  if (snapshot.exempt) snapshot.scope = null;
  return snapshot;
}

export function chargeDetail(snapshot: ChargeSnapshot, models: ModelDescriptor[]) {
  const videoAudio: NonNullable<AgentApproval['charge']>['videoAudio'] = [];
  const description = snapshot.nodes.map(node => {
    const model = models.find(m => m.id === node.model && (!node.provider || m.providerId === node.provider));
    if (node.type === 'video') videoAudio.push({
      id: node.id, enabled: node.audio,
      ...(model?.providerKind === 'opendesign-account' && model.priceUnit === '1m-tokens' && { unknownCost: true }),
    });
    const cost = model && (node.type === 'video' || node.type === 'image')
      ? quoteModelGenerationCostUsd(model, { durationSec: node.durationSec, resolution: node.resolution, count: Number(node.count) })
      : undefined;
    return [node.id, node.provider, node.model || node.type, node.mode, node.durationSec && node.durationSec + 's',
      node.resolution, node.aspectRatio, node.width && node.width + 'px W', node.height && node.height + 'px H',
      node.fps && node.fps + ' fps', node.outscale && node.outscale + '×', '×' + node.count,
      node.model === h3ImageBinding.model && node.provider === h3ImageBinding.providerId ? copy.cost : cost !== undefined && '≈ $' + cost].filter(Boolean).join(' · ');
  }).join('\n');
  return { description, videoAudio };
}

// Carries only the current tool's approval through the write queue and nested workflow calls.
export const activeCharge = new AsyncLocalStorage<ChargeSnapshot>();

export function checkChargeAccount(account: AccountStatus | undefined, workspaceId: string | undefined) {
  const approved = activeCharge.getStore();
  if (approved && (!account?.signedIn || approved.scope !== chargeScope(account) ||
      account.activeWorkspace?.workspaceId !== workspaceId)) {
    throw new MissingProviderCredentialsError('Billing workspace changed or unavailable. Confirm again. 扣费工作区已变更或不可用，请重新确认。');
  }
}

export function withOriginalSettings(canvas: CanvasDocument, original: CanvasDocument, approved: ChargeSnapshot) {
  const ids = new Set(approved.nodes.map(node => node.id));
  const nodes = canvas.nodes.map(node => {
    const prior = ids.has(node.id) && original.nodes.find(item => item.id === node.id);
    if (!prior) return node;
    const data = { ...node.data };
    for (const key of ['model', 'providerId', 'mode', 'durationSec', 'resolution', 'aspectRatio',
      'generateAudio', 'outscale', 'width', 'height', 'fps', 'count']) {
      if (key in prior.data) data[key] = prior.data[key];
      else delete data[key];
    }
    return { ...node, data };
  });
  return { ...canvas, nodes };
}
