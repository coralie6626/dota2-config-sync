import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Core } from '../src/main/core';
import {
  dotaJson,
  HERO_GRID_FILE,
  META_CONFIG_NAME,
  MetaSource,
  mergeMetaGrid,
  metaGridConfig,
  normalizeOptions,
  parseSection,
  periodChoices,
  rankRoles,
  sectionUrl,
  type FetchFn,
  type HeroStat,
} from '../src/main/meta';
import type { MetaOptions } from '../src/shared/types';

const SHARED_OFF = `"UserRoamingConfigStore"\n{\n\t"Software"\n\t{\n\t\t"Valve"\n\t\t{\n\t\t\t"Steam"\n\t\t\t{\n\t\t\t\t"CloudEnabled"\t\t"0"\n\t\t\t}\n\t\t}\n\t}\n}\n`;

type Row = [id: number, name: string, matches: number, winRate: number, rating: number | null, tier: string];
/** One position's /meta/api/section answer, shaped like D2PT's. */
const section = (rows: Row[], patch = '7.42a') => ({
  patch,
  period: 'patch',
  meta: rows.map(([hero_id, hero_name, matches, win_rate, d2pt_rating, tier]) => ({
    hero_id,
    hero_name,
    matches,
    wins: Math.round(matches * win_rate),
    win_rate,
    d2pt_rating,
    meta_score: d2pt_rating,
    tier,
  })),
});
const TABLES: Record<number, Row[]> = {
  1: [
    [18, 'Sven', 7629, 0.529, 78.8, 'A'],
    [12, 'Phantom Lancer', 5796, 0.504, 79.9, 'S'],
    [1, 'Anti-Mage', 4683, 0.477, 40.2, 'C'],
    [99, 'Tiny Sample', 60, 0.7, 90, 'S'],
    [98, 'Unrated', 5000, 0.5, null, 'D'],
  ],
  2: [
    [18, 'Sven', 300, 0.5, 30, 'D'],
    [1, 'Anti-Mage', 108, 0.45, 31.2, 'D'],
  ],
  3: [],
  4: [[50, 'Dazzle', 400, 0.5, 20, 'D']],
  5: [[50, 'Dazzle', 7808, 0.544, 100, 'S']],
};
const OPTS: MetaOptions = { perRole: 15, minMatches: 100, period: 'patch' };

/** Answers like D2PT: a table per position, read from the request URL. */
function fakeD2pt(tables = TABLES) {
  const urls: string[] = [];
  const fetchFn: FetchFn = async (url) => {
    urls.push(url);
    const pos = Number(new URL(url).searchParams.get('meta_position')!.replace('pos ', ''));
    return { ok: true, status: 200, text: async () => JSON.stringify(section(tables[pos])) };
  };
  return { urls, fetchFn };
}
const loadStats = async (): Promise<HeroStat[]> => (await new MetaSource(fakeD2pt().fetchFn).stats('patch')).stats;

describe('meta ranking', () => {
  it('ranks each role by D2PT rating and skips small samples', async () => {
    const stats = await loadStats();
    const roles = rankRoles(stats, OPTS);
    expect(roles.map((r) => r.label)).toEqual(['Carry', 'Mid', 'Offlane', 'Soft Support', 'Hard Support']);
    expect(roles[0].heroes.map((h) => h.name)).toEqual(['Phantom Lancer', 'Sven', 'Anti-Mage']);
    expect(roles[1].heroes.map((h) => h.heroId)).toEqual([1, 18]);
    expect(roles[2].heroes).toEqual([]);
    expect(roles[4].heroes[0]).toEqual({
      heroId: 50,
      name: 'Dazzle',
      matches: 7808,
      winrate: 0.544,
      rating: 100,
      tier: 'S',
    });
    expect(rankRoles(stats, { ...OPTS, perRole: 10, minMatches: 50 })[0].heroes[0].name).toBe('Tiny Sample');
  });

  it('cleans up options from the UI', () => {
    expect(normalizeOptions({ perRole: 20, minMatches: 250, period: '8' })).toEqual({
      perRole: 20,
      minMatches: 250,
      period: '8',
    });
    expect(normalizeOptions({ perRole: 999, minMatches: -1, period: '../x' })).toEqual(OPTS);
    expect(normalizeOptions(null)).toEqual(OPTS);
  });

  it('reads D2PT meta tables and rejects other answers', () => {
    const s = parseSection(section(TABLES[1]));
    expect(s.patch).toBe('7.42a');
    expect(s.rows.map((r) => r.heroId)).toEqual([18, 12, 1, 99]);
    expect(() => parseSection([])).toThrow(/no meta table/);
    expect(() => parseSection({ meta: 'x' })).toThrow(/no meta table/);
  });

  it('names the patch period after the patch D2PT reports', () => {
    expect(periodChoices('7.42a')).toEqual([
      { value: 'patch', label: 'Patch 7.42a' },
      { value: '8', label: 'Last 8 days' },
    ]);
    expect(periodChoices(null)[0].label).toBe('Current patch');
  });
});

