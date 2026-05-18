export type AccessLevel = 'read' | 'write';

export interface AuthConfig {
  readSecret: string;
  writeSecret: string;
}

export function verifySecret(
  presented: string | undefined,
  required: AccessLevel,
  config: AuthConfig,
): boolean {
  if (!presented) return false;
  if (required === 'write') {
    return constantTimeEqual(presented, config.writeSecret);
  }
  return (
    constantTimeEqual(presented, config.readSecret) ||
    constantTimeEqual(presented, config.writeSecret)
  );
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return result === 0;
}
