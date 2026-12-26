import { h3Provider, routeVideos } from '../../shared/h3-routing.ts';
import type { AgentApproval } from '../../shared/agent-types.ts';
import { referenceProtocol } from '../../shared/video-references.ts';
import { reviewModel } from '../../shared/run-review.ts';
import type { CanvasNode, ModelDescriptor } from '../../shared/types.ts';
import { CanvasRevisionConflictError, computeCanvasRevision } from '../projects/store.ts';
import { chargeDetail, chargeSnapshot, withOriginalSettings, type ChargeSnapshot } from './charge.ts';
import type { Production } from './production.ts';
import { storyboardNode, storyboardPlan } from '../../shared/storyboard-plan.ts';
import { parseWorkflowScope } from '../../shared/workflow-scope.ts';
import type { CanvasDocument } from '../../shared/types.ts';
import { collectConsumedNodeMediaRefs, NodeValidationError } from '../../shared/node-validation.ts';
import { singleProjectInputs } from '../projects/source-access.ts';
import type { ProjectStore } from '../projects/store.ts';
import type { ProviderService } from '../providers/store.ts';
import { bindExecutionProvider } from '../workflows/execution-provider.ts';
import { captureRunInputs, fingerprint, confirmRun, reviewRun } from '../workflows/run-review.ts';
import type { TurnGuard } from './turn-guard.ts';

export type AgentReview = Awaited<ReturnType<typeof agentReview>>;

export async function agentReview(store: ProjectStore, service: ProviderService, canvas: CanvasDocument,
  guard: TurnGuard, tool: string, args: Record<string, unknown>) {
  const { projectId, requiredProviderIds, production } = guard.binding;
  const scope = parseWorkflowScope(tool === 'opentv_run_node' ? { nodeIds: [args.nodeId] } : args);
  const preferH3 = (await service.getUserSettings?.())?.preferRunPodH3;
  if (preferH3) canvas = routeVideos(canvas, 'nodeIds' in scope ? scope.nodeIds : undefined);
  const selected = canvas.nodes.filter(n => 'all' in scope || scope.nodeIds.includes(n.id));
  if (!production && !selected.some(n => n.type === 'video')) return;
  const models = await service.listModels({ refresh: true });
  if (!production && !selected.some(n => {
    if (n.type !== 'video') return false;
    const bound = bindExecutionProvider(storyboardNode(canvas, n), { requiredProviderIds }).node;
    return bound.data.loras?.some(s => s.enabled) || bound.data.model === 'local/minimax-h3-ref2va' || referenceProtocol(reviewModel(bound, models)?.compatible?.protocol);
  })) return;
  const fingerprints = new Map<string, string>();
  const review = await reviewRun(store, projectId, canvas.id, scope, canvas.revision!, models, singleProjectInputs(projectId), service,
    { requiredProviderIds, preferH3, regenerate: !production && tool === 'opentv_run_node', fingerprints });
  const references = [];
  const nodes = [];
  for (const row of review.rows) {
    const original = canvas.nodes.find(n => n.id === row.id)!;
    const node = storyboardNode(canvas, original);
    const bound = bindExecutionProvider(node, { requiredProviderIds }).node;
    if (production && node.type === 'text' && !node.data.model && (node.data.prompt?.trim() || node.data.outputText)) continue;
    if (production && node.data.scriptShots?.length && (node.type === 'director' || node.type === 'script')) continue;
    if (row.state === 'reuse' || (production && node.data.status === 'completed' && !node.data.stale &&
        (node.type === 'editor' || node.type === 'audio' || node.data.outputText))) continue;
    if (row.state === 'blocked' || row.state === 'confirm' && !row.references) {
      throw new NodeValidationError('Review the model settings or replacement order on the canvas.');
    }
    const ref = row.references;
    if (ref) references.push([row.id, node.data.model, ref.channel, ref.host,
      'images × ' + ref.images, 'videos × ' + ref.videos, 'audio × ' + ref.audio].join(' · '));
    nodes.push(bound);
  }
  return { fingerprints, signature: review.signature, review, models, nodes, description: references.join('\n') };
}

