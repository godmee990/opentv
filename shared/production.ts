export interface ProductionTarget {
  token: string;
  provider: string;
  model: string;
  endpoint: string;
  companion: boolean;
}

export interface ProductionChoice {
  targets: string[];
  budgetUsd: number;
}

export interface ProductionStatus {
  targets: ProductionTarget[];
  active?: ProductionChoice & { reservedUsd: number };
  pause?: 'scope' | 'budget' | 'uncertain' | 'approval' | 'changed' | 'busy';
}
