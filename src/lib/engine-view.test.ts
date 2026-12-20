import { describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { createDefaultConfig } from '@/lib/config/defaults';
import type { ConfigV1 } from '@/lib/config/types';
import type { LanguageCode } from '@/lib/languages';
import type { LocalPacks } from '@/lib/local-translator';
import { createGetMessage, loadLocales } from '../../scripts/i18n-messages.mjs';
import {
  builtinName,
  customShort,
  engineEntries,
  engineListed,
  engineReadiness,
  hostName,
  hostOf,
  notReadyText,
  permissionPattern,
} from './engine-view';

function config(): ConfigV1 {
  const value = createDefaultConfig('zh-CN');
  value.customProviders = {
    'custom-bbbbbbbb': { name: 'Router', baseURL: 'https://router.example.com/v1', model: 'r' },
    'custom-aaaaaaaa': { name: '', baseURL: 'http://localhost:11434/v1', model: '' },
  };
  return value;
}

describe('engineEntries', () => {
  it('lists built-ins first, then custom providers in stored order, naming unnamed ones by host', () => {
    expect(engineEntries(config()).map((entry) => [entry.id, entry.name])).toEqual([
      ['google', 'Google 翻译'],
      ['chrome-local', 'Chrome 本地翻译'],
      ['openai', 'OpenAI'],
      ['deepseek', 'DeepSeek'],
      ['gemini', 'Gemini'],
      ['custom-bbbbbbbb', 'Router'],
      ['custom-aaaaaaaa', 'localhost:11434'],
    ]);
  });
});

describe('permissions', () => {
  it('needs no pattern for built-in or invalid URLs', () => {
    expect(permissionPattern('https://api.openai.com/v1')).toBeUndefined();
    expect(permissionPattern('http://example.com')).toBeUndefined();
    expect(permissionPattern('')).toBeUndefined();
    expect(permissionPattern('http://localhost:11434/v1')).toBe('http://localhost/*');
  });
});

describe('engineReadiness', () => {
  const key = { configured: true, last4: '1234' };
  const none = { configured: false, last4: '' };
  const local = 'http://localhost:11434/v1';
  const base = { baseURL: '', model: 'm', secret: key, granted: undefined };

  it('Google is always ready', () => {
    expect(engineReadiness({ ...base, engine: 'google', model: '' })).toEqual({
      status: '免费',
      mono: false,
      attention: false,
    });
  });

  describe('the on-device engine', () => {
    const packs = (states: LocalPacks['packs'], supported = true): LocalPacks => ({
      supported,
      target: 'zh-CN',
      packs: states,
    });
    const read = (value: LocalPacks | undefined, pageLanguage?: LanguageCode) =>
      engineReadiness({ ...base, engine: 'chrome-local', packs: value, pageLanguage });

    it('is ready with any pack when the page language is unknown', () => {
      expect(read(packs({ en: 'downloadable', ja: 'available' }))).toEqual({
        status: '已就绪',
        mono: false,
        attention: false,
      });
      expect(read(packs({ en: 'downloadable' }))).toMatchObject({
        status: '需要语言包',
        reason: 'needs-pack',
        problem: '还没有准备语言包',
      });
    });

    it("goes by the page language's own pack when that can be had", () => {
      const value = packs({ en: 'available', ja: 'downloading', 'zh-TW': 'unavailable' });
      expect(read(value, 'en').reason).toBeUndefined();
      expect(read(value, 'ja')).toMatchObject({
        reason: 'needs-pack',
        problem: '需要先准备日语的语言包',
      });
      expect(read(value, 'zh-TW').reason).toBeUndefined();
    });

    it('is not a problem while unknown, and is one in a browser without it', () => {
      expect(read(undefined)).toMatchObject({ reason: 'checking-packs', attention: false });
      expect(read(undefined).problem).toBeUndefined();
      expect(read(packs({}, false))).toMatchObject({
        status: '不可用',
        attention: true,
        reason: 'unsupported',
        problem: '此浏览器不支持，请换一个引擎',
      });
    });

    it('stays out of the lists until it is ready, unless it is the default', () => {
      const missing = { reason: 'needs-pack' as const };
      expect(engineListed('chrome-local', missing, 'google')).toBe(false);
      expect(engineListed('chrome-local', missing, 'chrome-local')).toBe(true);
      expect(engineListed('chrome-local', {}, 'google')).toBe(true);
      expect(engineListed('openai', { reason: 'needs-key' }, 'google')).toBe(true);
    });
  });

  it('a built-in engine without a key is unconfigured, unless a key is being typed', () => {
    expect(engineReadiness({ ...base, engine: 'deepseek', secret: none })).toMatchObject({
      status: '未配置',
      reason: 'needs-key',
      problem: '还没有填写密钥',
    });
    expect(
      engineReadiness({ ...base, engine: 'deepseek', secret: none, keyDraft: true }).reason,
    ).toBeUndefined();
  });

  it('shows the key suffix once ready', () => {
    expect(engineReadiness({ ...base, engine: 'deepseek' })).toEqual({
      status: '密钥 ••••1234',
      mono: true,
      attention: false,
    });
  });

  it('OpenAI on its built-in origin needs no grant', () => {
    expect(
      engineReadiness({ ...base, engine: 'openai', baseURL: 'https://api.openai.com/v1' }).reason,
    ).toBeUndefined();
  });

  it('checks the address, then the grant, before the key and model', () => {
    const custom = { ...base, engine: 'custom-aaaaaaaa' as const, secret: none, model: '' };
    expect(engineReadiness({ ...custom, baseURL: 'ftp://x' })).toMatchObject({
      reason: 'bad-url',
      status: '地址有误',
    });
    expect(engineReadiness({ ...custom, baseURL: local, granted: false })).toMatchObject({
      reason: 'needs-grant',
      status: '待授权',
      attention: true,
    });
    const checking = engineReadiness({ ...custom, baseURL: local, granted: undefined });
    expect(checking).toMatchObject({ reason: 'checking-grant', attention: false });
    expect(checking.problem).toBeUndefined();
  });

  it('flags a missing model', () => {
    expect(engineReadiness({ ...base, engine: 'gemini', model: ' ' })).toMatchObject({
      attention: true,
      reason: 'needs-model',
      problem: '还没有填写模型',
    });
  });

  it('a custom provider without a key is still usable', () => {
    expect(
      engineReadiness({
        ...base,
        engine: 'custom-aaaaaaaa',
        baseURL: local,
        secret: undefined,
        granted: true,
      }),
    ).toEqual({ status: '未填密钥', mono: false, attention: false });
  });
});

describe('hostOf and hostName', () => {
  it('returns an empty host for an unparsable URL', () => {
    expect(hostOf('not a url')).toBe('');
  });

  it('cuts long hosts to the stored name limit', () => {
    const host = `${'a'.repeat(60)}.example.com`;
    expect(hostName(`https://${host}/v1`)).toHaveLength(40);
  });
});

describe('customShort', () => {
  it('takes the first two characters of the name', () => {
    expect(customShort('硅基流动')).toBe('硅基');
    expect(customShort('  My LLM ')).toBe('My');
  });

  it('never cuts an emoji in half', () => {
    expect(customShort('👩‍💻 Coder')).toBe('👩‍💻 ');
  });

  it('uses a generic label for an empty name', () => {
    expect(customShort('')).toBe('自');
    expect(customShort('   ')).toBe('自');
  });

  it('uses the English generic label for an empty name', async () => {
    await useEnglish();
    expect(customShort('')).toBe('C');
    expect(customShort('My LLM')).toBe('My');
  });
});

/** Switches the getMessage stub to the en copy (vitest.setup puts zh_CN back before each test). */
async function useEnglish() {
  const getMessage = createGetMessage(await loadLocales(), 'en');
  fakeBrowser.i18n.getMessage = getMessage as typeof fakeBrowser.i18n.getMessage;
}

describe('engine copy in English', () => {
  it('names Google and the readiness states from the en copy', async () => {
    await useEnglish();
    expect(builtinName('google')).toBe('Google Translate');
    expect(builtinName('deepseek')).toBe('DeepSeek');
    expect(notReadyText('needs-key')).toBe('No API key yet');
    expect(
      engineReadiness({
        engine: 'deepseek',
        baseURL: '',
        model: 'deepseek-chat',
        secret: { configured: true, last4: '1234' },
        granted: undefined,
      }),
    ).toEqual({ status: 'Key ••••1234', mono: true, attention: false });
  });
});
