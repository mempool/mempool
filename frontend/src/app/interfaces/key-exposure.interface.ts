export type KeyExposureHashCategory = 'p2pkh' | 'p2wpkh' | 'p2sh' | 'p2wsh';
export type KeyExposureCategory = 'p2pk' | 'p2ms' | 'p2tr' | KeyExposureHashCategory;

interface KeyExposureAmount<Key extends KeyExposureCategory> {
  key: Key;
  value: number;
  outputs: number;
}

export interface KeyExposureSummary {
  height: number;
  hash: string;
  timestamp: number;
  utxoValue: number;
  utxoCount: number;
  exposedValue: number;
  exposedOutputs: number;
  categories: (KeyExposureAmount<KeyExposureCategory> & { crossValue?: number; crossOutputs?: number })[];
  hidden?: KeyExposureAmount<KeyExposureHashCategory>[];
  postQuantumValue?: number;
  postQuantumOutputs?: number;
  otherValue?: number;
  otherOutputs?: number;
}

export interface KeyExposureHistory {
  keys: KeyExposureCategory[];
  height: number[];
  timestamp: number[];
  utxoValue: number[];
  utxoCount?: number[];
  value: Record<KeyExposureCategory, number[]>;
  outputs: Record<KeyExposureCategory, number[]>;
  hiddenValue?: Record<KeyExposureHashCategory, number[]>;
  hiddenOutputs?: Record<KeyExposureHashCategory, number[]>;
}
