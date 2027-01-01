export const defaultGpuIds = [
  'NVIDIA GeForce RTX 5090', 'NVIDIA L40S', 'NVIDIA A40', 'NVIDIA A100 80GB PCIe',
  'NVIDIA A100-SXM4-80GB', 'NVIDIA RTX PRO 6000 Blackwell Workstation Edition', 'NVIDIA GeForce RTX 4090',
];

export interface RunPodAutoSettings {
  templateId: string;
  imageName: string;
  networkVolumeId: string;
  dataCenterId: string;
  cloudType: 'SECURE' | 'COMMUNITY' | 'ALL';
  podNamePrefix: string;
  containerDiskInGb: number;
  preferredGpuIds: string[];
  minVramGb: number;
  minRamGb: number;
  maxHourlyPriceUsd: number;
  idleShutdownEnabled: boolean;
  idleShutdownMinutes: number;
  idleShutdownAction: 'terminate' | 'stop';
  autoBridgeSwitch: boolean;
}
export type StoredCompute = RunPodAutoSettings & { apiKey: string };
export type PublicCompute = RunPodAutoSettings & { apiKeyConfigured: boolean; apiKeyPreview?: string };
export type ComputePatch = Partial<StoredCompute> & { clearApiKey?: boolean };

export interface Candidate {
  id: string;
  memoryInGb: number;
  hourlyUsd: number | null;
  stockStatus: string;
  cloudType: 'SECURE' | 'COMMUNITY';
  reason?: 'vram_too_low' | 'out_of_stock' | 'over_budget' | 'wrong_datacenter' | 'unknown_price' | 'disabled';
  recommended?: boolean;
}
export interface Pod {
  id: string;
  name: string;
  gpu: string;
  status: string;
  hourlyUsd: number;
  uptime?: number;
  machineId?: string;
  sshUser?: string;
  sshHost?: string;
  sshPort?: number;
  networkVolumeId?: string;
}
export interface Catalog {
  candidates: Candidate[];
  rejected: Candidate[];
  pods: Pod[];
  dataCenterId: string;
  networkVolumes: { id: string; name: string; dataCenterId: string }[];
}
export interface Preview {
  gpuTypeId: string;
  hourlyUsd: number;
  templateId: string;
  imageName: string;
  dataCenterId: string;
  networkVolumeId: string;
  cloudType: string;
  minMemoryInGb: number;
  containerDiskInGb: number;
}
export const phases = ['selecting_gpu', 'creating_pod', 'waiting_pod_running', 'waiting_comfyui', 'switching_bridge'] as const;
export type Phase = typeof phases[number] | 'ready' | 'failed' | 'cancelled';
export interface Runtime {
  activePodId?: string;
  activePodName?: string;
  activePodGpu?: string;
  activePodHourlyUsd?: number;
  lastActivityAt?: number;
  lastAutoShutdownAt?: number;
  lastAutoShutdownReason?: string;
}
export interface ComputeStatus extends Runtime {
  settings: PublicCompute;
  busy?: boolean;
  bridgeOnline: boolean;
  comfyOnline: boolean;
  idleSeconds: number;
  remainingIdleSeconds: number;
  job?: { phase: Phase; failedPhase?: Phase; reason?: string; elapsedSeconds: number; message: string };
  events: { at: number; message: string; phase?: Phase }[];
}

export type TeamStatus = Omit<ComputeStatus, 'settings'> & {
  settings: Pick<PublicCompute, 'apiKeyConfigured' | 'idleShutdownEnabled' | 'idleShutdownMinutes' | 'maxHourlyPriceUsd'>;
};
export type GpuOffer = { gpuTypeId: string; hourlyUsd: number; memoryInGb: number; minRamGb: number; stockStatus: string };

export function requiresRunPodApproval(tool?: string) {
  return tool === 'opentv_v2_runpod_provision' || tool === 'opentv_v2_runpod_terminate';
}
