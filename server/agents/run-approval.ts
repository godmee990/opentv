import type { AgentApproval } from '../../shared/agent-types.ts';
import type { ModelDescriptor } from '../../shared/types.ts';
import { CanvasRevisionConflictError, computeCanvasRevision } from '../projects/store.ts';
import { chargeDetail, chargeSnapshot, withOriginalSettings, type ChargeSnapshot } from './charge.ts';
import type { Production } from './production.ts';
import { storyboardNode, storyboardPlan } from '../../shared/storyboard-plan.ts';
import { parseWorkflowScope } from '../../shared/workflow-scope.ts';
import type { CanvasDocument } from '../../shared/types.ts';
import { NodeValidationError } from '../../shared/node-validation.ts';
import { singleProjectInputs } from '../projects/source-access.ts';
import type { ProjectStore } from '../projects/store.ts';
import type { ProviderService } from '../providers/store.ts';
import { bindExecutionProvider } from '../workflows/execution-provider.ts';
import { confirmRun, reviewRun } from '../workflows/run-review.ts';
import type { TurnGuard } from './turn-guard.ts';

export type AgentReview = Awaited<ReturnType<typeof agentReview>>;

export async function agentReview(store: ProjectStore, service: ProviderService, canvas: CanvasDocument,
  guard: TurnGuard, tool: string, args: Record<string, unknown>) {
  const { projectId, requiredProviderIds, production } = guard.binding;
  const scope = parseWorkflowScope(tool === 'opentv_run_node' ? { nodeIds: [args.nodeId] } : args);
  const models = await service.listModels({ refresh: true });
  const review = await reviewRun(store, projectId, canvas.id, scope, canvas.revision!, models, singleProjectInputs(projectId), service);
  const references = [];
  const nodes = [];
  for (const row of review.rows) {
    const original = canvas.nodes.find(n => n.id === row.id)!;
    const node = storyboardNode(canvas, original);
    const bound = bindExecutionProvider(node, { requiredProviderIds }).node;
    if (node.data.providerId && node.data.providerId !== bound.data.providerId) {
      throw new NodeValidationError('Review the selected media provider on the canvas.');
    }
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
  return { signature: review.signature, review, models, nodes, description: references.join('\n') };
}

export async function checkedRun(store: ProjectStore, service: ProviderService, guard: TurnGuard,
  tool: string, args: Record<string, unknown>, prior: AgentReview) {
  const { projectId, canvasId } = guard.binding;
  const canvas = await store.getCanvas(projectId, canvasId);
  const current = await agentReview(store, service, canvas, guard, tool, args);
  if (current.signature !== prior.signature) throw new NodeValidationError('The inputs or destination changed. Review again.');
  const segments = new Map<string, number>();
  for (const node of current.nodes) {
    const plan = storyboardPlan(canvas, node);
    if (plan?.local && plan.segments.length > 1) segments.set(node.id, plan.segments.length);
  }
  const referenceReviews = current.description ? confirmRun(current.review,
    { signature: prior.signature, selections: {} }, canvas, current.models, await store.getProject(projectId)).referenceReviews : undefined;
  return { referenceReviews, nodes: current.nodes, segments };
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
    const canvas = await store.getCanvas(projectId, turnCanvas.id);
    return { account, canvas, snapshot: chargeSnapshot(account, canvas, tool, args, providers) };
  };
  let current = await read();
  const original = current.canvas;
  const grant = guard.binding.production;
  const run = tool === 'opentv_run_node' || tool === 'opentv_run_workflow';
  const review = run && guard.binding.mode === 'auto'
    ? await agentReview(store, service, original, guard, tool, args) : undefined;
  if (review && (grant || review.description)) {
    if (args.overrides || args.autoCreateWorkflow) throw new NodeValidationError('Save the node settings before review.');
    const approved: ChargeSnapshot = current.snapshot;
    if (!grant) {
      const { description, videoAudio } = chargeDetail(approved, review.models);
      const settings = [description, review.description].join('\n');
      if (!await ask(detail,
        { settings, videoAudio, changed: false, localOnly: false })) return;
    }
    approved.prepareRun = async actual => {
      if (actual.overrides || actual.autoCreateWorkflow) throw new NodeValidationError('Review the node settings again.');
      const { nodes, referenceReviews, segments } = await checkedRun(store, service, guard, tool, actual, review);
      if (grant && nodes.length) approved.production = await production.reserve(
        service, projectId, original.id, nodes, grant, segments);
      return { referenceReviews, nodeIds: nodes.map(n => n.id) };
    };
    return approved;
  }
  // Keep a local editor grant separate from paid BYOK tools and other providers.
  const grantKey = ({ scope, nodes }: ChargeSnapshot) => JSON.stringify([
    tool, scope ?? [...new Set(nodes.filter(node => node.type !== 'editor').map(node => node.provider))].sort(),
  ]);
  const sameTurn = current.snapshot.scope === null || turnScope === current.snapshot.scope;
  if (sameTurn && hasGrant(grantKey(current.snapshot))) return current.snapshot;
  if (sameTurn && explicit && JSON.stringify(current.snapshot) ===
      JSON.stringify(chargeSnapshot(current.account, turnCanvas, tool, { ...args, overrides: undefined }, providers))) return current.snapshot;

  let changed = !sameTurn || explicit;
  while (true) {
    const { account, snapshot, canvas } = current;
    const workspaceId = snapshot.scope ? account.activeWorkspace?.workspaceId : undefined;
    const workspace = workspaceId && account.workspaceName ? account.workspaceName + ' (' + workspaceId + ')' : workspaceId;
    const localOnly = snapshot.nodes.length > 0 && snapshot.nodes.every(node => node.type === 'editor');
    const { description: settings, videoAudio } = chargeDetail(snapshot, await promptModels());
    const description = settings || detail;
    let remember = false;
    const workflow = tool === 'opentv_run_workflow';
    if (!await ask(workflow ? detail : description,
      { workspace, changed, videoAudio, localOnly, ...(workflow && { settings: description }) }, () => { remember = true; })) return;
    current = await read();
    if (JSON.stringify(current.snapshot) !== JSON.stringify(snapshot)) {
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
    if (remember) await guard.checkLogin?.();
    if (remember) addGrant(grantKey(snapshot));
    return snapshot;
  }
}