export async function checkedRun(store: ProjectStore, service: ProviderService, guard: TurnGuard,
  tool: string, args: Record<string, unknown>, prior: NonNullable<AgentReview>) {
  const { projectId, canvasId } = guard.binding;
  const canvas = await store.getCanvas(projectId, canvasId);
  const current = await agentReview(store, service, canvas, guard, tool, args);
  if (!current || current.signature !== prior.signature) throw new NodeValidationError('The inputs or destination changed. Review again.');
  const segments = new Map<string, number>();
  for (const node of current.nodes) {
    const plan = storyboardPlan(canvas, node);
    if (plan?.local && plan.segments.length > 1) segments.set(node.id, plan.segments.length);
  }
  const project = await store.getProject(projectId);
  const mediaInputs = new Set<string>();
  if (guard.binding.production) {
    const planned = new Set(current.nodes.map(node => node.id));
    for (const node of current.nodes) {
      if (collectConsumedNodeMediaRefs(canvas, node, { entities: project.entities }).length ||
          canvas.edges.some(e => e.target === node.id && planned.has(e.source) &&
            canvas.nodes.some(n => n.id === e.source && ['image', 'video', 'audio', 'editor'].includes(n.type)))) {
        mediaInputs.add(node.id);
      }
    }
  }
  const referenceReviews = current.description ? confirmRun(current.review,
    { signature: prior.signature, selections: {} }, canvas, current.models, project).referenceReviews : undefined;
  const verifyInputs = async (live: CanvasDocument, node: CanvasNode) => {
    const expected = current.fingerprints.get(node.id);
    if (!expected) return;
    const actual = await captureRunInputs(store, await store.getProject(projectId), live, node,
      singleProjectInputs(projectId), undefined, reviewModel(node, current.models));
    if (fingerprint(actual) !== expected) throw new NodeValidationError('References changed. Review the generated inputs before continuing.');
  };
  return { referenceReviews, nodes: current.nodes, segments, mediaInputs, verifyInputs };
}

