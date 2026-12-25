import { ProductionProfile } from './production-profile.ts';
import { ExecutionReceipt } from '../workflows/execution-guard.ts';
import { outstandingVideoOrder } from '../../shared/video-order-inputs.ts';
import type { PendingProduction } from '../../shared/production.ts';
import type { ProjectStore } from '../projects/store.ts';
import type { ProjectMetadata } from '../../shared/types.ts';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { quoteModelGenerationCostUsd } from '../../shared/model-presets.ts';
import type { ProductionChoice, ProductionStatus, ProductionTarget } from '../../shared/production.ts';
import type { CanvasNode, ModelDescriptor, ProviderConfig } from '../../shared/types.ts';
import { usesRef2vaCompanion } from '../providers/local-ref2va.ts';
import type { ProviderService } from '../providers/store.ts';
import { activeCharge, chargeScope } from './charge.ts';

async function accountBinding(service: ProviderService) {
  const identity = await service.getAgentSessionIdentity();
  return JSON.stringify([identity?.owner, identity?.login, chargeScope(await service.getAccountStatus(true))]);
}

type Grant = NonNullable<ProductionStatus['active']> & { version?: string; project?: string; account: string; routes: ProductionTarget[]; checkAssembly: () => Promise<void> };
type Pause = NonNullable<ProductionStatus['pause']>;
type Dispatch = { duration?: number; resolution?: string; count?: number; hasInputs?: boolean; framesOnly?: boolean };
const secret = randomBytes(32);
const fingerprints = new WeakMap<ProductionTarget, string>();

function target(model: ModelDescriptor, provider: ProviderConfig, account: string): ProductionTarget | undefined {
  const companion = usesRef2vaCompanion(provider, model.id);
  const h3 = companion || (provider.kind === 'local-video' && provider.id === 'local-minimax-h3' &&
    model.id === 'local/minimax-h3-fl2va');
  if (model.providerKind !== provider.kind || !provider.enabled || model.available === false || model.providerId !== provider.id ||
      !['image', 'video'].includes(model.modality)) return;
  const url = URL.parse(provider.baseUrl ?? '');
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return;
  if (!h3 && (!(provider.kind === 'atlascloud' || provider.kind === 'openai-compatible') ||
      !provider.apiKey || !['image', 'request', 'second'].includes(model.priceUnit ?? '') ||
      !quoteModelGenerationCostUsd(model))) return;
  const fingerprint = createHash('sha256').update(JSON.stringify([
    account, provider.id, provider.kind, h3 ? undefined : provider.apiKey?.trim(), url.href, provider.notes, model.id, model.modality,
    model.priceUnit, model.priceUsd, model.priceUsdByResolution, model.compatible?.protocol,
  ])).digest('hex');
  const token = createHmac('sha256', secret).update(fingerprint).digest('hex');
  const result = { token, provider: provider.id, model: model.id, endpoint: url.href, companion };
  fingerprints.set(result, fingerprint);
  return result;
}

export class Production {
  private grants = new Map<string, Grant>();
  private pauses = new Map<string, Pause>();
  private running = new Set<string>();
  private revisions = new Map<string, number>();
  private pending = new Map<string, PendingProduction>();

  private profile?: ProductionProfile;
  private projectKey?: (id: string) => Promise<string>;

  constructor(configPath?: string, store?: ProjectStore) {
    if (configPath && store && !store.hosted) {
      this.profile = new ProductionProfile(configPath);
      this.projectKey = async id => {
        const project = await store.getProject(id);
        return createHash('sha256').update(JSON.stringify([project.id, project.rootDir, project.createdAt])).digest('hex');
      };
    }
  }

  private persist(id: string, grant: Grant, pending: boolean) {
    if (!grant.remember) return;
    grant.version = this.profile!.save(id, {
      project: grant.project!, remember: true, operations: grant.operations, budgetUsd: grant.budgetUsd,
      targets: grant.routes.map(route => fingerprints.get(route)!), reservedUsd: grant.reservedUsd, pending,
    }, grant.version);
  }

  private async checkProfile(id: string, grant: Grant) {
    if (grant.remember && (grant.project !== await this.projectKey!(id) ||
        this.profile?.read(id)?.version !== grant.version)) this.stop(id, 'changed');
  }

  hasSaved(id: string) {
    return !this.current(id) && !!this.profile?.read(id);
  }

  async restore(service: ProviderService, id: string) {
    if (this.hasSaved(id)) {
      const status = await this.status(service, id);
      if (status.suspended) this.stop(id, 'uncertain');
    }
    return this.current(id);
  }

  async checkPending(project: ProjectMetadata, canvasId: string, nodes: CanvasNode[]) {
    for (const node of nodes) {
      const jobId = await new ExecutionReceipt(project.rootDir, canvasId, node.id).pendingJob();
      if (jobId) {
        this.pending.set(project.id, { canvasId, nodeId: node.id, jobId });
        this.stop(project.id, 'uncertain');
      }
      if (outstandingVideoOrder(project, canvasId, node.id)) this.stop(project.id, 'uncertain');
    }
  }

