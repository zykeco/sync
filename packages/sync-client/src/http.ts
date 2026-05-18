export interface ClientConfig {
  baseUrl: string;
  secret: string;
}

export function createClient(config: ClientConfig): SyncClient {
  return new SyncClient(config);
}

export class SyncClient {
  constructor(private readonly config: ClientConfig) {}

  async health(): Promise<boolean> {
    const res = await fetch(`${this.config.baseUrl}/v1/health`);
    return res.ok;
  }
}