describe('MetaSource', () => {
  it('asks for each position of the picked period', async () => {
    const d = fakeD2pt();
    const r = await new MetaSource(d.fetchFn).stats('8');
    expect(r.patch).toBe('7.42a');
    expect(d.urls).toEqual([1, 2, 3, 4, 5].map((p) => sectionUrl('8', p as 1)));
    expect(d.urls[0]).toBe(
      'https://dota2protracker.com/meta/api/section?section=meta&meta_period=8&meta_position=pos+1&meta_mmr=7000',
    );
  });

  it('caches each period for 30 minutes and explains a 403', async () => {
    let status = 200;
    let now = 0;
    const d = fakeD2pt();
    const fetchFn: FetchFn = async (url, init) =>
      status === 200 ? d.fetchFn(url, init) : { ok: false, status, text: async () => '' };
    const src = new MetaSource(fetchFn, () => now);
    await src.stats('patch');
    now = 29 * 60_000;
    await src.stats('patch');
    expect(d.urls).toHaveLength(5);
    await src.stats('8');
    expect(d.urls).toHaveLength(10);
    now = 31 * 60_000;
    status = 403;
    await expect(src.stats('patch')).rejects.toThrow(/VPN/);
    const html = new MetaSource(async () => ({ ok: true, status: 200, text: async () => '<html>' }));
    await expect(html.stats('patch')).rejects.toThrow(/not JSON/);
    const empty = new MetaSource(fakeD2pt({ 1: [], 2: [], 3: [], 4: [], 5: [] }).fetchFn);
    await expect(empty.stats('patch')).rejects.toThrow(/no rated heroes/);
  });
});

