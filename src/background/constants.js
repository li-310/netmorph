export const LOG_PREFIX = '[netmorph]';

export const MAX_RESOURCES = 600;

export const MAX_RESOURCES_RESPONSE = 300;

export const MAX_REWRITE_BODY_BYTES = 5 * 1024 * 1024;

export const CDP_TIMEOUT_MS = 10000;

export const INACTIVE_ICON_PATHS = {
  16: 'icons/icon16.png',
  32: 'icons/icon32.png',
  48: 'icons/icon48.png',
  128: 'icons/icon128.png',
};

export const ACTIVE_ICON_PATHS = {
  16: 'icons/active/icon16.png',
  32: 'icons/active/icon32.png',
  48: 'icons/active/icon48.png',
  128: 'icons/active/icon128.png',
};

export const ACTIVE_TITLE = 'NetMorph — 当前标签页拦截已开启';
export const INACTIVE_TITLE = 'NetMorph';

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