export async function authorizeRun(store: ProjectStore, service: ProviderService, production: Production,
  turnCanvas: CanvasDocument, guard: TurnGuard, tool: string, args: Record<string, unknown>, explicit: boolean, turnScope: string,
  promptModels: () => Promise<ModelDescriptor[]>, hasGrant: (token: string) => boolean | undefined, addGrant: (token: string) => void,
  ask: (detail: string, charge: AgentApproval['charge'], remember?: () => void) => Promise<boolean>, detail: string,
): Promise<ChargeSnapshot | undefined> {
  const projectId = guard.binding.projectId;
  const providers = guard.binding.requiredProviderIds;
  const read = async () => {
    const account = await service.getAccountStatus(true);
    let canvas = await store.getCanvas(projectId, turnCanvas.id);
    if ((await service.getUserSettings?.())?.preferRunPodH3) {
      providers.video = h3Provider;
      if (args.overrides && Object.keys(args.overrides).length && canvas.nodes.some(n => n.type === 'video' && n.id === args.nodeId)) {
        throw new NodeValidationError('Save the H3 settings before running.');
      }
      const ids = tool === 'opentv_run_node' ? [String(args.nodeId)] : Array.isArray(args.nodeIds) ? args.nodeIds.map(String) : undefined;
      canvas = routeVideos(canvas, ids);
    }
    return { account, canvas, snapshot: chargeSnapshot(account, canvas, tool, args, providers) };
  };
  let current = await read();
  const original = current.canvas;
  const grant = guard.binding.production;
  const run = tool === 'opentv_run_node' || tool === 'opentv_run_workflow';
  const projectRun = async (canvas: CanvasDocument) => {
    if (!run || guard.binding.mode !== 'auto') return;
    const result = await agentReview(store, service, canvas, guard, tool, args).catch(error => {
      if (grant) production.pause(projectId, 'review');
      throw error;
    });
    if (!result || (!grant && !result.description)) return;
    if (args.overrides && Object.keys(args.overrides).length || args.autoCreateWorkflow) {
      throw new NodeValidationError('Save the node settings before review.');
    }
    return result;
  };
  const prepare = (approved: ChargeSnapshot, review: NonNullable<AgentReview>) => {
    approved.prepareRun = async actual => {
      if (actual.overrides && Object.keys(actual.overrides).length || actual.autoCreateWorkflow) {
        throw new NodeValidationError('Review the node settings again.');
      }
      const { nodes, referenceReviews, segments, mediaInputs, verifyInputs } = await checkedRun(store, service, guard, tool, actual, review);
      if (grant && nodes.length) {
        await production.checkPending(await store.getProject(projectId), original.id, nodes);
        approved.production = await production.reserve(service, projectId, original.id, nodes, grant,
          tool === 'opentv_run_node' ? 'node' : 'workflow', segments, mediaInputs);
        approved.afterRun = async () => {
          const latest = await store.getCanvas(projectId, original.id);
          const ran = latest.nodes.filter(n => nodes.some(item => item.id === n.id));
          await production.checkPending(await store.getProject(projectId), original.id, ran);
          if (ran.some(n => n.data.status !== 'completed') && !production.summary(projectId).pause) {
            production.pause(projectId, 'review');
          }
        };
      }
      return { referenceReviews, nodeIds: nodes.map(n => n.id), verifyInputs };
    };
    return approved;
  };
  let review = await projectRun(original);
  if (grant && review) return prepare(current.snapshot, review);
  // Keep a local editor grant separate from paid BYOK tools and other providers.
  const grantKey = ({ scope, nodes }: ChargeSnapshot) => JSON.stringify([
    tool, scope ?? [...new Set(nodes.filter(node => node.type !== 'editor').map(node => node.provider))].sort(),
  ]);
  const sameTurn = current.snapshot.scope === null || turnScope === current.snapshot.scope;
  if (!review && sameTurn && hasGrant(grantKey(current.snapshot))) return current.snapshot;
  if (!review && sameTurn && explicit && JSON.stringify(current.snapshot) ===
      JSON.stringify(chargeSnapshot(current.account, turnCanvas, tool, { ...args, overrides: undefined }, providers))) return current.snapshot;

  let changed = !sameTurn || explicit;
  while (true) {
    const { account, snapshot, canvas } = current;
    const workspaceId = snapshot.scope ? account.activeWorkspace?.workspaceId : undefined;
    const workspace = workspaceId && account.workspaceName ? account.workspaceName + ' (' + workspaceId + ')' : workspaceId;
    const localOnly = snapshot.nodes.length > 0 && snapshot.nodes.every(node => node.type === 'editor');
    const { description: settings, videoAudio } = chargeDetail(snapshot, await promptModels());
    const description = review ? [settings, review.description].join('\n') : settings || detail;
    let remember = false;
    const workflow = tool === 'opentv_run_workflow';
    if (!await ask(workflow ? detail : description,
      { workspace, changed, videoAudio, localOnly, ...((workflow || review) && { settings: description }) }, review ? undefined : () => { remember = true; })) return;
    current = await read();
    const latest = await projectRun(current.canvas);
    if (JSON.stringify(current.snapshot) !== JSON.stringify(snapshot) || latest?.signature !== review?.signature) {
      review = latest;
      changed = true;
      continue;
    }
    // A fresh approval may cover a settings-only edit or transient background status drift.
    // Never accept concurrent prompt, graph or other edits as a new baseline for the turn.
    if (current.canvas.revision !== guard.binding.revision && !guard.acceptTransientDrift(current.canvas)) {
      if (!changed || original.revision !== guard.binding.revision ||
          !current.canvas.revision || canvas.revision !== current.canvas.revision ||
          computeCanvasRevision(withOriginalSettings(current.canvas, original, snapshot)) !== original.revision) {
        throw new CanvasRevisionConflictError(guard.binding.revision, current.canvas.revision ?? '');
      }
      guard.binding.revision = current.canvas.revision;
    }
    if (review) {
      await guard.checkLogin?.();
      return prepare(snapshot, review);
    }
    if (remember) await guard.checkLogin?.();
    if (remember) addGrant(grantKey(snapshot));
    return snapshot;
  }
}
