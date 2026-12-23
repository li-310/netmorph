export const LOG_PREFIX = '[netmorph]';

export const MAX_RESOURCES = 600;

export const MAX_RESOURCES_RESPONSE = 300;

export const EXAMPLE_RULES = [
  {
    id: 'example-rewrite-user',
    name: '示例：把 /api/user 响应里的 guest 改成 admin',
    enabled: false,
    match: {
      urlPattern: '*://*/api/user*',
      method: '',
      resourceTypes: ['XHR', 'Fetch'],
    },
    action: {
      type: 'rewriteBody',
      pattern: 'guest',
      replacement: 'admin',
      useRegex: true,
      flags: 'g',
    },
  },
];
