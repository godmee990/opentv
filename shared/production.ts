export interface ProductionTarget {
  token: string;
  provider: string;
  model: string;
  endpoint: string;
  companion: boolean;
}

export type ProductionOperation = 'node' | 'workflow' | 'assembly';

export interface ProductionChoice {
  operations: ProductionOperation[];
  targets: string[];
  budgetUsd: number;
}

export interface PendingProduction {
  canvasId: string;
  nodeId: string;
  jobId: string;
}

export interface ProductionStatus {
  pending?: PendingProduction;
  targets: ProductionTarget[];
  active?: ProductionChoice & { reservedUsd: number };
  pause?: 'scope' | 'budget' | 'uncertain' | 'approval' | 'changed' | 'busy' | 'review';
}