describe('hero grid merge', () => {
  let config: ReturnType<typeof metaGridConfig>;
  beforeEach(async () => {
    config = metaGridConfig(rankRoles(await loadStats(), OPTS));
  });

  it('lays out one row per role', () => {
    expect(config.config_name).toBe(META_CONFIG_NAME);
    expect(config.categories.map((c) => c.category_name)[0]).toBe('Carry (pos 1)');
    expect(config.categories[0].hero_ids).toEqual([12, 18, 1]);
    const ys = config.categories.map((c) => c.y_position);
    expect(ys).toEqual([...ys].sort((a, b) => a - b));
    for (let i = 1; i < ys.length; i++) expect(ys[i]).toBeGreaterThanOrEqual(ys[i - 1] + config.categories[i - 1].height);
  });

  it("creates the file, keeps the player's configs and replaces an older meta grid", () => {
    expect(JSON.parse(mergeMetaGrid(null, config).toString())).toEqual({ version: 3, configs: [config] });
    const mine = { config_name: 'By Lane', categories: [{ category_name: 'Mid', hero_ids: [1] }] };
    const old = { config_name: META_CONFIG_NAME, categories: [] };
    const file = Buffer.from('﻿' + JSON.stringify({ version: 3, configs: [old, mine] }));
    expect(JSON.parse(mergeMetaGrid(file, config).toString())).toEqual({ version: 3, configs: [config, mine] });
    expect(() => mergeMetaGrid(Buffer.from('{ nope'), config)).toThrow(/isn't valid JSON/);
  });

  it('writes the file in the layout Dota itself uses', () => {
    const dota = [
      '{',
      '\t"version": 3,',
      '\t"configs":',
      '\t[',
      '\t\t{',
      '\t\t\t"config_name": "By Lane",',
      '\t\t\t"categories":',
      '\t\t\t[',
      '\t\t\t\t{',
      '\t\t\t\t\t"category_name": "Mid Laner",',
      '\t\t\t\t\t"x_position": 610.434814,',
      '\t\t\t\t\t"y_position": 0.000000,',
      '\t\t\t\t\t"width": 561.739136,',
      '\t\t\t\t\t"height": 281.739136,',
      '\t\t\t\t\t"hero_ids":',
      '\t\t\t\t\t[',
      '\t\t\t\t\t\t113,',
      '\t\t\t\t\t\t73',
      '\t\t\t\t\t]',
      '\t\t\t\t}',
      '\t\t\t]',
      '\t\t}',
      '\t]',
      '}',
    ].join('\n');
    expect(dotaJson(JSON.parse(dota))).toBe(dota);
    const out = mergeMetaGrid(Buffer.from(dota), config).toString();
    expect(out.startsWith(dota.slice(0, dota.lastIndexOf('\t\t}')))).toBe(true);
    expect(out).toContain('"x_position": 0.000000,');
    expect(out).toContain('"width": 1180.000000,');
    expect(out.endsWith('\n}')).toBe(true);
  });
});

describe('Core.installMetaGrid', () => {
  let steam: string;
  let data: string;
  let dota = false;
  const gridFile = (id: string) => path.join(steam, 'userdata', id, '570', ...HERO_GRID_FILE.split('/'));
  let config: ReturnType<typeof metaGridConfig>;
  const mine = JSON.stringify({ version: 3, configs: [{ config_name: 'By Lane', categories: [] }] });

  beforeEach(async () => {
    config = metaGridConfig(rankRoles(await loadStats(), OPTS));
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'd2cs-m-'));
    steam = path.join(tmp, 'Steam');
    data = path.join(tmp, 'data');
    dota = false;
    for (const id of ['111', '222']) {
      const shared = path.join(steam, 'userdata', id, '7', 'remote', 'sharedconfig.vdf');
      await fs.mkdir(path.dirname(shared), { recursive: true });
      await fs.writeFile(shared, SHARED_OFF);
      await fs.mkdir(path.join(steam, 'userdata', id, '570'), { recursive: true });
    }
    await fs.mkdir(path.join(steam, 'userdata', '333', '570'), { recursive: true }); // Steam Cloud on
    await fs.mkdir(path.dirname(gridFile('111')), { recursive: true });
    await fs.writeFile(gridFile('111'), mine);
  });

  const core = () => new Core({ dataDir: data, steamPath: steam, isDotaRunning: async () => dota });

  it('adds the grid, skips Steam Cloud accounts, and restores', async () => {
    const c = core();
    const r = await c.installMetaGrid(['111', '222', '333'], config);
    expect(r.results.map((x) => [x.accountId, x.ok])).toEqual([
      ['111', true],
      ['222', true],
      ['333', false],
    ]);
    const names = async (id: string) =>
      JSON.parse(await fs.readFile(gridFile(id), 'utf8')).configs.map((x: { config_name: string }) => x.config_name);
    expect(await names('111')).toEqual(['By Lane', META_CONFIG_NAME]);
    expect(await names('222')).toEqual([META_CONFIG_NAME]);

    await c.installMetaGrid(['111'], config);
    expect(await names('111')).toEqual(['By Lane', META_CONFIG_NAME]);

    const b = (await c.listAccounts()).backups.find((x) => x.accountId === '222')!;
    expect(b.categories).toEqual(['heroGrid']);
    expect((await c.restore(b.id, '222')).ok).toBe(true);
    await expect(fs.access(gridFile('222'))).rejects.toThrow();
  });

  it('blocks while Dota runs and leaves a broken file alone', async () => {
    const c = core();
    dota = true;
    expect((await c.installMetaGrid(['111'], config)).error).toMatch(/Dota 2 is running/);
    dota = false;
    await fs.writeFile(gridFile('111'), '{ broken');
    const r = await c.installMetaGrid(['111'], config);
    expect(r.results[0]).toMatchObject({ ok: false, error: expect.stringMatching(/valid JSON/) });
    expect(await fs.readFile(gridFile('111'), 'utf8')).toBe('{ broken');
  });
});
