export interface VectorCase {
  name: string;
  in: Record<string, unknown>;
  out?: Record<string, unknown>;
  error?: true;
}

export interface VectorFile {
  do: string;
  source?: string;
  cases: VectorCase[];
}