  reconciled(id: string) {
    this.pending.delete(id);
    this.pause(id, 'review');
  }

  clear() {
    this.profile?.revoke();
    for (const id of this.grants.keys()) this.pause(id, 'changed');
    this.grants.clear();
    this.revisions.clear();
  }

  revoke(id: string) {
    this.profile?.revoke(id);
    this.revisions.set(id, (this.revisions.get(id) ?? 0) + 1);
    this.grants.delete(id);
    this.pending.delete(id);
    this.pauses.delete(id);
  }

  approved(id: string) {
    if (this.pauses.get(id) === 'approval') this.pauses.delete(id);
  }
  current(id: string) { return this.grants.get(id); }
  pause(id: string, reason: Pause) { this.pauses.set(id, reason); }

  private stop(id: string, reason: Pause): never {
    this.pause(id, reason);
    throw new Error('Production paused (' + reason + '). Check the project production settings and job status.');
  }

  async catalog(service: ProviderService) {
    const account = await accountBinding(service);
    const providers = await service.listProviders();
    const models = await service.listModels({ refresh: true });
    const targets: ProductionTarget[] = [];
    for (const p of providers) {
      if (!p.enabled || !['atlascloud', 'openai-compatible', 'local-video'].includes(p.kind)) continue;
      const apiKey = await service.getAgentProviderApiKey(p);
      for (const model of models.filter(m => m.providerId === p.id)) {
        const item = target(model, { ...p, apiKey }, account);
        if (item) targets.push(item);
      }
    }
    return { account, targets, models };
  }

  async status(service: ProviderService, id: string, choice?: ProductionChoice | null): Promise<ProductionStatus> {
    if (choice === null) {
      this.revoke(id);
      return { targets: [] };
    }
    const revision = this.revisions.get(id) ?? 0;
    if (choice !== undefined) this.revisions.set(id, revision + 1);
    const prior = this.grants.get(id);
    const saved = !prior && this.profile?.read(id);
    const project = saved || choice?.remember === true ? await this.projectKey?.(id) : undefined;
    if (choice?.remember === true && !project) throw Error('Remembering grants requires a local project.');
    const { account, targets } = await this.catalog(service);
    if (prior !== this.grants.get(id) || choice && this.revisions.get(id) !== revision + 1) throw new Error('Production authorization changed.');
    if (saved) {
      if (choice || this.profile?.read(id)?.version !== saved.version) this.stop(id, 'changed');
      if (saved.pending) return { targets: [], suspended: true, pause: 'uncertain' };
      if (saved.project !== project) {
        this.revoke(id);
        return { targets, pause: 'changed' };
      }
      const tokens = saved.targets.map(hash => targets.find(item => fingerprints.get(item) === hash)?.token);
      if (tokens.some(token => !token)) {
        this.revoke(id);
        return { targets, pause: 'changed' };
      }
      choice = { remember: true, operations: saved.operations, budgetUsd: saved.budgetUsd, targets: tokens as string[] };
    }
    if (choice !== undefined) {
      if (prior) throw new Error('Revoke the active production grant before replacing it.');
      const { budgetUsd, targets: tokens, operations } = choice;
      if (!Array.isArray(operations) || !operations.some(op => op === 'node' || op === 'workflow') ||
          !operations.every(op => ['node', 'workflow', 'assembly'].includes(op))) {
        throw new Error('Select the permitted production operations.');
      }
      if (!Number.isFinite(budgetUsd) || budgetUsd < 0 || budgetUsd > 1_000_000 ||
          !Array.isArray(tokens) || !tokens.length || !tokens.every(t => targets.some(item => item.token === t))) {
        throw new Error('Review the production destinations and budget again.');
      }
      const grant: Grant = {
        account, operations: [...operations], budgetUsd, targets: [...tokens],
        routes: targets.filter(t => tokens.includes(t.token)), reservedUsd: saved ? saved.reservedUsd : 0,
        ...(choice.remember === true && { remember: true, project, version: saved ? saved.version : undefined }),
        checkAssembly: async () => {
          const current = await accountBinding(service);
          await this.checkProfile(id, grant);
          if (grant !== this.grants.get(id) || account !== current) this.stop(id, 'changed');
          if (!grant.operations.includes('assembly')) this.stop(id, 'scope');
        },
      };
      if (!saved) this.persist(id, grant, false);
      this.grants.set(id, grant);
      this.pauses.delete(id);
    }
    const grant = this.grants.get(id);
    if (grant && (grant.account !== account || grant.targets.some(t => !targets.some(item => item.token === t)))) {
      this.revoke(id);
      this.pause(id, 'changed');
    }
    return { targets, pause: this.pauses.get(id), active: this.publicGrant(id) };
  }

