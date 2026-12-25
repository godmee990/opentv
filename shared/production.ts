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

export interface ProductionStatus {
  targets: ProductionTarget[];
  active?: ProductionChoice & { reservedUsd: number };
  pause?: 'scope' | 'budget' | 'uncertain' | 'approval' | 'changed' | 'busy';
}
