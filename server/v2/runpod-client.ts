import type { Candidate, Catalog, Pod, Preview, RunPodAutoSettings, StoredCompute } from '../../shared/v2/runpod.ts';

interface Quote { stockStatus?: string; uninterruptablePrice?: number }
interface Gpu {
  id: string;
  memoryInGb: number;
  securePrice?: number;
  communityPrice?: number;
  stockStatus?: string;
  dataCenterId?: string;
  secure?: Quote | null;
  community?: Quote | null;
}
interface RemotePod {
  id: string; name: string; desiredStatus: string; costPerHr: number;
  machine?: { gpuDisplayName: string }; runtime?: { uptimeInSeconds: number;
    ports?: { ip: string; privatePort: number; publicPort: number; isIpPublic: boolean }[] };
  machineId?: string; sshUser?: string; networkVolumeId?: string;
}

function offer(gpu: Gpu, cloudType: Candidate['cloudType']): Candidate {
  const secure = cloudType === 'SECURE';
  const quote = secure ? gpu.secure : gpu.community;
  const price = quote?.uninterruptablePrice ?? (secure ? gpu.securePrice : gpu.communityPrice);
  const stockStatus = quote?.stockStatus ?? gpu.stockStatus ?? 'Unavailable';
  const hourlyUsd = Number.isFinite(price) && price! > 0 ? price! : null;
  const available = /^(high|medium|low|available|in[_ ]stock|limited)$/i.test(stockStatus);
  return { id: gpu.id, memoryInGb: gpu.memoryInGb, cloudType, stockStatus, hourlyUsd,
    reason: !available ? 'out_of_stock' : hourlyUsd === null ? 'unknown_price' : undefined };
}

export function rankGpuCandidates(gpuTypes: Gpu[], prefs: RunPodAutoSettings) {
  const candidates: Candidate[] = [];
  const rejected: Candidate[] = [];
  const priority = (row: Candidate) => prefs.preferredGpuIds.indexOf(row.id);
  for (const gpu of gpuTypes) {
    const offers = (['SECURE', 'COMMUNITY'] as const)
      .filter(type => prefs.cloudType === 'ALL' || type === prefs.cloudType)
      .map(type => offer(gpu, type));
    offers.sort((a, b) => Number(!!a.reason) - Number(!!b.reason) || (a.hourlyUsd ?? Infinity) - (b.hourlyUsd ?? Infinity));
    const row = offers[0];
    if (prefs.dataCenterId && gpu.dataCenterId && gpu.dataCenterId !== prefs.dataCenterId) row.reason = 'wrong_datacenter';
    else if (!(gpu.memoryInGb >= prefs.minVramGb)) row.reason = 'vram_too_low';
    else if (!row.reason && prefs.maxHourlyPriceUsd > 0 && row.hourlyUsd! > prefs.maxHourlyPriceUsd) row.reason = 'over_budget';
    else if (!row.reason && priority(row) < 0) row.reason = 'disabled';
    (row.reason ? rejected : candidates).push(row);
  }
  candidates.sort((a, b) => priority(a) - priority(b) || a.hourlyUsd! - b.hourlyUsd!);
  if (candidates.length) candidates[0].recommended = true;
  return { candidates, rejected };
}

export class ComputeError extends Error {
  status: 400 | 409 | 502;
  constructor(message: string, status: 400 | 409 | 502 = 400) {
    super(message);
    this.status = status;
  }
}

