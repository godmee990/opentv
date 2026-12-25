import { createHmac, randomBytes } from 'node:crypto';
import { quoteModelGenerationCostUsd } from '../../shared/model-presets.ts';
import type { ProductionChoice, ProductionStatus, ProductionTarget } from '../../shared/production.ts';
import type { CanvasNode, ModelDescriptor, ProviderConfig } from '../../shared/types.ts';
import { usesRef2vaCompanion } from '../providers/local-ref2va.ts';
import type { ProviderService } from '../providers/store.ts';
import { chargeScope } from './charge.ts';

type Grant = NonNullable<ProductionStatus['active']> & { account: string; routes: ProductionTarget[] };
type Pause = NonNullable<ProductionStatus['pause']>;
type Dispatch = { duration?: number; resolution?: string; count?: number; hasInputs?: boolean };
const secret = randomBytes(32);

function target(model: ModelDescriptor, provider: ProviderConfig, account: string): ProductionTarget | undefined {
  const companion = usesRef2vaCompanion(provider, model.id);
  const h3 = companion || (provider.kind === 'local-video' && provider.id === 'local-minimax-h3' &&
    model.id === 'local/minimax-h3-fl2va');
  if (!provider.enabled || model.available === false || model.providerId !== provider.id ||
      !['image', 'video'].includes(model.modality)) return;
  const url = URL.parse(provider.baseUrl ?? '');
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return;
  if (!h3 && (!(provider.kind === 'atlascloud' || provider.kind === 'openai-compatible') ||
      !provider.apiKey || !['image', 'request', 'second'].includes(model.priceUnit ?? '') ||
      !quoteModelGenerationCostUsd(model))) return;
  const token = createHmac('sha256', secret).update(JSON.stringify([
    account, provider.id, provider.kind, provider.apiKey?.trim(), url.href, provider.notes, model.id, model.modality,
    model.priceUnit, model.priceUsd, model.priceUsdByResolution, model.compatible?.protocol,
  ])).digest('hex');
  return { token, provider: provider.id, model: model.id, endpoint: url.href, companion };
}

export class Production {
  private grants = new Map<string, Grant>();
  private pauses = new Map<string, Pause>();
  private running = new Set<string>();
  private uncertain = new Set<string>();

  clear() { this.grants.clear(); }
  current(id: string) { return this.grants.get(id); }
  pause(id: string, reason: Pause) { this.pauses.set(id, reason); }

  private stop(id: string, reason: Pause): never {
    this.pause(id, reason);
    throw new Error('Production paused (' + reason + '). Check the project production settings and job status.');
  }

  async catalog(service: ProviderService) {
    const account = chargeScope(await service.getAccountStatus(true));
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
      this.grants.delete(id);
      this.pauses.delete(id);
      return { targets: [] };
    }
    const { account, targets } = await this.catalog(service);
    if (choice !== undefined) {
      const { budgetUsd, targets: tokens } = choice;
      if (!Number.isFinite(budgetUsd) || budgetUsd < 0 || budgetUsd > 1_000_000 ||
          !Array.isArray(tokens) || !tokens.length || !tokens.every(t => targets.some(item => item.token === t))) {
        throw new Error('Review the production destinations and budget again.');
      }
      this.grants.set(id, { account, budgetUsd, targets: [...tokens], routes: targets.filter(t => tokens.includes(t.token)), reservedUsd: 0 });
      this.pauses.delete(id);
    }
    const grant = this.grants.get(id);
    if (grant && (grant.account !== account || grant.targets.some(t => !targets.some(item => item.token === t)))) {
      this.grants.delete(id);
      this.pause(id, 'changed');
    }
    return { targets, pause: this.pauses.get(id), active: this.publicGrant(id) };
  }

  summary(id: string): ProductionStatus {
    return { active: this.publicGrant(id), targets: this.grants.get(id)?.routes ?? [], pause: this.pauses.get(id) };
  }

  private publicGrant(id: string) {
    const grant = this.grants.get(id);
    if (grant) return { targets: grant.targets, budgetUsd: grant.budgetUsd, reservedUsd: grant.reservedUsd };
  }

  async reserve(service: ProviderService, id: string, canvas: string, nodes: CanvasNode[], grant: Grant) {
    const { account, targets, models } = await this.catalog(service);
    if (!grant || grant !== this.grants.get(id) || account !== grant.account) this.stop(id, 'changed');
    if (this.running.has(id)) this.stop(id, 'busy');
    const allocations: { key: string; route: ProductionTarget; cost: number; remaining: number }[] = [];
    let total = 0;
    for (const node of nodes) {
      const key = JSON.stringify([id, canvas, node.id]);
      const d = node.data;
      if (this.uncertain.has(key) || d.status === 'running' || d.status === 'queued' || d.batchWarning ||
          d.status === 'completed' && !d.stale) this.stop(id, 'uncertain');
      if (node.type === 'editor') continue;
      const route = targets.find(t => t.provider === d.providerId && t.model === d.model && grant.targets.includes(t.token));
      const model = models.find(m => m.id === d.model && m.providerId === d.providerId && m.modality === node.type);
      if (!route || !model || d.referenceLinks?.length || d.mode === 'upscale') this.stop(id, 'scope');
      const batches = d.batchCount ?? 1;
      const count = Number(d.count ?? 1);
      if (!Number.isSafeInteger(batches) || batches < 1 || batches > 4 || !Number.isSafeInteger(count) || count < 1) this.stop(id, 'budget');
      const cost = model.providerKind === 'local-video' ? 0 : quoteModelGenerationCostUsd(model, {
        count, durationSec: d.durationSec, resolution: d.resolution,
      });
      if (cost === undefined || (!cost && model.providerKind !== 'local-video')) this.stop(id, 'budget');
      total += cost * batches;
      allocations.push({ key, route, cost, remaining: batches });
    }
    const reserved = Math.ceil((grant.reservedUsd + total) * 1e6 - 1e-7) / 1e6;
    if (!Number.isFinite(reserved) || reserved > grant.budgetUsd) this.stop(id, 'budget');
    grant.reservedUsd = reserved;
    this.running.add(id);
    this.pauses.delete(id);
    const check = async () => {
      const current = chargeScope(await service.getAccountStatus());
      if (grant !== this.grants.get(id) || account !== current) this.stop(id, 'changed');
    };
    return {
      check,
      dispatch: async (model: ModelDescriptor, provider: ProviderConfig, request: Dispatch) => {
        await check();
        const actual = target(model, provider, account);
        const part = allocations.find(a => a.remaining && a.route.token === actual?.token);
        if (!part || request.hasInputs && !part.route.companion) this.stop(id, 'scope');
        const cost = model.providerKind === 'local-video' ? 0 : quoteModelGenerationCostUsd(model, {
          durationSec: request.duration, resolution: request.resolution, count: request.count,
        });
        if (cost === undefined || cost > part.cost) this.stop(id, 'budget');
        part.remaining--;
        this.uncertain.add(part.key);
      },
      finish: (completed: string[]) => {
        this.running.delete(id);
        for (const nodeId of completed) this.uncertain.delete(JSON.stringify([id, canvas, nodeId]));
        if (allocations.some(a => this.uncertain.has(a.key))) this.pause(id, 'uncertain');
      },
    };
  }
}
