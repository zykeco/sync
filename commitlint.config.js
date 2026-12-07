export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'scope-enum': [
      2,
      'always',
      [
        'sync-server',
        'sync-client',
        'sync-protocol',
        'server-core',
        'data-api',
        'repo',
        'deps',
        'release',
      ],
    ],
    'scope-empty': [0],
  },
};