export function runPodClient(prefs: StoredCompute, send: typeof fetch) {
  const key = prefs.apiKey;
  async function request(url: string, init: RequestInit) {
    if (!key) throw new ComputeError('Configure a RunPod API key first');
    return send(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(20_000) });
  }
  async function graphql<T>(query: string, variables = {}): Promise<T> {
    const res = await request('https://api.runpod.io/graphql?api_key=' + encodeURIComponent(key),
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) });
    if (!res.ok) throw new ComputeError('RunPod HTTP ' + res.status, 502);
    const result = await res.json();
    if (result.errors?.length || !result.data) throw new ComputeError('RunPod rejected the request', 502);
    return result.data;
  }
  async function account() {
    const { myself } = await graphql<{ myself: { pods: RemotePod[]; networkVolumes: Catalog['networkVolumes'] } }>(
      `query Account { myself { networkVolumes { id name dataCenterId }
        pods { id name desiredStatus costPerHr networkVolumeId machineId machine { gpuDisplayName } runtime { uptimeInSeconds ports { ip privatePort publicPort isIpPublic } } }
      } }`);
    const pods: Pod[] = myself.pods.map(p => {
      const ssh = p.runtime?.ports?.find(port => port.privatePort === 22 && port.isIpPublic);
      return {
        id: p.id, name: p.name, gpu: p.machine?.gpuDisplayName ?? '', status: p.desiredStatus, hourlyUsd: p.costPerHr,
        uptime: p.runtime?.uptimeInSeconds, networkVolumeId: p.networkVolumeId,
        machineId: p.machineId, sshUser: p.sshUser, sshHost: p.sshUser ? 'ssh.runpod.io' : ssh?.ip, sshPort: p.sshUser ? 22 : ssh?.publicPort,
      };
    });
    return { pods, networkVolumes: myself.networkVolumes.map(({ id, name, dataCenterId }) => ({ id, name, dataCenterId })) };
  }
  async function catalog(): Promise<Catalog> {
    const snapshot = await account();
    const volume = snapshot.networkVolumes.find(v => v.id === prefs.networkVolumeId);
    const dataCenterId = prefs.dataCenterId || volume?.dataCenterId || '';
    const filter = { gpuCount: 1, minMemoryInGb: prefs.minRamGb, dataCenterIds: dataCenterId ? [dataCenterId] : undefined };
    const { gpuTypes } = await graphql<{ gpuTypes: Gpu[] }>(
      `query Inventory($secure: GpuLowestPriceInput!, $community: GpuLowestPriceInput!) {
        gpuTypes { id memoryInGb securePrice communityPrice
          secure: lowestPrice(input: $secure) { stockStatus uninterruptablePrice }
          community: lowestPrice(input: $community) { stockStatus uninterruptablePrice }
        }
      }`, { secure: { ...filter, secureCloud: true }, community: { ...filter, secureCloud: false } });
    return { ...snapshot, dataCenterId, ...rankGpuCandidates(gpuTypes, { ...prefs, dataCenterId }) };
  }
  async function recommendation(gpuTypeId?: string) {
    const { templateId, imageName, networkVolumeId, containerDiskInGb, minRamGb } = prefs;
    if (!templateId && !imageName) throw new ComputeError('Set a template ID or image first');
    const data = await catalog();
    const volume = data.networkVolumes.find(v => v.id === networkVolumeId);
    if (networkVolumeId && (!volume?.dataCenterId || volume.dataCenterId !== data.dataCenterId)) {
      throw new ComputeError('Check network volume and data center');
    }
    const pick = gpuTypeId ? data.candidates.find(row => row.id === gpuTypeId) : data.candidates[0];
    if (!pick) throw new ComputeError('No eligible GPU');
    return { pick, plan: { gpuTypeId: pick.id, cloudType: pick.cloudType, hourlyUsd: pick.hourlyUsd!, templateId,
      imageName: templateId ? '' : imageName, networkVolumeId, dataCenterId: data.dataCenterId,
      containerDiskInGb, minMemoryInGb: minRamGb } };
  }
  async function preview(gpuTypeId?: string): Promise<Preview> {
    return (await recommendation(gpuTypeId)).plan;
  }
  async function offer() {
    const { pick, plan } = await recommendation();
    return { gpuTypeId: pick.id, hourlyUsd: plan.hourlyUsd, memoryInGb: pick.memoryInGb,
      minRamGb: plan.minMemoryInGb, stockStatus: pick.stockStatus };
  }
  async function create(plan: Preview) {
    const input = {
      name: prefs.podNamePrefix + '-' + Date.now(), cloudType: plan.cloudType, gpuTypeId: plan.gpuTypeId, gpuCount: 1,
      templateId: plan.templateId || undefined, imageName: plan.imageName || undefined,
      networkVolumeId: plan.networkVolumeId || undefined, dataCenterIds: plan.dataCenterId ? [plan.dataCenterId] : undefined,
      minMemoryInGb: plan.minMemoryInGb, containerDiskInGb: plan.containerDiskInGb, ports: '8188/http,22/tcp', startSsh: true,
    };
    const result = await graphql<{ podFindAndDeployOnDemand: { id: string } }>(
      'mutation Deploy($input: PodFindAndDeployOnDemandInput!) { podFindAndDeployOnDemand(input: $input) { id } }', { input });
    const id = result.podFindAndDeployOnDemand?.id;
    if (!id || !/^[a-z0-9]+$/i.test(id)) throw new ComputeError('Check RunPod account for deployment result', 502);
    return { id, name: input.name, gpu: plan.gpuTypeId, hourlyUsd: plan.hourlyUsd, status: 'CREATED' };
  }
  async function shutdown(id: string, action: 'stop' | 'terminate') {
    const stop = action === 'stop';
    const res = await request('https://api.runpod.io/v2/pods/' + id + (stop ? '/action' : ''), {
      method: stop ? 'POST' : 'DELETE', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: stop ? JSON.stringify({ action }) : undefined,
    });
    if (res.ok) return;
    if (![404, 405, 410, 501].includes(res.status)) throw new ComputeError('Shutdown HTTP ' + res.status, 502);
    const result = await graphql<{ podStop?: { id: string }; podTerminate?: null }>(stop
      ? 'mutation Stop($input: PodStopInput!) { podStop(input: $input) { id } }'
      : 'mutation Terminate($input: PodTerminateInput!) { podTerminate(input: $input) }', { input: { podId: id } });
    if (stop ? result.podStop?.id !== id : !('podTerminate' in result)) throw new ComputeError('Shutdown failed', 502);
  }
  return { offer, account, catalog, preview, create, shutdown };
}