  summary(id: string): ProductionStatus {
    return { pending: this.pending.get(id), active: this.publicGrant(id), targets: this.grants.get(id)?.routes ?? [], pause: this.pauses.get(id) };
  }

  private publicGrant(id: string) {
    const grant = this.grants.get(id);
    if (grant) return { ...(grant.remember && { remember: true }), operations: grant.operations, targets: grant.targets, budgetUsd: grant.budgetUsd, reservedUsd: grant.reservedUsd };
  }

  async reserve(service: ProviderService, id: string, canvas: string, nodes: CanvasNode[], grant: Grant,
    operation: 'node' | 'workflow', segments = new Map<string, number>(), mediaInputs = new Set<string>()) {
    const { account, targets, models } = await this.catalog(service);
    if (!grant || grant !== this.grants.get(id)) this.stop(id, 'changed');
    await this.checkProfile(id, grant);
    if (grant !== this.current(id)) this.stop(id, 'changed');
    if (account !== grant.account || grant.targets.some(token => !targets.some(t => t.token === token))) {
      this.revoke(id);
      this.stop(id, 'changed');
    }
    if (!grant.operations.includes(operation)) this.stop(id, 'scope');
    if (this.running.has(id)) this.stop(id, 'busy');
    const allocations: { key: string; route: ProductionTarget; cost: number; remaining: number }[] = [];
    let total = 0;
    for (const node of nodes) {
      const key = JSON.stringify([id, canvas, node.id]);
      const d = node.data;
      if (d.status === 'running' || d.status === 'queued' || d.status === 'waiting' || d.batchWarning ||
          d.status === 'completed') this.stop(id, 'uncertain');
      if (node.type === 'editor') {
        if (!grant.operations.includes('assembly')) this.stop(id, 'scope');
        continue;
      }
      const route = targets.find(t => t.provider === d.providerId && t.model === d.model && grant.targets.includes(t.token));
      const model = models.find(m => m.id === d.model && m.providerId === d.providerId && m.modality === node.type);
      if (!route || !model || d.referenceLinks?.length || d.mode === 'upscale') this.stop(id, 'scope');
      if (model.providerKind !== 'local-video' && (mediaInputs.has(node.id) || d.inputAssets?.length || d.imageMask)) {
        this.stop(id, 'scope');
      }
      const batches = d.batchCount ?? 1;
      const count = Number(d.count ?? 1);
      if (!Number.isSafeInteger(batches) || batches < 1 || batches > 4 || !Number.isSafeInteger(count) || count < 1) this.stop(id, 'budget');
      const cost = model.providerKind === 'local-video' ? 0 : quoteModelGenerationCostUsd(model, {
        count, durationSec: d.durationSec, resolution: d.resolution,
      });
      if (cost === undefined || (!cost && model.providerKind !== 'local-video')) this.stop(id, 'budget');
      total += cost * batches;
      allocations.push({ key, route, cost, remaining: model.providerKind === 'local-video' ? segments.get(node.id) ?? batches : batches });
    }
    const reserved = Math.round((grant.reservedUsd + total) * 1e6) / 1e6;
    if (!Number.isFinite(reserved) || reserved > grant.budgetUsd) this.stop(id, 'budget');
    grant.reservedUsd = reserved;
    this.persist(id, grant, true);
    this.running.add(id);
    this.pauses.delete(id);
    let closed = false;
    const check = async () => {
      const current = await accountBinding(service);
      await this.checkProfile(id, grant);
      if (closed || grant !== this.grants.get(id) || account !== current) {
        if (grant === this.grants.get(id) && account !== current) this.revoke(id);
        this.stop(id, 'changed');
      }
    };
    return {
      check,
      dispatch: async (model: ModelDescriptor, provider: ProviderConfig, request: Dispatch) => {
        await check();
        const actual = target(model, provider, account);
        const nodeId = activeCharge.getStore()?.nodeId;
        const key = JSON.stringify([id, canvas, nodeId]);
        const part = allocations.find(a => a.key === key && a.remaining && a.route.token === actual?.token);
        if (!part || request.hasInputs && !part.route.companion &&
            !(model.providerKind === 'local-video' && model.id === 'local/minimax-h3-fl2va' && request.framesOnly)) this.stop(id, 'scope');
        const cost = model.providerKind === 'local-video' ? 0 : quoteModelGenerationCostUsd(model, {
          durationSec: request.duration, resolution: request.resolution, count: request.count,
        });
        if (cost === undefined || cost > part.cost) this.stop(id, 'budget');
        part.remaining--;
      },
      finish: () => {
        if (closed) return;
        closed = true;
        this.running.delete(id);
        const unused = allocations.reduce((sum, a) => sum + a.remaining * a.cost, 0);
        grant.reservedUsd = Math.max(0, Math.round((grant.reservedUsd - unused) * 1e6) / 1e6);
        if (this.current(id) === grant) this.persist(id, grant, false);
      },
    };
  }
}
