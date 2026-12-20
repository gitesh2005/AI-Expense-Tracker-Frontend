import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import { build, resolveConfig } from 'vite';

test('ignores private environment files while allowing the public example', () => {
  for (const [path, ignored] of [
    ['.env', true], ['.env.local', true], ['.env.development', true],
    ['.env.production', true], ['.env.staging.local', true], ['.envrc', true],
    ['subdir/.env.test', true], ['.env.example', false],
  ]) {
    const result = spawnSync('git', ['check-ignore', '--no-index', '--quiet', '--', path]);
    expect(result.error, path).toBeUndefined();
    expect(result.status, path).toBe(ignored ? 0 : 1);
  }
});

test('exposes only the approved public environment value in the browser build', async () => {
  const publicUrl = 'https://ai-expense-tracker-ow9p.onrender.com/api';
  const values = {
    VITE_API_BASE_URL: publicUrl,
    VITE_API_BASE_URL_EXTRA: 'synthetic-prefix-probe',
    VITE_DEV_API_PROXY_TARGET: 'http://localhost:8081',
    VITE_PRIVATE_PROBE: 'synthetic-vite-probe',
    PRIVATE_PROBE: 'synthetic-server-probe',
  };
  const before = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  Object.assign(process.env, values);
  try {
    const entry = 'virtual:public-env-test';
    const result = await build({
      logLevel: 'silent',
      plugins: [{
        name: 'public-env-test',
        resolveId(id) { if (id === entry) return '\0' + entry; },
        load(id) {
          if (id !== '\0' + entry) return;
          return [
            'globalThis.publicEnvTest = {',
            '  publicUrl: import.meta.env.VITE_API_BASE_URL,',
            '  adjacent: import.meta.env.VITE_API_BASE_URL_EXTRA,',
            '  proxyTarget: import.meta.env.VITE_DEV_API_PROXY_TARGET,',
            '  privateValue: import.meta.env.VITE_PRIVATE_PROBE,',
            '  serverValue: import.meta.env.PRIVATE_PROBE,',
            '  all: import.meta.env,',
            '};',
          ].join('\n');
        },
      }],
      build: { write: false, minify: false, rolldownOptions: { input: entry } },
    });
    const bundle = result.output.find((entry) => entry.type === 'chunk').code;
    expect(bundle).toContain(publicUrl);
    for (const [name, value] of Object.entries(values)) {
      if (name !== 'VITE_API_BASE_URL') expect(bundle).not.toContain(value);
    }

    process.env.VITE_API_BASE_URL = '/api';
    const dev = await resolveConfig({ logLevel: 'silent' }, 'serve', 'development');
    expect(dev.define['import.meta.env.VITE_API_BASE_URL']).toBe(JSON.stringify('/api'));
    expect(dev.server.proxy['/api'].target).toBe(values.VITE_DEV_API_PROXY_TARGET);
    for (const key of Object.keys(values)) expect(dev.env).not.toHaveProperty(key);
  } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
